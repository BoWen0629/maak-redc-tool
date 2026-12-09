import { config } from "./config.js";

export class HttpError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

export function sendText(res, status, text, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

export function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  if (status >= 500) console.error("[http]", error);
  sendJson(res, status, {
    error: status >= 500 ? "服务器内部错误" : error.message,
    code: error.code,
  });
}

export async function readJson(req) {
  const contentType = String(req.headers["content-type"] || "");
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new HttpError(415, "请求必须使用 application/json");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > config.bodyLimit) throw new HttpError(413, "请求内容过大");
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "JSON 格式无效");
  }
}

export function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (forwarded) return forwarded;
    const real = String(req.headers["x-real-ip"] || "").trim();
    if (real) return real;
  }
  const address = req.socket.remoteAddress || "unknown";
  return address.replace(/^::ffff:/, "");
}

export function applySecurityHeaders(res, options = {}) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", options.frame || "DENY");
  res.setHeader("Permissions-Policy", options.permissions || "camera=(), microphone=(), geolocation=()");
  if (options.csp) res.setHeader("Content-Security-Policy", options.csp);
  if (config.secureCookies) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

export function createRateLimiter({ windowMs, max }) {
  const entries = new Map();
  return {
    check(key) {
      const now = Date.now();
      let entry = entries.get(key);
      if (!entry || now - entry.startedAt > windowMs) {
        entry = { startedAt: now, count: 0 };
        entries.set(key, entry);
      }
      entry.count += 1;
      if (entry.count > max) {
        return { allowed: false, retryAfterMs: windowMs - (now - entry.startedAt) };
      }
      return { allowed: true };
    },
    clear(key) {
      entries.delete(key);
    },
  };
}

export function assertString(value, field, { min = 0, max = 1000, trim = true } = {}) {
  if (typeof value !== "string") throw new HttpError(400, `${field} 格式无效`);
  const result = trim ? value.trim() : value;
  if (result.length < min || result.length > max) {
    throw new HttpError(400, `${field} 长度需在 ${min}-${max} 个字符之间`);
  }
  return result;
}
