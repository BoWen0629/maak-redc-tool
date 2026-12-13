import { config } from "./config.js";
import { db } from "./db.js";

/**
 * Runtime settings are instance-scoped overrides stored in SQLite so an
 * operator can point a deployment at another CrossDesk server without
 * editing .env or restarting the process. Environment variables remain the
 * defaults and the fallback when an override is cleared.
 */
const SIGNALING_KEY = "signalingUrl";
const ICE_KEY = "iceServers";

const SIGNALING_PROTOCOLS = new Set(["wss:", "ws:"]);
const ICE_URL_PATTERN = /^(stun|turn|turns):/i;

export function normalizeSignalingUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("信令地址不是合法的 URL");
  }
  if (!SIGNALING_PROTOCOLS.has(url.protocol)) {
    throw new Error("信令地址必须以 wss:// 开头（本地调试可用 ws://）");
  }
  if (!url.hostname) throw new Error("信令地址缺少主机名");
  const normalized = url.toString();
  return normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

export function validateIceServers(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("ICE 配置不是合法的 JSON");
  }
  if (!Array.isArray(parsed)) throw new Error("ICE 配置必须是 JSON 数组");
  parsed.forEach((server, index) => {
    const position = `ICE 配置第 ${index + 1} 项`;
    if (!server || typeof server !== "object" || Array.isArray(server)) {
      throw new Error(`${position}必须是对象`);
    }
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    if (!urls.length) throw new Error(`${position}缺少 urls`);
    urls.forEach((url) => {
      if (typeof url !== "string" || !ICE_URL_PATTERN.test(url.trim())) {
        throw new Error(`${position}的 urls 必须以 stun:/turn:/turns: 开头`);
      }
    });
    if (server.credentialSize !== undefined && !Number.isInteger(server.credentialSize)) {
      throw new Error(`${position}的 credentialSize 必须是整数`);
    }
  });
  return parsed;
}

function readSetting(key) {
  const row = db
    .prepare("SELECT value, updated_at, updated_by FROM settings WHERE key = ?")
    .get(key);
  return row || null;
}

export function getRuntimeSettings() {
  const signaling = readSetting(SIGNALING_KEY);
  const ice = readSetting(ICE_KEY);

  let iceServers = config.iceServers || null;
  if (ice) {
    try {
      iceServers = JSON.parse(ice.value);
    } catch {
      // A corrupt override should never take the instance down.
      iceServers = config.iceServers || null;
    }
  }

  return {
    signalingUrl: signaling ? signaling.value : config.signalingUrl,
    signalingUrlSource: signaling ? "database" : "env",
    iceServers,
    iceServersSource: ice ? "database" : "env",
    updatedAt: Math.max(signaling?.updated_at || 0, ice?.updated_at || 0) || null,
    updatedBy: signaling?.updated_by || ice?.updated_by || null,
    envDefaults: {
      signalingUrl: config.signalingUrl,
      iceServers: config.iceServers || null,
    },
    instance: {
      baseUrl: config.baseUrlString,
      version: config.version,
      mockRemote: config.mockRemote,
      env: config.env,
    },
  };
}

export function saveRuntimeSettings(patch, agent) {
  const signalingUrl = normalizeSignalingUrl(patch.signalingUrl);
  const iceServers = validateIceServers(patch.iceServers);
  const now = Date.now();
  const updatedBy = agent ? agent.username : "system";

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `);
  const remove = db.prepare("DELETE FROM settings WHERE key = ?");

  db.exec("BEGIN IMMEDIATE");
  try {
    if (signalingUrl) upsert.run(SIGNALING_KEY, signalingUrl, now, updatedBy);
    else remove.run(SIGNALING_KEY);
    if (iceServers) upsert.run(ICE_KEY, JSON.stringify(iceServers), now, updatedBy);
    else remove.run(ICE_KEY);
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Keep the original error.
    }
    throw error;
  }

  return getRuntimeSettings();
}
