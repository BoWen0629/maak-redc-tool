import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = path.resolve("test/.tmp-api");
const DB = path.join(TMP, "helpdesk.db");
const ADMIN_PASSWORD = "Api-Test-Password-2026!";
let child;
let logs = "";

function startServer() {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
  child = spawn(process.execPath, ["src/server.js"], {
    cwd: path.resolve("."),
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: String(PORT),
      BASE_URL: BASE,
      DATA_DIR: TMP,
      DB_PATH: DB,
      ADMIN_USERNAME: "admin",
      ADMIN_PASSWORD,
      ADMIN_DISPLAY_NAME: "测试管理员",
      CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
      CROSSDESK_SIGNALING_URL: "wss://signaling.test:9099",
      MOCK_REMOTE: "1",
      TRUST_PROXY: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { logs += chunk; });
  child.stderr.on("data", (chunk) => { logs += chunk; });
}

async function waitForServer() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server exited early:\n${logs}`);
    try {
      const response = await fetch(`${BASE}/healthz`);
      if (response.ok) return;
    } catch {
      // not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become ready:\n${logs}`);
}

async function request(pathname, { method = "GET", body, cookie, csrf } = {}) {
  const headers = { origin: BASE };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  if (csrf) headers["x-csrf-token"] = csrf;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  const setCookie = response.headers.getSetCookie?.() || [];
  return { response, data, cookie: setCookie.map((item) => item.split(";")[0]).join("; ") };
}

async function createRequest(cookie, overrides = {}) {
  return request("/api/requests", {
    method: "POST",
    cookie,
    body: {
      displayName: "接口测试用户",
      deviceId: "123456789",
      password: "Abc123",
      note: "API 测试请求",
      ...overrides,
    },
  });
}

before(async () => {
  startServer();
  await waitForServer();
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await Promise.race([
      once(child, "exit"),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("health and public config", async () => {
  const health = await request("/healthz");
  assert.equal(health.response.status, 200);
  assert.equal(health.data.ok, true);
  const config = await request("/api/config");
  assert.equal(config.response.status, 200);
  assert.equal(config.data.mockRemote, true);
  assert.ok(config.data.heartbeatMs > 0);
  assert.equal(config.data.version, JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
});

test("anonymous customer can queue, agent can claim and complete", async () => {
  const login = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: ADMIN_PASSWORD },
  });
  assert.equal(login.response.status, 200);
  assert.ok(login.data.csrf);
  const agentCookie = login.cookie;

  const created = await createRequest("");
  assert.equal(created.response.status, 201);
  assert.equal(created.data.request.status, "waiting");
  assert.equal(created.data.request.displayName, "接口测试用户");
  assert.ok(created.cookie.includes("cd_client="));
  const clientCookie = created.cookie;
  const requestId = created.data.request.id;

  const queue = await request("/api/agent/queue", { cookie: agentCookie });
  assert.equal(queue.response.status, 200);
  assert.ok(queue.data.waiting.some((item) => item.id === requestId));

  const noCsrf = await request(`/api/agent/requests/${requestId}/claim`, {
    method: "POST",
    cookie: agentCookie,
  });
  assert.equal(noCsrf.response.status, 403);

  const claim = await request(`/api/agent/requests/${requestId}/claim`, {
    method: "POST",
    cookie: agentCookie,
    csrf: login.data.csrf,
  });
  assert.equal(claim.response.status, 200);
  assert.equal(claim.data.request.status, "assigned");

  const credentials = await request(`/api/agent/requests/${requestId}/credentials`, {
    method: "POST",
    cookie: agentCookie,
    csrf: login.data.csrf,
  });
  assert.equal(credentials.response.status, 200);
  assert.equal(credentials.data.deviceId, "123456789");
  assert.equal(credentials.data.password, "Abc123");
  assert.equal(credentials.data.mockRemote, true);

  const db = new DatabaseSync(DB, { readOnly: true });
  const stored = db.prepare("SELECT device_id_cipher, password_cipher FROM requests WHERE id = ?").get(requestId);
  assert.ok(stored.device_id_cipher);
  assert.ok(!stored.device_id_cipher.includes("123456789"));
  assert.ok(!stored.password_cipher.includes("Abc123"));
  db.close();

  const connected = await request(`/api/agent/requests/${requestId}/connected`, {
    method: "POST",
    cookie: agentCookie,
    csrf: login.data.csrf,
  });
  assert.equal(connected.response.status, 200);
  assert.equal(connected.data.request.status, "connected");

  const heartbeat = await request(`/api/requests/${requestId}/heartbeat`, {
    method: "POST",
    cookie: clientCookie,
  });
  assert.equal(heartbeat.response.status, 200);

  const completed = await request(`/api/agent/requests/${requestId}/complete`, {
    method: "POST",
    cookie: agentCookie,
    csrf: login.data.csrf,
  });
  assert.equal(completed.response.status, 200);

  const current = await request("/api/requests/current", { cookie: clientCookie });
  assert.equal(current.response.status, 200);
  assert.equal(current.data.request.status, "completed");

  const afterComplete = new DatabaseSync(DB, { readOnly: true });
  const cleared = afterComplete.prepare("SELECT device_id_cipher, password_cipher FROM requests WHERE id = ?").get(requestId);
  assert.equal(cleared.device_id_cipher, null);
  assert.equal(cleared.password_cipher, null);
  afterComplete.close();
});

test("anonymous browser cannot read another browser's request", async () => {
  const first = await createRequest("", {
    displayName: "请求所有者",
    deviceId: "323456789",
    password: "Owner1",
  });
  assert.equal(first.response.status, 201);
  const requestId = first.data.request.id;

  const second = await createRequest("", {
    displayName: "其他客户",
    deviceId: "323456788",
    password: "Other1",
  });
  assert.equal(second.response.status, 201);

  const denied = await request(`/api/requests/${requestId}`, { cookie: second.cookie });
  assert.equal(denied.response.status, 404);

  const deniedCancel = await request(`/api/requests/${requestId}/cancel`, {
    method: "POST",
    cookie: second.cookie,
  });
  assert.equal(deniedCancel.response.status, 409);

  const allowed = await request(`/api/requests/${requestId}`, { cookie: first.cookie });
  assert.equal(allowed.response.status, 200);
});

test("new request for the same device supersedes the old one", async () => {
  const first = await createRequest("", {
    displayName: "设备一",
    deviceId: "223456789",
    password: "First1",
  });
  assert.equal(first.response.status, 201);

  const second = await createRequest("", {
    displayName: "设备一再次求助",
    deviceId: "223456789",
    password: "Secnd2",
  });
  assert.equal(second.response.status, 201);
  assert.equal(second.data.superseded, 1);

  const oldCurrent = await request("/api/requests/current", { cookie: first.cookie });
  assert.equal(oldCurrent.response.status, 200);
  assert.notEqual(oldCurrent.data.request.status, "waiting");
});

test("same browser resumes its active queue request", async () => {
  const first = await createRequest("", {
    displayName: "可恢复用户",
    deviceId: "523456789",
    password: "Resum1",
  });
  assert.equal(first.response.status, 201);

  const resumed = await createRequest(first.cookie, {
    displayName: "可恢复用户",
    deviceId: "523456789",
    password: "Resum1",
  });
  assert.equal(resumed.response.status, 201);
  assert.equal(resumed.data.resumed, true);
  assert.equal(resumed.data.request.id, first.data.request.id);
});

test("logging in again revokes the previous agent single session", async () => {
  const first = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: ADMIN_PASSWORD },
  });
  assert.equal(first.response.status, 200);
  const firstCookie = first.cookie;

  const second = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: ADMIN_PASSWORD },
  });
  assert.equal(second.response.status, 200);
  assert.ok(second.data.kickedPrevious >= 1);

  const oldSession = await request("/api/auth/me", { cookie: firstCookie });
  assert.equal(oldSession.response.status, 401);

  const newSession = await request("/api/auth/me", { cookie: second.cookie });
  assert.equal(newSession.response.status, 200);
  assert.equal(newSession.data.agent.username, "admin");
});

async function adminLogin() {
  const login = await request("/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: ADMIN_PASSWORD },
  });
  assert.equal(login.response.status, 200);
  return { cookie: login.cookie, csrf: login.data.csrf };
}

test("runtime settings default to env and can be overridden then reset", async () => {
  const admin = await adminLogin();

  const initial = await request("/api/admin/settings", { cookie: admin.cookie });
  assert.equal(initial.response.status, 200);
  assert.equal(initial.data.settings.signalingUrl, "wss://signaling.test:9099");
  assert.equal(initial.data.settings.signalingUrlSource, "env");
  assert.equal(initial.data.settings.instance.baseUrl, BASE);

  const updated = await request("/api/admin/settings", {
    method: "POST",
    cookie: admin.cookie,
    csrf: admin.csrf,
    body: {
      signalingUrl: "wss://desk-2.example.com:9099/",
      iceServers: [{ urls: ["turn:turn.example.com:3478"], username: "u", credential: "p" }],
    },
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.data.settings.signalingUrl, "wss://desk-2.example.com:9099");
  assert.equal(updated.data.settings.signalingUrlSource, "database");
  assert.equal(updated.data.settings.iceServers[0].urls[0], "turn:turn.example.com:3478");
  assert.equal(updated.data.settings.updatedBy, "admin");

  const runtime = await fetch(`${BASE}/remote/runtime-config.js`, {
    headers: { cookie: admin.cookie },
  });
  assert.equal(runtime.status, 200);
  const runtimeText = await runtime.text();
  assert.match(runtimeText, /desk-2\.example\.com:9099/);
  assert.match(runtimeText, /turn:turn\.example\.com:3478/);

  const badUrl = await request("/api/admin/settings", {
    method: "POST",
    cookie: admin.cookie,
    csrf: admin.csrf,
    body: { signalingUrl: "https://not-a-signal-url" },
  });
  assert.equal(badUrl.response.status, 400);

  const badIce = await request("/api/admin/settings", {
    method: "POST",
    cookie: admin.cookie,
    csrf: admin.csrf,
    body: { signalingUrl: "wss://desk-2.example.com:9099", iceServers: "{not json" },
  });
  assert.equal(badIce.response.status, 400);

  const reset = await request("/api/admin/settings", {
    method: "POST",
    cookie: admin.cookie,
    csrf: admin.csrf,
    body: { signalingUrl: "", iceServers: "" },
  });
  assert.equal(reset.response.status, 200);
  assert.equal(reset.data.settings.signalingUrlSource, "env");
  assert.equal(reset.data.settings.signalingUrl, "wss://signaling.test:9099");
  assert.equal(reset.data.settings.iceServers, null);
});

test("runtime settings are admin only and require csrf", async () => {
  const admin = await adminLogin();
  const created = await request("/api/admin/agents", {
    method: "POST",
    cookie: admin.cookie,
    csrf: admin.csrf,
    body: {
      username: "settings-agent",
      displayName: "普通客服",
      password: "Settings-Agent-2026",
      role: "agent",
    },
  });
  assert.equal(created.response.status, 201);

  const agentLogin = await request("/api/auth/login", {
    method: "POST",
    body: { username: "settings-agent", password: "Settings-Agent-2026" },
  });
  assert.equal(agentLogin.response.status, 200);

  const forbidden = await request("/api/admin/settings", { cookie: agentLogin.cookie });
  assert.equal(forbidden.response.status, 403);

  const noCsrf = await request("/api/admin/settings", {
    method: "POST",
    cookie: agentLogin.cookie,
    body: { signalingUrl: "wss://evil.example.com:9099" },
  });
  assert.equal(noCsrf.response.status, 403);
});
