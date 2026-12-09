import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CDP = process.env.CDP_URL || "http://127.0.0.1:9223";
const BASE = process.env.BASE_URL || "http://127.0.0.1:8790";
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "Admin-Test-2026!";
const ARTIFACTS = "artifacts";

class CdpPage {
  constructor(target) {
    this.target = target;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.errors = [];
  }

  async open() {
    this.ws = new WebSocket(this.target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(
          message.params.exceptionDetails.exception?.description ||
            message.params.exceptionDetails.text
        );
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        this.errors.push(
          message.params.args
            .map((arg) => arg.value ?? arg.description ?? "")
            .join(" ")
        );
      }
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Log.enable");
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1000,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor(`document.readyState === "complete"`, 15000);
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text
      );
    }
    return result.result.value;
  }

  async waitFor(expression, timeout = 10000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      try {
        if (await this.evaluate(`Boolean(${expression})`)) return true;
      } catch (error) {
        if (!/Execution context was destroyed|Cannot find context/.test(error.message)) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  async screenshot(name) {
    const result = await this.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    const path = join(ARTIFACTS, name);
    await writeFile(path, Buffer.from(result.data, "base64"));
    return path;
  }

  close() {
    this.ws?.close();
  }
}

async function newPage(url) {
  const response = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, {
    method: "PUT",
  });
  if (!response.ok) throw new Error(`Cannot create tab: ${response.status}`);
  const target = await response.json();
  const page = new CdpPage(target);
  await page.open();
  await page.waitFor(`document.readyState === "complete"`, 15000);
  return page;
}

function log(step, detail = "") {
  console.log(`[browser] ${step}${detail ? `: ${detail}` : ""}`);
}

await mkdir(ARTIFACTS, { recursive: true });
const stamp = Date.now().toString().slice(-6);
const customerName = `端到端测试 ${stamp}`;
const deviceId = process.env.DEVICE_ID || String(830000000 + Number(stamp)).slice(0, 9).padEnd(9, "0");
const password = process.env.DEVICE_PASSWORD || "Abc123";

const customer = await newPage(`${BASE}/help/`);
await customer.send("Network.enable");
await customer.send("Network.clearBrowserCookies");
await customer.navigate(`${BASE}/help/`);
log("customer page loaded", customer.target.url);

let agent = null;
try {
  await customer.waitFor('document.getElementById("help-form")');
  await customer.screenshot("customer-form.png");
  log("customer anonymous form loaded");

  await customer.evaluate(`(() => {
    const set = (id, value) => {
      const node = document.getElementById(id);
      node.value = value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    };
    set("display-name", ${JSON.stringify(customerName)});
    set("device-id", ${JSON.stringify(deviceId)});
    set("device-password", ${JSON.stringify(password)});
    set("note", "端到端冒烟测试：验证排队、接入和模拟远程会话。");
    document.getElementById("help-form").requestSubmit();
  })()`);

  await customer.waitFor('!document.getElementById("queue-view").hidden', 10000);
  const queueText = await customer.evaluate(
    'document.getElementById("queue-view").innerText'
  );
  if (!queueText.includes("排队中请勿关闭窗口")) {
    throw new Error("Customer queue warning is missing");
  }
  if (!queueText.includes("排队中")) {
    throw new Error("Customer queue status is missing");
  }
  await customer.screenshot("customer-queue.png");
  log("customer queued", customerName);

  agent = await newPage(`${BASE}/agent/`);
  log("agent page loaded");
  await agent.waitFor('document.getElementById("login-form")');
  await agent.evaluate(`(() => {
    const set = (id, value) => {
      const node = document.getElementById(id);
      node.value = value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
    };
    set("login-username", ${JSON.stringify(ADMIN_USER)});
    set("login-password", ${JSON.stringify(ADMIN_PASSWORD)});
    document.getElementById("login-form").requestSubmit();
  })()`);
  await agent.waitFor('!document.getElementById("console-view").hidden', 12000);
  await agent.waitFor('document.getElementById("stat-waiting").textContent !== "0"', 8000);
  log("agent logged in");

  const found = await agent.evaluate(`(() => {
    const cards = [...document.querySelectorAll("#queue-list .request-card")];
    const card = cards.find((item) => item.innerText.includes(${JSON.stringify(customerName)}));
    if (!card) return false;
    card.querySelector(".claim-btn").click();
    return true;
  })()`);
  if (!found) throw new Error("Queue card for test request was not found");

  await agent.waitFor('!document.getElementById("remote-modal").hidden', 12000);
  await agent.waitFor(
    'document.getElementById("remote-state-text").textContent.includes("已连接")',
    20000
  );
  const remoteState = await agent.evaluate(
    'document.getElementById("remote-state-text").textContent'
  );
  const remoteFrameVisible = await agent.evaluate(
    '!document.getElementById("remote-frame").hidden'
  );
  if (!remoteFrameVisible) throw new Error("Remote frame did not become visible");
  await agent.screenshot("agent-remote.png");
  log("remote connected", remoteState);

  await agent.evaluate('document.getElementById("remote-complete-button").click()');
  await agent.waitFor('document.getElementById("remote-modal").hidden', 12000);
  await agent.waitFor('document.getElementById("active-banner").hidden', 12000);
  log("session completed");

  await agent.evaluate('document.getElementById("tab-button-history").click()');
  await agent.waitFor('!document.getElementById("tab-history").hidden', 4000);
  await agent.waitFor(
    `document.getElementById("history-body").innerText.includes(${JSON.stringify(customerName)})`,
    10000
  );
  await agent.screenshot("agent-history.png");
  log("history contains completed session");

  await customer.waitFor(
    'document.getElementById("queue-final").hidden === false',
    15000
  );
  const finalText = await customer.evaluate(
    'document.getElementById("queue-final").innerText'
  );
  if (!finalText.includes("已完成")) throw new Error("Customer final state is not completed");
  log("customer sees completed state");

  await agent.waitFor(
    'document.getElementById("sse-label").textContent.includes("已连接")',
    8000
  );

  const secondLogin = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: BASE,
      "user-agent": "helpdesk-smoke-second-device/1.0",
    },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
  });
  const secondLoginBody = await secondLogin.json();
  if (!secondLogin.ok) {
    throw new Error(`Second-device login failed: ${secondLogin.status} ${JSON.stringify(secondLoginBody)}`);
  }
  if (secondLoginBody.kickedPrevious < 1) {
    throw new Error("Second-device login did not revoke the prior session");
  }
  await agent.waitFor('!document.getElementById("login-view").hidden', 12000);
  const kickedText = await agent.evaluate(
    'document.getElementById("login-notice").textContent'
  );
  if (!kickedText.includes("另一台设备")) {
    throw new Error(`Single-session kick notice missing: ${kickedText}`);
  }
  log("single-session kick verified", kickedText.trim());

  await customer.screenshot("customer-completed.png");
  await agent.screenshot("agent-kicked.png");

  if (agent.errors.length) {
    console.warn("[browser] agent console errors:", agent.errors);
  }
  if (customer.errors.length) {
    console.warn("[browser] customer console errors:", customer.errors);
  }
  log("PASS");
} finally {
  customer.close();
  agent?.close();
  await new Promise((resolve) => setTimeout(resolve, 200));
}
