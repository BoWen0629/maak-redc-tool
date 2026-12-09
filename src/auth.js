import crypto from "node:crypto";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import {
  constantTimeEqual,
  hashIp,
  hashPassword,
  hashToken,
  randomToken,
  validateDisplayName,
  validateUsername,
  verifyPassword,
} from "./security.js";

export const AGENT_COOKIE = "cd_agent";
export const CLIENT_COOKIE = "cd_client";

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_BLOCK_MS = 15 * 60 * 1000;
const loginAttempts = new Map();

function loginKey(ip) {
  return ip || "unknown";
}

export function loginAllowed(ip) {
  const entry = loginAttempts.get(loginKey(ip));
  if (!entry) return true;
  const now = Date.now();
  if (entry.blockedUntil && entry.blockedUntil > now) return false;
  if (now - entry.firstAt > LOGIN_WINDOW_MS) {
    loginAttempts.delete(loginKey(ip));
    return true;
  }
  return entry.failures < LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(ip) {
  const key = loginKey(ip);
  const now = Date.now();
  let entry = loginAttempts.get(key);
  if (!entry || now - entry.firstAt > LOGIN_WINDOW_MS) {
    entry = { failures: 0, firstAt: now, blockedUntil: 0 };
    loginAttempts.set(key, entry);
  }
  entry.failures += 1;
  if (entry.failures >= LOGIN_MAX_FAILURES) entry.blockedUntil = now + LOGIN_BLOCK_MS;
}

export function clearLoginFailures(ip) {
  loginAttempts.delete(loginKey(ip));
}

export function publicAgent(agent) {
  return {
    id: agent.id,
    username: agent.username,
    displayName: agent.display_name,
    role: agent.role,
  };
}

export async function authenticateAgent(username, password) {
  const agent = db.prepare("SELECT * FROM agents WHERE username = ?").get(username);
  if (!agent || agent.disabled) {
    await verifyPassword(password, "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA");
    return null;
  }
  const ok = await verifyPassword(password, agent.password_hash);
  return ok ? agent : null;
}

export function createAgentSession(agent, meta = {}) {
  const now = Date.now();
  const token = randomToken(32);
  const csrf = randomToken(24);
  const sessionId = crypto.randomUUID();
  const revokedSessionIds = db
    .prepare("SELECT id FROM agent_sessions WHERE agent_id = ? AND revoked_at IS NULL")
    .all(agent.id)
    .map((row) => row.id);

  transaction(() => {
    db.prepare("UPDATE agent_sessions SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL")
      .run(now, agent.id);
    db.prepare(`
      INSERT INTO agent_sessions
        (id, agent_id, token_hash, csrf_token, created_at, last_seen_at, expires_at, ip_hash, user_agent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      agent.id,
      hashToken(token),
      csrf,
      now,
      now,
      now + config.agentSessionTtlMs,
      meta.ip ? hashIp(meta.ip) : null,
      String(meta.userAgent || "").slice(0, 512),
    );
  });

  return {
    token,
    csrf,
    session: { id: sessionId, agentId: agent.id },
    agent,
    revokedSessionIds,
  };
}

export function getAgentSession(req) {
  const cookies = req.cookies || {};
  const token = cookies[AGENT_COOKIE];
  if (!token) return null;
  const now = Date.now();
  const row = db.prepare(`
    SELECT s.*, a.username, a.display_name, a.role, a.disabled
    FROM agent_sessions s
    JOIN agents a ON a.id = s.agent_id
    WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND a.disabled = 0
  `).get(hashToken(token), now);
  if (!row) return null;
  if (now - row.last_seen_at > 60_000) {
    db.prepare("UPDATE agent_sessions SET last_seen_at = ? WHERE id = ?").run(now, row.id);
  }
  return {
    session: row,
    agent: {
      id: row.agent_id,
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      disabled: row.disabled,
    },
    token,
  };
}

export function revokeAgentSession(sessionId) {
  db.prepare("UPDATE agent_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    .run(Date.now(), sessionId);
}

export function revokeAgentSessions(agentId) {
  db.prepare("UPDATE agent_sessions SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL")
    .run(Date.now(), agentId);
}

export function requireCsrf(req, session) {
  const header = req.headers["x-csrf-token"];
  if (!header || !constantTimeEqual(header, session.csrf_token)) return false;
  const origin = req.headers.origin;
  if (origin && origin !== config.baseUrl.origin) return false;
  return true;
}

export function cleanupAuthData() {
  const now = Date.now();
  db.prepare("DELETE FROM agent_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)")
    .run(now - 7 * 24 * 60 * 60 * 1000, now - 7 * 24 * 60 * 60 * 1000);
}

export async function createAgent({ username, displayName, password, role = "agent" }) {
  if (!validateUsername(username)) {
    throw new Error("用户名需为 3-32 位字母、数字、点、下划线或短横线");
  }
  if (!validateDisplayName(displayName)) {
    throw new Error("显示名称需为 1-40 个字符");
  }
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("密码至少 10 位");
  }
  if (!["agent", "admin"].includes(role)) throw new Error("角色无效");
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  db.prepare(`
    INSERT INTO agents (id, username, display_name, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, username, displayName, passwordHash, role, Date.now());
  return db.prepare("SELECT * FROM agents WHERE id = ?").get(id);
}

export async function resetAgentPassword(agentId, password) {
  if (typeof password !== "string" || password.length < 10) {
    throw new Error("密码至少 10 位");
  }
  const hash = await hashPassword(password);
  const result = db.prepare("UPDATE agents SET password_hash = ? WHERE id = ?").run(hash, agentId);
  if (result.changes !== 1) throw new Error("账号不存在");
  revokeAgentSessions(agentId);
}

export async function changeAgentPassword(agentId, currentPassword, newPassword) {
  if (typeof newPassword !== "string" || newPassword.length < 10) {
    throw new Error("新密码至少 10 位");
  }
  const agent = db.prepare("SELECT * FROM agents WHERE id = ?").get(agentId);
  if (!agent) throw new Error("账号不存在");
  const ok = await verifyPassword(currentPassword, agent.password_hash);
  if (!ok) return false;
  const hash = await hashPassword(newPassword);
  db.prepare("UPDATE agents SET password_hash = ? WHERE id = ?").run(hash, agentId);
  revokeAgentSessions(agentId);
  return true;
}
