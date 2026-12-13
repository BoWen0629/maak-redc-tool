import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const packageInfo = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

function loadDotEnv() {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    console.warn(`[config] Could not load .env: ${error.message}`);
  }
}

loadDotEnv();

function bool(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function integer(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolvePath(value, fallback) {
  const raw = value || fallback;
  return path.isAbsolute(raw) ? raw : path.join(ROOT, raw);
}

function parseIceServers(raw) {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("must be an array");
    return parsed;
  } catch (error) {
    throw new Error(`CROSSDESK_ICE_SERVERS_JSON is invalid: ${error.message}`);
  }
}

const nodeEnv = process.env.NODE_ENV || "development";
const baseUrlRaw = process.env.BASE_URL || "http://127.0.0.1:8787";
let baseUrl;
try {
  baseUrl = new URL(baseUrlRaw);
} catch {
  throw new Error(`BASE_URL is invalid: ${baseUrlRaw}`);
}
if (!["http:", "https:"].includes(baseUrl.protocol)) {
  throw new Error("BASE_URL must use http or https");
}

/**
 * 反向代理把实例挂在子路径下时（例如 http://1.2.3.4/t/demo/），
 * BASE_URL 的 pathname 就是实例前缀；这里统一成 "" 或 "/a/b" 形式。
 */
export function normalizeBasePath(raw) {
  const value = String(raw || "").trim();
  if (!value || value === "/") return "";
  if (!value.startsWith("/")) throw new Error(`BASE_PATH 必须以 / 开头：${value}`);
  if (value.includes("..") || value.includes("//") || /[?#\s]/.test(value)) {
    throw new Error(`BASE_PATH 不合法：${value}`);
  }
  return value.replace(/\/+$/, "");
}

const basePath = normalizeBasePath(process.env.BASE_PATH || baseUrl.pathname);

const dataDir = resolvePath(process.env.DATA_DIR, "data");
const dbPath = resolvePath(process.env.DB_PATH, "data/helpdesk.db");
fs.mkdirSync(dataDir, { recursive: true });

export const config = {
  env: nodeEnv,
  isProduction: nodeEnv === "production",
  baseUrl,
  baseUrlString: baseUrl.origin,
  basePath,
  host: process.env.HOST || "127.0.0.1",
  port: integer(process.env.PORT, 8787),
  dataDir,
  dbPath,
  credentialsKey: process.env.CREDENTIALS_KEY || "",
  adminUsername: process.env.ADMIN_USERNAME || "admin",
  adminPassword: process.env.ADMIN_PASSWORD || "",
  adminDisplayName: process.env.ADMIN_DISPLAY_NAME || "管理员",
  signalingUrl: process.env.CROSSDESK_SIGNALING_URL || "wss://api.crossdesk.cn:9099",
  iceServers: parseIceServers(process.env.CROSSDESK_ICE_SERVERS_JSON),
  heartbeatMs: integer(process.env.QUEUE_HEARTBEAT_MS, 5000),
  offlineMs: integer(process.env.QUEUE_OFFLINE_MS, 30000),
  expireMs: integer(process.env.QUEUE_EXPIRE_MS, 120000),
  claimTimeoutMs: integer(process.env.CLAIM_TIMEOUT_MS, 90000),
  agentSessionTtlMs: integer(process.env.AGENT_SESSION_TTL_MS, 12 * 60 * 60 * 1000),
  clientSessionTtlMs: integer(process.env.CLIENT_SESSION_TTL_MS, 12 * 60 * 60 * 1000),
  trustProxy: bool(process.env.TRUST_PROXY, false),
  mockRemote: bool(process.env.MOCK_REMOTE, false),
  publicDir: path.join(ROOT, "public"),
  remoteDir: path.join(ROOT, "public", "remote"),
  secureCookies: baseUrl.protocol === "https:" || bool(process.env.COOKIE_SECURE, false),
  bodyLimit: integer(process.env.REQUEST_BODY_LIMIT, 64 * 1024),
  version: process.env.APP_VERSION || packageInfo.version,
};

if (config.isProduction && !config.credentialsKey) {
  throw new Error("CREDENTIALS_KEY is required when NODE_ENV=production");
}

if (config.isProduction && baseUrl.protocol !== "https:") {
  console.warn("[config] WARNING: production BASE_URL is not HTTPS. Credentials must not be sent over plain HTTP.");
}
