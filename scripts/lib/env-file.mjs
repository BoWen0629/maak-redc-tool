import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;

const URL_KEYS = new Set(["BASE_URL", "CROSSDESK_SIGNALING_URL"]);
const INT_KEYS = new Set(["PORT", "HEARTBEAT_MS", "OFFLINE_MS", "CLAIM_TIMEOUT_MS", "ADMIN_MAX_ACTIVE"]);
const BOOL_KEYS = new Set(["TRUST_PROXY", "COOKIE_SECURE", "MOCK_REMOTE"]);
const JSON_KEYS = new Set(["CROSSDESK_ICE_SERVERS_JSON"]);

export function validateEnvEntry(key, value) {
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new Error(`环境变量名不合法：${key}`);
  }
  if (/[\r\n]/.test(value)) {
    throw new Error(`${key} 不能包含换行`);
  }
  if (value === "") return;
  if (INT_KEYS.has(key) && !/^\d+$/.test(value)) {
    throw new Error(`${key} 必须是整数，收到：${value}`);
  }
  if (BOOL_KEYS.has(key) && !["0", "1", "true", "false"].includes(value)) {
    throw new Error(`${key} 只能是 0/1/true/false，收到：${value}`);
  }
  if (URL_KEYS.has(key)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${key} 不是合法 URL：${value}`);
    }
    if (key === "CROSSDESK_SIGNALING_URL" && !["ws:", "wss:"].includes(url.protocol)) {
      throw new Error(`${key} 必须是 ws:// 或 wss:// 地址，收到：${value}`);
    }
    if (key === "BASE_URL" && !["http:", "https:"].includes(url.protocol)) {
      throw new Error(`${key} 必须是 http:// 或 https:// 地址，收到：${value}`);
    }
  }
  if (JSON_KEYS.has(key)) {
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) throw new Error("必须是数组");
    } catch {
      throw new Error(`${key} 必须是 JSON 数组`);
    }
  }
}

export function parseEnvLines(content) {
  return content.replace(/^\uFEFF/, "").split(/\r?\n/);
}

export function envEntriesFromLines(lines) {
  const entries = new Map();
  for (const line of lines) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) entries.set(match[1], match[2]);
  }
  return entries;
}

export function envValueFromLines(lines, key) {
  const prefix = `${key}=`;
  for (const line of lines) {
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

export function applyEnvEntries(lines, entries) {
  const remaining = new Map(entries);
  const output = lines.map((line) => {
    for (const [key, value] of remaining) {
      if (line.startsWith(`${key}=`)) {
        remaining.delete(key);
        return `${key}=${value}`;
      }
    }
    return line;
  });
  while (output.length && output[output.length - 1].trim() === "") output.pop();
  for (const [key, value] of remaining) {
    output.push(`${key}=${value}`);
  }
  return output;
}

export function generateSecret(size) {
  return randomBytes(size).toString("base64url");
}

export function readEnvLines(file) {
  if (!fs.existsSync(file)) return [];
  return parseEnvLines(fs.readFileSync(file, "utf8"));
}

export function writeEnvFile(file, lines, { mode = 0o600 } = {}) {
  const content = `${lines.join("\n").replace(/\n+$/, "")}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
  return content;
}
