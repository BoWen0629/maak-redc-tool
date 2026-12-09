import crypto from "node:crypto";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import {
  decryptCredential,
  deviceFingerprint,
  encryptCredential,
  hashToken,
} from "./security.js";

const ACTIVE_STATUSES = ["waiting", "offline", "assigned", "connected"];

function addEvent(requestId, type, actorType = "system", actorId = null, detail = null) {
  db.prepare(`
    INSERT INTO request_events (request_id, type, actor_type, actor_id, detail, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(requestId, type, actorType, actorId, detail ? JSON.stringify(detail) : null, Date.now());
}

function activeRequestForClient(clientToken) {
  const clientTokenHash = hashToken(clientToken);
  return db.prepare(`
    SELECT * FROM requests
    WHERE client_token_hash = ? AND status IN ('waiting', 'offline', 'assigned', 'connected')
    ORDER BY created_at DESC LIMIT 1
  `).get(clientTokenHash);
}

function positionOf(row) {
  if (row.status !== "waiting") return null;
  const order = row.rowid ?? row.queue_rowid
    ?? db.prepare("SELECT rowid AS rid FROM requests WHERE id = ?").get(row.id)?.rid
    ?? 0;
  const result = db.prepare(`
    SELECT COUNT(*) AS n FROM requests
    WHERE status = 'waiting'
      AND (created_at < ? OR (created_at = ? AND rowid < ?))
  `).get(row.created_at, row.created_at, order);
  return Number(result.n) + 1;
}

function agentName(agentId) {
  if (!agentId) return null;
  return db.prepare("SELECT display_name FROM agents WHERE id = ?").get(agentId)?.display_name || null;
}

export function publicRequest(row, options = {}) {
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    note: row.note || "",
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
    waitMs: Math.max(0, Date.now() - row.created_at),
    position: positionOf(row),
    deviceIdLast4: row.device_id_last4,
    assignedAgentName: options.includeAgent === false ? undefined : agentName(row.assigned_agent_id),
    assignedAgentId: options.includeAgent === false ? undefined : row.assigned_agent_id || null,
    connectedAt: row.connected_at,
    closedAt: row.closed_at,
    closeReason: row.close_reason,
  };
}

export function getRequestForClient(clientToken) {
  if (!clientToken) return null;
  const row = db.prepare(`
    SELECT * FROM requests
    WHERE client_token_hash = ?
    ORDER BY created_at DESC LIMIT 1
  `).get(hashToken(clientToken));
  return row || null;
}

export function getActiveRequestForClient(clientToken) {
  if (!clientToken) return null;
  return activeRequestForClient(clientToken) || null;
}

export function getRequestForClientById(requestId, clientToken) {
  if (!clientToken) return null;
  return db.prepare("SELECT * FROM requests WHERE id = ? AND client_token_hash = ?")
    .get(requestId, hashToken(clientToken)) || null;
}

export function createRequest({ displayName, note, deviceId, password, clientToken, ip, userAgent }) {
  if (!clientToken) throw new Error("clientToken is required");
  const clientTokenHash = hashToken(clientToken);
  const deviceHash = deviceFingerprint(deviceId);
  const requestId = crypto.randomUUID();
  const now = Date.now();
  const deviceCipher = encryptCredential(deviceId, `request-device:${requestId}`);
  const passwordCipher = encryptCredential(password, `request-password:${requestId}`);
  const last4 = deviceId.slice(-4);

  const result = transaction(() => {
    const existing = activeRequestForClient(clientToken);
    if (existing) {
      if (existing.status === "waiting" || existing.status === "offline") {
        db.prepare(`
          UPDATE requests
          SET display_name = ?, note = ?, device_id_cipher = ?, password_cipher = ?,
              device_id_hash = ?, device_id_last4 = ?, status = 'waiting',
              updated_at = ?, last_seen_at = ?, close_reason = NULL
          WHERE id = ?
        `).run(
          displayName,
          note,
          encryptCredential(deviceId, `request-device:${existing.id}`),
          encryptCredential(password, `request-password:${existing.id}`),
          deviceHash,
          last4,
          now,
          now,
          existing.id,
        );
        addEvent(existing.id, "client_updated", "client", null, { displayName });
        const updated = db.prepare("SELECT * FROM requests WHERE id = ?").get(existing.id);
        return { request: updated, resumed: true, supersededIds: [] };
      }
      return { request: existing, resumed: true, supersededIds: [] };
    }

    const superseded = db.prepare(`
      SELECT id FROM requests
      WHERE device_id_hash = ? AND client_token_hash <> ?
        AND status IN ('waiting', 'offline', 'assigned', 'connected')
    `).all(deviceHash, clientTokenHash);

    for (const old of superseded) {
      db.prepare(`
        UPDATE requests
        SET status = 'cancelled', updated_at = ?, closed_at = ?, close_reason = 'superseded',
            device_id_cipher = NULL, password_cipher = NULL, assigned_agent_id = NULL,
            assigned_at = NULL, claim_expires_at = NULL
        WHERE id = ?
      `).run(now, now, old.id);
      addEvent(old.id, "superseded", "system", null, { reason: "same_device_new_session" });
    }

    db.prepare(`
      INSERT INTO requests
        (id, customer_id, display_name, note, device_id_cipher, password_cipher,
         device_id_hash, device_id_last4, status, created_at, updated_at, last_seen_at,
         client_token_hash, client_ip_hash, client_user_agent)
      VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?)
    `).run(
      requestId,
      displayName,
      note,
      deviceCipher,
      passwordCipher,
      deviceHash,
      last4,
      now,
      now,
      now,
      clientTokenHash,
      ip || null,
      String(userAgent || "").slice(0, 512),
    );
    addEvent(requestId, "created", "client", null, { displayName });
    return {
      request: db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId),
      resumed: false,
      supersededIds: superseded.map((row) => row.id),
    };
  });

  return { ...result, publicRequest: publicRequest(result.request) };
}

export function heartbeatRequest(requestId, clientToken) {
  if (!clientToken) return null;
  const clientTokenHash = hashToken(clientToken);
  const now = Date.now();
  const row = db.prepare("SELECT * FROM requests WHERE id = ? AND client_token_hash = ?")
    .get(requestId, clientTokenHash);
  if (!row) return null;
  if (row.status === "offline") {
    if (now - row.last_seen_at > config.expireMs) {
      expireRequest(row.id, "heartbeat_timeout");
      return db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId);
    }
    db.prepare(`
      UPDATE requests SET status = 'waiting', last_seen_at = ?, updated_at = ? WHERE id = ?
    `).run(now, now, requestId);
    addEvent(requestId, "client_returned", "client", null);
  } else if (row.status === "waiting" || row.status === "assigned" || row.status === "connected") {
    db.prepare("UPDATE requests SET last_seen_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, requestId);
  }
  return db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId);
}

export function cancelRequest(requestId, clientToken, reason = "cancelled_by_customer") {
  if (!clientToken) return false;
  const now = Date.now();
  const result = db.prepare(`
    UPDATE requests
    SET status = 'cancelled', updated_at = ?, closed_at = ?, close_reason = ?,
        device_id_cipher = NULL, password_cipher = NULL
    WHERE id = ? AND client_token_hash = ? AND status IN ('waiting', 'offline', 'assigned', 'connected')
  `).run(now, now, reason, requestId, hashToken(clientToken));
  if (result.changes === 0) return false;
  addEvent(requestId, "cancelled", "client", null, { reason });
  return true;
}

export function listQueue() {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT r.*, a.display_name AS assigned_name
    FROM requests r
    LEFT JOIN agents a ON a.id = r.assigned_agent_id
    WHERE r.status IN ('waiting', 'offline')
    ORDER BY r.created_at ASC, r.rowid ASC
    LIMIT 100
  `).all();
  const assignedRows = db.prepare(`
    SELECT r.*, a.display_name AS assigned_name
    FROM requests r
    LEFT JOIN agents a ON a.id = r.assigned_agent_id
    WHERE r.status IN ('assigned', 'connected')
    ORDER BY r.assigned_at ASC
    LIMIT 100
  `).all();
  const waiting = rows.filter((row) => row.status === "waiting");
  const offline = rows.filter((row) => row.status === "offline");
  const longest = waiting.length ? Math.max(...waiting.map((row) => now - row.created_at)) : 0;
  const assignedCount = Number(db.prepare(`
    SELECT COUNT(*) AS n FROM requests WHERE status IN ('assigned', 'connected')
  `).get().n);
  const onlineAgents = Number(db.prepare(`
    SELECT COUNT(DISTINCT agent_id) AS n FROM agent_sessions
    WHERE revoked_at IS NULL AND expires_at > ? AND last_seen_at > ?
  `).get(now, now - 60_000).n);

  return {
    waiting: waiting.map((row, index) => ({
      ...publicRequest(row, { includeAgent: false }),
      position: index + 1,
    })),
    offline: offline.map((row) => publicRequest(row, { includeAgent: false })),
    assigned: assignedRows.map((row) => ({
      ...publicRequest(row),
      assignedAgentName: row.assigned_name || null,
    })),
    stats: {
      waiting: waiting.length,
      offline: offline.length,
      assigned: assignedCount,
      onlineAgents,
      longestWaitMs: longest,
    },
    generatedAt: now,
  };
}

export function listAssignedForAgent(agentId) {
  const rows = db.prepare(`
    SELECT r.*, a.display_name AS assigned_name
    FROM requests r
    LEFT JOIN agents a ON a.id = r.assigned_agent_id
    WHERE r.assigned_agent_id = ? AND r.status IN ('assigned', 'connected')
    ORDER BY r.assigned_at ASC
  `).all(agentId);
  return rows.map((row) => publicRequest(row));
}

export function claimRequest(requestId, agent) {
  const now = Date.now();
  const claimExpires = now + config.claimTimeoutMs;
  const result = transaction(() => {
    const updated = db.prepare(`
      UPDATE requests
      SET status = 'assigned', assigned_agent_id = ?, assigned_at = ?, claim_expires_at = ?,
          updated_at = ?
      WHERE id = ? AND status = 'waiting' AND last_seen_at >= ?
    `).run(agent.id, now, claimExpires, now, requestId, now - config.offlineMs);
    if (updated.changes !== 1) {
      const current = db.prepare("SELECT status, assigned_agent_id FROM requests WHERE id = ?").get(requestId);
      return { ok: false, status: current?.status || "not_found", assignedAgentId: current?.assigned_agent_id };
    }
    addEvent(requestId, "claimed", "agent", agent.id, { agentName: agent.display_name });
    return { ok: true };
  });
  if (!result.ok) return result;
  return {
    ok: true,
    request: publicRequest(db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId)),
  };
}

export function markConnected(requestId, agentId) {
  const now = Date.now();
  const result = db.prepare(`
    UPDATE requests
    SET status = 'connected', connected_at = ?, claim_expires_at = NULL, updated_at = ?
    WHERE id = ? AND assigned_agent_id = ? AND status IN ('assigned', 'connected')
  `).run(now, now, requestId, agentId);
  if (result.changes !== 1) return false;
  addEvent(requestId, "connected", "agent", agentId);
  return true;
}

export function releaseRequest(requestId, agentId, reason = "released") {
  const now = Date.now();
  const result = db.prepare(`
    UPDATE requests
    SET status = 'waiting', assigned_agent_id = NULL, assigned_at = NULL, claim_expires_at = NULL,
        connected_at = NULL, updated_at = ?
    WHERE id = ? AND assigned_agent_id = ? AND status IN ('assigned', 'connected')
  `).run(now, requestId, agentId);
  if (result.changes !== 1) return false;
  addEvent(requestId, "released", "agent", agentId, { reason });
  return true;
}

export function completeRequest(requestId, agentId, reason = "completed") {
  const now = Date.now();
  const result = db.prepare(`
    UPDATE requests
    SET status = 'completed', updated_at = ?, closed_at = ?, close_reason = ?,
        claim_expires_at = NULL, device_id_cipher = NULL, password_cipher = NULL
    WHERE id = ? AND assigned_agent_id = ? AND status IN ('assigned', 'connected')
  `).run(now, now, reason, requestId, agentId);
  if (result.changes !== 1) return false;
  addEvent(requestId, "completed", "agent", agentId, { reason });
  return true;
}

export function getRequestForAgent(requestId, agentId) {
  const row = db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId);
  if (!row) return null;
  if (row.assigned_agent_id && row.assigned_agent_id !== agentId) return null;
  return row;
}

export function getCredentialsForAgent(requestId, agentId) {
  const row = db.prepare(`
    SELECT * FROM requests
    WHERE id = ? AND assigned_agent_id = ? AND status IN ('assigned', 'connected')
  `).get(requestId, agentId);
  if (!row || !row.device_id_cipher || !row.password_cipher) return null;
  addEvent(requestId, "credentials_viewed", "agent", agentId);
  return {
    deviceId: decryptCredential(row.device_id_cipher, `request-device:${requestId}`),
    password: decryptCredential(row.password_cipher, `request-password:${requestId}`),
    status: row.status,
  };
}

export function expireRequest(requestId, reason) {
  const now = Date.now();
  const result = db.prepare(`
    UPDATE requests
    SET status = 'expired', updated_at = ?, closed_at = ?, close_reason = ?,
        device_id_cipher = NULL, password_cipher = NULL, claim_expires_at = NULL
    WHERE id = ? AND status IN ('waiting', 'offline', 'assigned')
  `).run(now, now, reason, requestId);
  if (result.changes === 1) addEvent(requestId, "expired", "system", null, { reason });
  return result.changes === 1;
}

export function sweep() {
  const now = Date.now();
  const changed = [];
  const goingOffline = db.prepare(`
    SELECT id, last_seen_at FROM requests
    WHERE status = 'waiting' AND last_seen_at < ?
  `).all(now - config.offlineMs);
  for (const row of goingOffline) {
    db.prepare("UPDATE requests SET status = 'offline', updated_at = ? WHERE id = ? AND status = 'waiting'")
      .run(now, row.id);
    addEvent(row.id, "offline", "system", null);
    changed.push(row.id);
  }

  const expired = db.prepare(`
    SELECT id FROM requests
    WHERE status IN ('offline', 'waiting') AND last_seen_at < ?
  `).all(now - config.expireMs);
  for (const row of expired) {
    if (expireRequest(row.id, "heartbeat_timeout")) changed.push(row.id);
  }

  const claimExpired = db.prepare(`
    SELECT id, assigned_agent_id FROM requests
    WHERE status = 'assigned' AND claim_expires_at IS NOT NULL AND claim_expires_at < ?
  `).all(now);
  for (const row of claimExpired) {
    db.prepare(`
      UPDATE requests
      SET status = 'waiting', assigned_agent_id = NULL, assigned_at = NULL, claim_expires_at = NULL,
          updated_at = ?
      WHERE id = ? AND status = 'assigned'
    `).run(now, row.id);
    addEvent(row.id, "claim_expired", "system", null, { previousAgentId: row.assigned_agent_id });
    changed.push(row.id);
  }
  return changed;
}

export function getRequestById(requestId) {
  return db.prepare("SELECT * FROM requests WHERE id = ?").get(requestId) || null;
}

export function listAgents() {
  return db.prepare(`
    SELECT a.id, a.username, a.display_name, a.role, a.disabled, a.created_at,
      (SELECT COUNT(*) FROM agent_sessions s
       WHERE s.agent_id = a.id AND s.revoked_at IS NULL AND s.expires_at > ?) AS active_sessions
    FROM agents a ORDER BY a.created_at ASC
  `).all(Date.now()).map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    disabled: Boolean(row.disabled),
    createdAt: row.created_at,
    activeSessions: row.active_sessions,
  }));
}

export function disableAgent(agentId) {
  const result = db.prepare("UPDATE agents SET disabled = 1 WHERE id = ? AND role <> 'admin'").run(agentId);
  if (result.changes === 1) {
    db.prepare("UPDATE agent_sessions SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL")
      .run(Date.now(), agentId);
  }
  return result.changes === 1;
}

export function getRequestHistory(limit = 50, agentId = null) {
  const safeLimit = Math.min(Math.max(limit, 1), 200);
  const rows = agentId
    ? db.prepare(`
        SELECT r.*, a.display_name AS assigned_name
        FROM requests r LEFT JOIN agents a ON a.id = r.assigned_agent_id
        WHERE r.status NOT IN ('waiting', 'offline', 'assigned', 'connected')
          AND r.assigned_agent_id = ?
        ORDER BY r.updated_at DESC LIMIT ?
      `).all(agentId, safeLimit)
    : db.prepare(`
        SELECT r.*, a.display_name AS assigned_name
        FROM requests r LEFT JOIN agents a ON a.id = r.assigned_agent_id
        WHERE r.status NOT IN ('waiting', 'offline', 'assigned', 'connected')
        ORDER BY r.updated_at DESC LIMIT ?
      `).all(safeLimit);
  return rows.map((row) => publicRequest(row));
}

export function requestEvents(requestId) {
  return db.prepare(`
    SELECT type, actor_type, detail, created_at FROM request_events
    WHERE request_id = ? ORDER BY created_at ASC LIMIT 200
  `).all(requestId).map((row) => ({
    type: row.type,
    actorType: row.actor_type,
    detail: row.detail ? JSON.parse(row.detail) : null,
    createdAt: row.created_at,
  }));
}
