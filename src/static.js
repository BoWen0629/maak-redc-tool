import fs from "node:fs";
import path from "node:path";
import { HttpError } from "./http-utils.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export function resolveStaticPath(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "路径格式无效");
  }
  if (decoded.includes("\0")) throw new HttpError(400, "路径格式无效");
  const relative = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(root, relative || "index.html");
  const relativeToRoot = path.relative(path.resolve(root), candidate);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
    throw new HttpError(403, "禁止访问");
  }
  return candidate;
}

/**
 * 子路径部署（BASE_URL 带 pathname）时，页面里的绝对链接需要补上前缀。
 * 同时把前缀注入全局变量，动态请求（fetch/EventSource）从这里拼 URL。
 */
export function rewriteHtml(text, basePath) {
  if (!basePath) return text;
  const injection = `<script>window.__HELPDESK_BASE__=${JSON.stringify(basePath)};</script>`;
  return text
    .replace(/(href|src|action)="\/(?!\/)/g, `$1="${basePath}/`)
    .replace(/<head([^>]*)>/i, (match, attributes) => `<head${attributes}>${injection}`);
}

export function serveFile(req, res, filePath, options = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new HttpError(404, "页面不存在");
  }
  if (stat.isDirectory()) {
    filePath = path.join(filePath, "index.html");
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new HttpError(404, "页面不存在");
    }
  }
  if (!stat.isFile()) throw new HttpError(404, "页面不存在");

  const basePath = options.basePath || "";
  const isHtml = path.extname(filePath).toLowerCase() === ".html";
  const body = isHtml && basePath ? rewriteHtml(fs.readFileSync(filePath, "utf8"), basePath) : null;
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}${basePath ? `-${Buffer.byteLength(basePath)}` : ""}"`;
  const headers = {
    "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "Content-Length": body ? Buffer.byteLength(body) : stat.size,
    "Last-Modified": stat.mtime.toUTCString(),
    ETag: etag,
    "Cache-Control": options.cacheControl || "no-cache",
    ...(options.headers || {}),
  };

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": headers["Cache-Control"],
    });
    res.end();
    return;
  }

  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }

  if (body) {
    res.end(body);
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", (error) => {
    console.error("[static]", error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  stream.pipe(res);
}
