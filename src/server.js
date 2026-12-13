import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { config } from "./config.js";
import { db, migrate } from "./db.js";
import {
  AGENT_COOKIE,
  CLIENT_COOKIE,
  authenticateAgent,
  changeAgentPassword,
  clearLoginFailures,
  createAgent,
  createAgentSession,
  getAgentSession,
  loginAllowed,
  publicAgent,
  recordLoginFailure,
  requireCsrf,
  resetAgentPassword,
  revokeAgentSession,
} from "./auth.js";
import {
  cancelRequest,
  claimRequest,
  completeRequest,
  createRequest,
  disableAgent,
  getActiveRequestForClient,
  getCredentialsForAgent,
  getRequestById,
  getRequestForClient,
  getRequestForClientById,
  getRequestHistory,
  heartbeatRequest,
  listAgents,
  listAssignedForAgent,
  listQueue,
  markConnected,
  publicRequest,
  releaseRequest,
  sweep,
} from "./queue.js";
import { createSseHub } from "./sse.js";
import { serveFile, resolveStaticPath } from "./static.js";
import { getRuntimeSettings, saveRuntimeSettings } from "./settings.js";
import {
  HttpError,
  applySecurityHeaders,
  assertString,
  clientIp,
  createRateLimiter,
  readJson,
  sendError,
  sendJson,
  sendText,
} from "./http-utils.js";
import {
  hashIp,
  normalizeDeviceId,
  normalizeDevicePassword,
  parseCookies,
  randomToken,
  serializeCookie,
  clearCookie,
  validateDeviceId,
  validateDevicePassword,
} from "./security.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");
const REMOTE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' ws: wss:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
].join("; ");
const REMOTE_PERMISSIONS = "camera=(), microphone=(), geolocation=(), clipboard-read=(self), clipboard-write=(self)";

function isMainModule() {
  if (!process.argv[1]) return false;
  return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
}

function appendSetCookie(res, cookie) {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) res.setHeader("Set-Cookie", [cookie]);
  else if (Array.isArray(existing)) res.setHeader("Set-Cookie", [...existing, cookie]);
  else res.setHeader("Set-Cookie", [existing, cookie]);
}

function setAgentCookie(res, token) {
  appendSetCookie(res, serializeCookie(AGENT_COOKIE, token, {
    maxAge: config.agentSessionTtlMs,
    path: config.basePath || "/",
    sameSite: "Lax",
    secure: config.secureCookies,
    httpOnly: true,
  }));
}

function clearAgentCookie(res) {
  appendSetCookie(res, clearCookie(AGENT_COOKIE, {
    path: config.basePath || "/",
    sameSite: "Lax",
    secure: config.secureCookies,
    httpOnly: true,
  }));
}

function getClientToken(req) {
  return parseCookies(req.headers.cookie || "")[CLIENT_COOKIE] || null;
}

function setClientCookie(res, token) {
  appendSetCookie(res, serializeCookie(CLIENT_COOKIE, token, {
    maxAge: config.clientSessionTtlMs,
    path: config.basePath || "/",
    sameSite: "Lax",
    secure: config.secureCookies,
    httpOnly: true,
  }));
}

function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin && origin !== config.baseUrl.origin) {
    throw new HttpError(403, "来源校验失败");
  }
}

function requireAuth(req) {
  const auth = getAgentSession(req);
  if (!auth) throw new HttpError(401, "请先登录客服端", "AUTH_REQUIRED");
  return auth;
}

function requireAdmin(auth) {
  if (auth.agent.role !== "admin") throw new HttpError(403, "需要管理员权限");
}

function requireMutation(req, auth) {
  if (!requireCsrf(req, auth.session)) throw new HttpError(403, "CSRF 校验失败，请刷新页面后重试");
}

function buildSnapshot(agentId = null) {
  const queue = listQueue();
  const snapshot = {
    ...queue,
    serverTime: Date.now(),
    config: {
      heartbeatMs: config.heartbeatMs,
      claimTimeoutMs: config.claimTimeoutMs,
      mockRemote: config.mockRemote,
      version: config.version,
    },
  };
  if (agentId) snapshot.myAssigned = listAssignedForAgent(agentId);
  return snapshot;
}

function redirect(res, location) {
  const target = config.basePath && location.startsWith("/") ? `${config.basePath}${location}` : location;
  res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
  res.end();
}

function getPathMatch(pathname, pattern) {
  return pathname.match(pattern);
}

function serveApp(req, res, root, pathname, extraHeaders = {}) {
  applySecurityHeaders(res, { csp: APP_CSP });
  res.setHeader("Content-Security-Policy", APP_CSP);
  res.setHeader("X-Frame-Options", "DENY");
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  serveFile(req, res, resolveStaticPath(root, pathname), { basePath: config.basePath });
}

function serveRemote(req, res, pathname, mock = false) {
  applySecurityHeaders(res, {
    frame: "SAMEORIGIN",
    csp: REMOTE_CSP,
    permissions: REMOTE_PERMISSIONS,
  });
  res.setHeader("Content-Security-Policy", REMOTE_CSP);
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (mock) {
    serveFile(req, res, path.join(config.publicDir, "mock-remote.html"), {
      cacheControl: "no-store",
      basePath: config.basePath,
    });
    return;
  }
  serveFile(req, res, resolveStaticPath(config.remoteDir, pathname.replace(/^\/remote/, "")), {
    basePath: config.basePath,
  });
}

async function handleApi(req, res, url, app) {
  const { hub, createLimiter, heartbeatLimiter } = app;
  const pathname = url.pathname;
  const method = req.method || "GET";

  if (pathname === "/api/config" && method === "GET") {
    sendJson(res, 200, {
      mockRemote: config.mockRemote,
      heartbeatMs: config.heartbeatMs,
      offlineMs: config.offlineMs,
      claimTimeoutMs: config.claimTimeoutMs,
      version: config.version,
    });
    return;
  }

  if (pathname === "/api/requests" && method === "POST") {
    assertSameOrigin(req);
    const ip = clientIp(req);
    if (!createLimiter.check(ip).allowed) throw new HttpError(429, "创建请求过于频繁，请稍后再试");
    const body = await readJson(req);
    const displayName = assertString(body.displayName, "称呼", { min: 1, max: 40 });
    const note = assertString(body.note ?? "", "问题描述", { min: 0, max: 300 });
    const deviceId = normalizeDeviceId(assertString(body.deviceId, "设备 ID", { min: 1, max: 20 }));
    if (!validateDeviceId(deviceId)) throw new HttpError(400, "设备 ID 必须是 9 位数字");
    const password = normalizeDevicePassword(assertString(body.password, "设备密码", { min: 1, max: 32, trim: false }));
    if (!validateDevicePassword(password)) throw new HttpError(400, "设备密码必须是 6 位且不能包含空格");

    let clientToken = getClientToken(req);
    const needsCookie = !clientToken;
    if (!clientToken) clientToken = randomToken(32);

    const result = createRequest({
      displayName,
      note,
      deviceId,
      password,
      clientToken,
      ip: hashIp(ip),
      userAgent: req.headers["user-agent"],
    });
    if (needsCookie) setClientCookie(res, clientToken);
    hub.broadcastSnapshot(buildSnapshot());
    sendJson(res, 201, {
      request: result.publicRequest,
      resumed: result.resumed,
      superseded: result.supersededIds.length,
      heartbeatMs: config.heartbeatMs,
    });
    return;
  }

  const clientMatch = getPathMatch(pathname, /^\/api\/requests\/([0-9a-f-]{36})(?:\/(heartbeat|cancel))?$/i);
  if (clientMatch) {
    const requestId = clientMatch[1];
    const action = clientMatch[2] || null;
    const clientToken = getClientToken(req);
    if (!clientToken) throw new HttpError(404, "没有找到这个请求");

    if (!action && method === "GET") {
      const row = getRequestForClientById(requestId, clientToken);
      if (!row) throw new HttpError(404, "没有找到这个请求");
      sendJson(res, 200, { request: publicRequest(row), heartbeatMs: config.heartbeatMs });
      return;
    }

    if (action === "heartbeat" && method === "POST") {
      assertSameOrigin(req);
      if (!heartbeatLimiter.check(clientIp(req)).allowed) {
        throw new HttpError(429, "心跳请求过于频繁，请稍后再试");
      }
      const before = getRequestForClientById(requestId, clientToken);
      if (!before) throw new HttpError(404, "没有找到这个请求");
      const after = heartbeatRequest(requestId, clientToken);
      if (!after) throw new HttpError(404, "没有找到这个请求");
      if (before.status !== after.status) hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { request: publicRequest(after), heartbeatMs: config.heartbeatMs });
      return;
    }

    if (action === "cancel" && method === "POST") {
      assertSameOrigin(req);
      const cancelled = cancelRequest(requestId, clientToken);
      if (!cancelled) throw new HttpError(409, "这个请求当前无法取消");
      hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { ok: true });
      return;
    }

    throw new HttpError(405, "方法不允许");
  }

  if (pathname === "/api/requests/current" && method === "GET") {
    const clientToken = getClientToken(req);
    if (!clientToken) throw new HttpError(404, "还没有请求");
    const row = getActiveRequestForClient(clientToken) || getRequestForClient(clientToken);
    if (!row) throw new HttpError(404, "还没有请求");
    sendJson(res, 200, { request: publicRequest(row), heartbeatMs: config.heartbeatMs });
    return;
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    assertSameOrigin(req);
    const ip = clientIp(req);
    if (!loginAllowed(ip)) {
      throw new HttpError(429, "登录尝试过多，请 15 分钟后再试");
    }
    const body = await readJson(req);
    const username = assertString(body.username, "用户名", { min: 1, max: 64 });
    const password = assertString(body.password, "密码", { min: 1, max: 256, trim: false });
    const agent = await authenticateAgent(username, password);
    if (!agent) {
      recordLoginFailure(ip);
      throw new HttpError(401, "用户名或密码错误");
    }
    clearLoginFailures(ip);
    const session = createAgentSession(agent, { ip, userAgent: req.headers["user-agent"] });
    hub.closeSessions(session.revokedSessionIds, "replaced_by_new_login");
    setAgentCookie(res, session.token);
    sendJson(res, 200, {
      agent: publicAgent(agent),
      csrf: session.csrf,
      kickedPrevious: session.revokedSessionIds.length,
      expiresAt: Date.now() + config.agentSessionTtlMs,
    });
    return;
  }

  if (pathname === "/api/auth/me" && method === "GET") {
    const auth = requireAuth(req);
    sendJson(res, 200, {
      agent: publicAgent(auth.agent),
      csrf: auth.session.csrf_token,
      expiresAt: auth.session.expires_at,
    });
    return;
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    const auth = getAgentSession(req);
    if (auth) {
      if (!requireCsrf(req, auth.session)) throw new HttpError(403, "CSRF 校验失败");
      revokeAgentSession(auth.session.id);
      hub.closeSession(auth.session.id, "logged_out");
    }
    clearAgentCookie(res);
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
    return;
  }

  if (pathname === "/api/auth/change-password" && method === "POST") {
    const auth = requireAuth(req);
    requireMutation(req, auth);
    const body = await readJson(req);
    const currentPassword = assertString(body.currentPassword, "当前密码", { min: 1, max: 256, trim: false });
    const newPassword = assertString(body.newPassword, "新密码", { min: 8, max: 128, trim: false });
    const changed = await changeAgentPassword(auth.agent.id, currentPassword, newPassword);
    if (!changed) throw new HttpError(400, "当前密码不正确");
    hub.closeAgentSessions(auth.agent.id, "password_changed");
    clearAgentCookie(res);
    sendJson(res, 200, { ok: true, reauth: true });
    return;
  }

  if (pathname === "/api/agent/queue" && method === "GET") {
    const auth = requireAuth(req);
    sendJson(res, 200, buildSnapshot(auth.agent.id));
    return;
  }

  if (pathname === "/api/agent/events" && method === "GET") {
    const auth = requireAuth(req);
    const connection = hub.attach(req, res, auth.session, auth.agent);
    connection.send("snapshot", buildSnapshot(auth.agent.id));
    return;
  }

  if (pathname === "/api/agent/history" && method === "GET") {
    const auth = requireAuth(req);
    const limit = Number.parseInt(url.searchParams.get("limit") || "50", 10) || 50;
    const requests = auth.agent.role === "admin"
      ? getRequestHistory(limit)
      : getRequestHistory(limit, auth.agent.id);
    sendJson(res, 200, { requests });
    return;
  }

  const agentMatch = getPathMatch(
    pathname,
    /^\/api\/agent\/requests\/([0-9a-f-]{36})\/(claim|credentials|connected|release|complete)$/i,
  );
  if (agentMatch && method === "POST") {
    const auth = requireAuth(req);
    requireMutation(req, auth);
    const requestId = agentMatch[1];
    const action = agentMatch[2];

    if (action === "claim") {
      const result = claimRequest(requestId, auth.agent);
      if (!result.ok) {
        throw new HttpError(409, result.status === "not_found" ? "请求不存在" : "这个请求已被其他人接手或已离线", result.status);
      }
      hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { request: result.request });
      return;
    }

    if (action === "credentials") {
      const credentials = getCredentialsForAgent(requestId, auth.agent.id);
      if (!credentials) throw new HttpError(409, "请求未分配给你或已结束");
      res.setHeader("Cache-Control", "no-store, max-age=0");
      res.setHeader("Pragma", "no-cache");
      sendJson(res, 200, { ...credentials, mockRemote: config.mockRemote });
      return;
    }

    if (action === "connected") {
      if (!markConnected(requestId, auth.agent.id)) throw new HttpError(409, "无法标记为已连接");
      hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { request: publicRequest(getRequestById(requestId)) });
      return;
    }

    if (action === "release") {
      if (!releaseRequest(requestId, auth.agent.id)) throw new HttpError(409, "无法释放这个请求");
      hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { ok: true });
      return;
    }

    if (action === "complete") {
      if (!completeRequest(requestId, auth.agent.id)) throw new HttpError(409, "无法结束这个请求");
      hub.broadcastSnapshot(buildSnapshot());
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (pathname === "/api/admin/agents" && method === "GET") {
    const auth = requireAuth(req);
    requireAdmin(auth);
    sendJson(res, 200, { agents: listAgents() });
    return;
  }

  if (pathname === "/api/admin/agents" && method === "POST") {
    const auth = requireAuth(req);
    requireAdmin(auth);
    requireMutation(req, auth);
    const body = await readJson(req);
    const username = assertString(body.username, "用户名", { min: 3, max: 32 });
    const displayName = assertString(body.displayName, "显示名称", { min: 1, max: 40 });
    const password = assertString(body.password, "密码", { min: 8, max: 128, trim: false });
    const role = body.role === "admin" ? "admin" : "agent";
    try {
      const agent = await createAgent({ username, displayName, password, role });
      sendJson(res, 201, { agent: publicAgent(agent) });
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) throw new HttpError(409, "用户名已存在");
      throw new HttpError(400, error.message);
    }
    return;
  }

  const adminMatch = getPathMatch(pathname, /^\/api\/admin\/agents\/([0-9a-f-]{36})\/(reset-password|disable)$/i);
  if (adminMatch && method === "POST") {
    const auth = requireAuth(req);
    requireAdmin(auth);
    requireMutation(req, auth);
    const agentId = adminMatch[1];
    const action = adminMatch[2];
    if (action === "reset-password") {
      const body = await readJson(req);
      const password = assertString(body.password, "新密码", { min: 8, max: 128, trim: false });
      try {
        await resetAgentPassword(agentId, password);
      } catch (error) {
        throw new HttpError(404, error.message);
      }
      hub.closeAgentSessions(agentId, "password_reset");
      sendJson(res, 200, { ok: true });
      return;
    }
    if (action === "disable") {
      const disabled = disableAgent(agentId);
      if (!disabled) throw new HttpError(409, "不能禁用这个账号，或账号不存在");
      hub.closeAgentSessions(agentId, "account_disabled");
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  if (pathname === "/api/admin/settings" && method === "GET") {
    const auth = requireAuth(req);
    requireAdmin(auth);
    sendJson(res, 200, { settings: getRuntimeSettings() });
    return;
  }

  if (pathname === "/api/admin/settings" && method === "POST") {
    const auth = requireAuth(req);
    requireAdmin(auth);
    requireMutation(req, auth);
    const body = await readJson(req);
    const signalingUrl = typeof body.signalingUrl === "string" ? body.signalingUrl : "";
    const iceServers = typeof body.iceServers === "string"
      ? body.iceServers
      : body.iceServers == null
        ? ""
        : JSON.stringify(body.iceServers);
    let settings;
    try {
      settings = saveRuntimeSettings({ signalingUrl, iceServers }, auth.agent);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    hub.broadcastSnapshot(buildSnapshot());
    sendJson(res, 200, { settings });
    return;
  }

  throw new HttpError(404, "接口不存在");
}

async function handle(req, res, app) {
  const method = req.method || "GET";
  const url = new URL(req.url || "/", config.baseUrlString);
  const pathname = url.pathname;
  req.cookies = parseCookies(req.headers.cookie || "");

  applySecurityHeaders(res);
  res.setHeader("Cache-Control", "no-store");

  if (pathname.startsWith("/api/")) {
    if (!["GET", "POST"].includes(method)) throw new HttpError(405, "方法不允许");
    if (pathname === "/api" || pathname === "/api/") throw new HttpError(404, "接口不存在");
    await handleApi(req, res, url, app);
    return;
  }

  if (pathname === "/healthz" && method === "GET") {
    db.prepare("SELECT 1").get();
    sendJson(res, 200, { ok: true, version: config.version, uptime: Math.floor(process.uptime()) });
    return;
  }

  if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "方法不允许");

  if (pathname === "/") {
    serveApp(req, res, config.publicDir, "/index.html");
    return;
  }

  if (pathname === "/help") {
    redirect(res, "/help/");
    return;
  }
  if (pathname === "/agent") {
    redirect(res, "/agent/");
    return;
  }
  if (pathname === "/remote") {
    redirect(res, "/remote/");
    return;
  }

  if (pathname === "/remote/runtime-config.js") {
    const auth = getAgentSession(req);
    if (!auth) throw new HttpError(401, "请先登录客服端");
    const runtimeSettings = getRuntimeSettings();
    const runtime = { clientTag: "web" };
    if (runtimeSettings.signalingUrl) runtime.signalingUrl = runtimeSettings.signalingUrl;
    if (runtimeSettings.iceServers) runtime.iceServers = runtimeSettings.iceServers;
    const script = `window.CROSSDESK_CONFIG = ${JSON.stringify(runtime)};\nwindow.CROSSDESK_EMBED = ${JSON.stringify({ mock: config.mockRemote })};\n`;
    res.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(script),
    });
    res.end(script);
    return;
  }

  if (pathname === "/remote/" || pathname.startsWith("/remote/")) {
    const auth = getAgentSession(req);
    if (!auth) {
      redirect(res, "/agent/?next=remote");
      return;
    }
    serveRemote(req, res, pathname, config.mockRemote);
    return;
  }

  if (pathname.startsWith("/help/")) {
    serveApp(req, res, path.join(config.publicDir, "help"), pathname.replace(/^\/help/, ""));
    return;
  }

  if (pathname.startsWith("/agent/")) {
    serveApp(req, res, path.join(config.publicDir, "agent"), pathname.replace(/^\/agent/, ""));
    return;
  }

  if (pathname.startsWith("/assets/")) {
    serveApp(req, res, config.publicDir, pathname);
    return;
  }

  if (pathname === "/favicon.ico") {
    serveApp(req, res, config.publicDir, "/favicon.ico");
    return;
  }

  throw new HttpError(404, "页面不存在");
}

export async function createApp() {
  await migrate();
  const hub = createSseHub();
  const createLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
  const heartbeatLimiter = createRateLimiter({ windowMs: 60_000, max: 240 });
  const app = { hub, createLimiter, heartbeatLimiter };

  const server = http.createServer((req, res) => {
    handle(req, res, app).catch((error) => {
      if (res.headersSent) {
        console.error("[http] error after headers sent", error);
        res.destroy();
        return;
      }
      sendError(res, error);
    });
  });

  server.on("clientError", (error, socket) => {
    console.warn("[http] client error", error.message);
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  const sweepTimer = setInterval(() => {
    try {
      const changed = sweep();
      if (changed.length > 0) hub.broadcastSnapshot(buildSnapshot());
    } catch (error) {
      console.error("[queue] sweep failed", error);
    }
  }, 2000);
  sweepTimer.unref?.();

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(sweepTimer);
    hub.close();
    await new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return { server, hub, close };
}

export async function start() {
  const app = await createApp();
  await new Promise((resolve, reject) => {
    app.server.once("error", reject);
    app.server.listen(config.port, config.host, () => {
      app.server.off("error", reject);
      resolve();
    });
  });
  const base = config.baseUrlString;
  console.log(`[server] CrossDesk Helpdesk ${config.version} listening on ${config.host}:${config.port}`);
  console.log(`[server] Customer portal: ${base}/help/`);
  console.log(`[server] Agent console:  ${base}/agent/`);
  console.log(`[server] Remote embed:   ${base}/remote/`);
  if (config.mockRemote) console.log("[server] MOCK_REMOTE=1: remote sessions are simulated locally.");
  if (!config.isProduction) console.log("[server] Development mode; see data/initial-admin-password.txt for the first login if generated.");

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${signal} received, shutting down...`);
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  return app;
}

if (isMainModule()) {
  start().catch((error) => {
    console.error("[server] failed to start", error);
    process.exit(1);
  });
}
