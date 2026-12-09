import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_BYTES = 32;

function decodeKey(value) {
  let key;
  try {
    key = Buffer.from(value, "base64");
  } catch {
    throw new Error("CREDENTIALS_KEY is not valid base64");
  }
  if (key.length !== KEY_BYTES) {
    throw new Error(`CREDENTIALS_KEY must decode to ${KEY_BYTES} bytes (got ${key.length})`);
  }
  return key;
}

function loadCredentialsKey() {
  if (config.credentialsKey) return decodeKey(config.credentialsKey);
  if (config.isProduction) throw new Error("CREDENTIALS_KEY is required in production");
  const keyPath = path.join(config.dataDir, "dev-credentials.key");
  if (fs.existsSync(keyPath)) {
    return decodeKey(fs.readFileSync(keyPath, "utf8").trim());
  }
  const key = crypto.randomBytes(KEY_BYTES);
  fs.writeFileSync(keyPath, key.toString("base64"), { mode: 0o600 });
  console.warn(`[security] Generated development key at ${keyPath}. Do not use this key in production.`);
  return key;
}

const credentialsKey = loadCredentialsKey();

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeDeviceId(raw) {
  return String(raw ?? "").replace(/[\s-]/g, "");
}

export function normalizeDevicePassword(raw) {
  return String(raw ?? "").trim();
}

export function validateDeviceId(deviceId) {
  return /^\d{9}$/.test(deviceId);
}

export function validateDevicePassword(password) {
  return /^\S{6}$/.test(password);
}

export function validateUsername(username) {
  return /^[A-Za-z0-9._-]{3,32}$/.test(username);
}

export function validateDisplayName(name) {
  return name.length >= 1 && name.length <= 40;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, 64, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 128 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltRaw, hashRaw] = String(stored).split("$");
    if (scheme !== "scrypt") return false;
    const salt = Buffer.from(saltRaw, "base64url");
    const expected = Buffer.from(hashRaw, "base64url");
    const derived = await scryptAsync(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 128 * 1024 * 1024,
    });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

export function generatePassword() {
  return crypto.randomBytes(12).toString("base64url");
}

export function encryptCredential(plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", credentialsKey, iv);
  cipher.setAAD(Buffer.from(String(aad)));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptCredential(payload, aad) {
  const [version, ivRaw, tagRaw, cipherRaw] = String(payload).split(".");
  if (version !== "v1" || !ivRaw || !tagRaw || !cipherRaw) {
    throw new Error("Unsupported credential payload");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", credentialsKey, Buffer.from(ivRaw, "base64url"));
  decipher.setAAD(Buffer.from(String(aad)));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(cipherRaw, "base64url")), decipher.final()]).toString("utf8");
}

export function deviceFingerprint(deviceId) {
  return crypto.createHmac("sha256", credentialsKey).update(`device:${deviceId}`).digest("hex");
}

export function hashIp(ip) {
  return crypto.createHmac("sha256", credentialsKey).update(`ip:${ip}`).digest("hex");
}

export function parseCookies(header = "") {
  const result = {};
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      result[name] = part.slice(index + 1).trim();
    }
  }
  return result;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`);
  if (options.path) parts.push(`Path=${options.path}`);
  if (options.httpOnly !== false) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  return parts.join("; ");
}

export function clearCookie(name, options = {}) {
  return serializeCookie(name, "", { ...options, maxAge: 0 });
}
