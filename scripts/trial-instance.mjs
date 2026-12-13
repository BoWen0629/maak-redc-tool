#!/usr/bin/env node
/*
 * 试用实例一键部署（面向 AI/自动化，非交互）。
 *
 * 在已经装好 Node 24 + nginx 的 Linux 服务器上，为某个客户创建一套独立的
 * CrossDesk helpdesk 试用实例：独立端口、独立数据库、独立密钥、独立管理员账号、
 * 独立 systemd 服务与 nginx 站点，互不影响，也不会动到生产实例。
 *
 * 用法：
 *   sudo node scripts/trial-instance.mjs --name acme --json
 *   sudo node scripts/trial-instance.mjs --name acme --domain trial.公司域名.com --tls --json
 *   sudo node scripts/trial-instance.mjs --name acme --destroy --json
 *   node scripts/trial-instance.mjs --name acme --print      # 只打印计划，不执行
 *
 * 设计约定（供 AI 使用）：
 *   - 所有结果以 JSON 输出到 stdout（--json 时），失败也是 JSON：{"ok":false,"error":"..."}
 *   - 幂等：同名实例已存在时报错；--force 才覆盖
 *   - 不依赖交互，任何缺参直接报错
 *   - 默认给自己签一个 sslip.io 域名：<name>.<公网IP>.sslip.io（无需 DNS 配置）
 */
import { execFileSync, execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAME_PATTERN = /^[a-z][a-z0-9-]{1,23}$/;
const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const OFFICIAL_SIGNALING = "wss://api.crossdesk.cn:9099";

function usage() {
  console.log(`用法:
  sudo node scripts/trial-instance.mjs --name <实例名> [选项]

必填:
  --name <a-z0-9->          实例名，同时作为服务名后缀与默认域名前缀（如 acme）

常用:
  --domain <域名>           对外域名，默认 <name>.<公网IP>.sslip.io
  --host <域名/IP>          对外主机名或 IP（域名模式以外的首选，默认自动探测公网 IP）
  --path <前缀>             挂在该前缀下（如 /t/acme），适合没有备案域名时用「IP + 子路径」
  --port <n>                监听端口；默认从 8790 起自动挑空闲端口
  --admin-user <name>       管理员账号，默认 admin
  --admin-password <pw>     管理员密码，默认随机 16 位
  --run-user <name>         运行用户，默认 ubuntu
  --app-root <dir>          实例父目录，默认 /opt
  --signaling <wss://...>   信令地址，默认官方公共地址
  --tls                     尝试用 certbot 申请 HTTPS（失败自动保留 HTTP）
  --force                   同名实例存在时覆盖
  --destroy                 删除实例（服务、站点、目录）
  --json                    以 JSON 输出结果（推荐给 AI 调用）
  --print                   只打印计划，不执行（可跨平台运行）
  --help
`);
}

function parseArgs(argv) {
  const options = { runUser: "ubuntu", appRoot: "/opt", adminUser: "admin" };
  const values = {
    "--name": "name",
    "--domain": "domain",
    "--host": "host",
    "--path": "pathPrefix",
    "--port": "port",
    "--admin-user": "adminUser",
    "--admin-password": "adminPassword",
    "--run-user": "runUser",
    "--app-root": "appRoot",
    "--signaling": "signaling",
    "--node": "node",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
    if (arg === "--json") { options.json = true; continue; }
    if (arg === "--print") { options.print = true; continue; }
    if (arg === "--tls") { options.tls = true; continue; }
    if (arg === "--force") { options.force = true; continue; }
    if (arg === "--destroy") { options.destroy = true; continue; }
    const key = values[arg];
    if (!key) throw new Error(`无法识别的参数：${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
    i += 1;
    options[key] = value;
  }
  return options;
}

function validateName(name) {
  if (!name || !NAME_PATTERN.test(name)) {
    throw new Error(`实例名不合法：${name || "(空)"}（小写字母开头，只能包含 a-z、0-9、-，2-24 位）`);
  }
  return name;
}

function normalizePrefix(value) {
  if (!value) return "";
  const raw = String(value).trim();
  if (!raw.startsWith("/")) throw new Error(`--path 必须以 / 开头：${raw}`);
  if (raw.includes("..") || raw.includes("//") || /[?#\s]/.test(raw)) throw new Error(`--path 不合法：${raw}`);
  return raw.replace(/\/+$/, "");
}

function serviceName(name) {
  return `helpdesk-${name}`;
}

function publicIpv4() {
  for (const url of ["https://api.ipify.org", "https://ifconfig.me/ip", "https://ipinfo.io/ip"]) {
    try {
      const value = execSync(`curl -fsS --max-time 6 ${url}`, { encoding: "utf8" }).trim();
      if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) return value;
    } catch {
      /* try next */
    }
  }
  return "";
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port }, () => {
      socket.destroy();
      resolve(false);
    });
    socket.on("error", () => resolve(true));
    socket.setTimeout(600, () => {
      socket.destroy();
      resolve(true);
    });
  });
}

async function pickPort(preferred) {
  if (preferred) return Number(preferred);
  for (let port = 8790; port < 8899; port += 1) {
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(port)) return port;
  }
  throw new Error("8790-8899 没有空闲端口");
}

function nodeBinary(explicit) {
  if (explicit) return explicit;
  for (const candidate of ["/opt/node/bin/node", "/usr/local/bin/node", "/usr/bin/node"]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "node";
}

/** 纯函数：根据参数算出完整计划（不碰文件系统，方便测试与 --print）。 */
export function buildPlan(input) {
  const name = validateName(input.name);
  const service = serviceName(name);
  const pathPrefix = normalizePrefix(input.pathPrefix);
  // 目标永远在 Linux 服务器上，统一用 posix 路径（在 Windows 上跑 --print 也一致）。
  const appDir = path.posix.join(input.appRoot || "/opt", `helpdesk-${name}`);
  const dataDir = path.posix.join(appDir, "data");
  const scheme = input.tls ? "https" : "http";
  return {
    name,
    service,
    appDir,
    dataDir,
    envFile: path.posix.join(appDir, ".env"),
    port: Number(input.port),
    domain: input.domain,
    scheme,
    runUser: input.runUser || "ubuntu",
    adminUser: input.adminUser || "admin",
    node: input.node || "node",
    pathPrefix,
    url: `${scheme}://${input.domain}${pathPrefix}`,
    unitPath: `/etc/systemd/system/${service}.service`,
    sitePath: `/etc/nginx/sites-available/${service}.conf`,
    siteLink: `/etc/nginx/sites-enabled/${service}.conf`,
  };
}

export function renderUnit(plan) {
  return `[Unit]
Description=${plan.service} - CrossDesk helpdesk (trial)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${plan.runUser}
Group=${plan.runUser}
WorkingDirectory=${plan.appDir}
EnvironmentFile=${plan.envFile}
ExecStart=${plan.node} ${plan.appDir}/src/server.js
Restart=always
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${plan.dataDir}

[Install]
WantedBy=multi-user.target
`;
}

export function renderSite(plan) {
  if (plan.pathPrefix) {
    return `# CrossDesk helpdesk trial: ${plan.name}（子路径模式）
server {
    listen 80;
    listen [::]:80;
    server_name ${plan.domain};

    client_max_body_size 10m;

    location = ${plan.pathPrefix} {
        return 301 ${plan.pathPrefix}/;
    }

    location ${plan.pathPrefix}/ {
        proxy_pass http://127.0.0.1:${plan.port}/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
`;
  }
  return `# CrossDesk helpdesk trial: ${plan.name}
server {
    listen 80;
    listen [::]:80;
    server_name ${plan.domain};

    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:${plan.port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
`;
}

export function renderEnv(plan, { credentialsKey, adminPassword, signaling }) {
  const lines = [
    "NODE_ENV=production",
    `BASE_URL=${plan.url}`,
    "HOST=127.0.0.1",
    `PORT=${plan.port}`,
    `DATA_DIR=${plan.dataDir}`,
    `DB_PATH=${plan.dataDir}/helpdesk.db`,
    `CREDENTIALS_KEY=${credentialsKey}`,
    `ADMIN_USERNAME=${plan.adminUser}`,
    `ADMIN_PASSWORD=${adminPassword}`,
    "ADMIN_DISPLAY_NAME=管理员",
    `CROSSDESK_SIGNALING_URL=${signaling}`,
    "TRUST_PROXY=1",
    `COOKIE_SECURE=${plan.scheme === "https" ? "1" : "0"}`,
    "MOCK_REMOTE=0",
  ];
  if (plan.pathPrefix) lines.splice(3, 0, `BASE_PATH=${plan.pathPrefix}`);
  return `${lines.join("\n")}\n`;
}

function sh(command, { allowFail = false } = {}) {
  try {
    return execSync(command, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (allowFail) return "";
    const detail = String(error.stderr || error.stdout || error.message).trim().split("\n").slice(-4).join(" | ");
    throw new Error(`${command}\n  -> ${detail}`);
  }
}

function requireRoot() {
  if (process.platform !== "linux") throw new Error("只能在 Linux 服务器上执行（--print 除外）");
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    throw new Error("需要 root 权限：请用 sudo 运行");
  }
}

function ensurePrerequisites() {
  for (const bin of ["nginx", "systemctl", "curl", "tar"]) {
    if (!sh(`command -v ${bin}`, { allowFail: true })) throw new Error(`缺少依赖：${bin}`);
  }
}

function waitHealth(port, timeoutMs = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const body = execSync(`curl -fsS --max-time 2 http://127.0.0.1:${port}/healthz`, { encoding: "utf8" });
      const parsed = JSON.parse(body);
      if (parsed && parsed.ok) return parsed;
    } catch {
      /* keep polling */
    }
    execSync(process.platform === "linux" ? "sleep 1" : "timeout /t 1 >nul", { stdio: "ignore" });
  }
  return null;
}

async function destroy(options) {
  requireRoot();
  const name = validateName(options.name);
  const service = serviceName(name);
  const appDir = path.join(options.appRoot || "/opt", `helpdesk-${name}`);
  sh(`systemctl disable --now ${service}`, { allowFail: true });
  sh(`rm -f /etc/systemd/system/${service}.service /etc/nginx/sites-available/${service}.conf /etc/nginx/sites-enabled/${service}.conf`);
  sh("systemctl daemon-reload", { allowFail: true });
  sh("nginx -t && systemctl reload nginx", { allowFail: true });
  sh(`rm -rf ${appDir}`);
  return { ok: true, action: "destroy", name, service, appDir };
}

async function create(options) {
  requireRoot();
  ensurePrerequisites();
  const name = validateName(options.name);
  const service = serviceName(name);
  const host = (options.domain || options.host || publicIpv4() || sh("hostname -I | awk '{print $1}'")).trim().toLowerCase();
  if (!DOMAIN_PATTERN.test(host) && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    throw new Error(`域名/IP 不合法：${host}`);
  }
  const pathPrefix = normalizePrefix(options.pathPrefix || (options.domain ? "" : `/t/${name}`));
  const port = await pickPort(options.port);
  if (options.port && !(await isPortFree(port))) throw new Error(`端口 ${port} 已被占用`);
  const plan = buildPlan({ name, domain: host, pathPrefix, port, tls: Boolean(options.tls), runUser: options.runUser, appRoot: options.appRoot, adminUser: options.adminUser, node: nodeBinary(options.node) });
  const exists = fs.existsSync(plan.appDir) || sh(`systemctl list-unit-files ${service}.service`, { allowFail: true }).includes(service);
  if (exists && !options.force) throw new Error(`实例 ${name} 已存在：${plan.appDir}；要重建请加 --force`);

  const credentialsKey = crypto.randomBytes(32).toString("base64");
  const adminPassword = options.adminPassword || crypto.randomBytes(12).toString("base64url");
  const signaling = options.signaling || OFFICIAL_SIGNALING;

  // 1) 停止旧实例（--force 重建时）
  if (exists) {
    sh(`systemctl disable --now ${service}`, { allowFail: true });
    sh(`rm -rf ${plan.appDir}`);
  }

  // 2) 复制代码（只要运行必需文件）
  fs.mkdirSync(plan.appDir, { recursive: true });
  sh(`tar -C ${JSON.stringify(ROOT)} -cf - src public scripts package.json | tar -C ${JSON.stringify(plan.appDir)} -xf -`);
  fs.mkdirSync(plan.dataDir, { recursive: true });
  sh(`chown -R ${plan.runUser}:${plan.runUser} ${plan.appDir}`);
  fs.writeFileSync(plan.envFile, renderEnv(plan, { credentialsKey, adminPassword, signaling }), { mode: 0o600 });
  sh(`chown ${plan.runUser}:${plan.runUser} ${plan.envFile} && chmod 600 ${plan.envFile}`);

  // 3) systemd + nginx
  fs.writeFileSync(plan.unitPath, renderUnit(plan));
  fs.writeFileSync(plan.sitePath, renderSite(plan));
  sh(`ln -sf ${plan.sitePath} ${plan.siteLink}`);
  sh("systemctl daemon-reload");
  sh(`systemctl enable --now ${service}`);
  sh("nginx -t");
  sh("systemctl reload nginx");

  // 4) 健康检查
  const health = waitHealth(plan.port);
  if (!health) {
    const logs = sh(`journalctl -u ${service} -n 30 --no-pager`, { allowFail: true });
    throw new Error(`服务启动失败，健康检查未通过。最近日志：\n${logs}`);
  }

  // 5) 可选 HTTPS
  let tlsApplied = false;
  let tlsError = "";
  if (options.tls && !plan.pathPrefix) {
    try {
      sh(`certbot --nginx -d ${plan.domain} --non-interactive --agree-tos --register-unsafely-without-email --redirect`);
      tlsApplied = true;
      plan.scheme = "https";
      plan.url = `https://${plan.domain}`;
      sh(`sed -i 's|^BASE_URL=.*|BASE_URL=${plan.url}|' ${plan.envFile} && sed -i 's|^COOKIE_SECURE=.*|COOKIE_SECURE=1|' ${plan.envFile}`);
      sh(`systemctl restart ${service}`);
    } catch (error) {
      tlsError = String(error.message || error).split("\n")[0];
    }
  }

  return {
    ok: true,
    action: "create",
    name,
    url: plan.url,
    healthz: `${plan.url}/healthz`,
    admin: { username: plan.adminUser, password: adminPassword },
    port: plan.port,
    domain: plan.domain,
    pathPrefix: plan.pathPrefix,
    scheme: plan.scheme,
    tlsApplied,
    ...(tlsError ? { tlsError } : {}),
    service: plan.service,
    appDir: plan.appDir,
    dataDir: plan.dataDir,
    envFile: plan.envFile,
    commands: {
      logs: `journalctl -u ${plan.service} -f`,
      restart: `systemctl restart ${plan.service}`,
      destroy: `node scripts/trial-instance.mjs --name ${name} --destroy --json`,
    },
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.print) {
    if (!options.name) throw new Error("缺少 --name");
    const name = validateName(options.name);
    const host = (options.domain || options.host || "<公网IP>").toLowerCase();
    const pathPrefix = normalizePrefix(options.pathPrefix || (options.domain ? "" : `/t/${name}`));
    const plan = buildPlan({ name, domain: host, pathPrefix, port: options.port || 8790, tls: Boolean(options.tls), runUser: options.runUser, appRoot: options.appRoot, adminUser: options.adminUser, node: nodeBinary(options.node) });
    const payload = {
      ok: true,
      action: options.destroy ? "destroy-plan" : "create-plan",
      plan,
      files: {
        [plan.unitPath]: renderUnit(plan),
        [plan.sitePath]: renderSite(plan),
        [plan.envFile]: renderEnv(plan, { credentialsKey: "<随机生成>", adminPassword: "<随机生成或 --admin-password>", signaling: options.signaling || OFFICIAL_SIGNALING }),
      },
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const result = options.destroy ? await destroy(options) : await create(options);
  console.log(options.json ? JSON.stringify(result) : JSON.stringify(result, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("trial-instance.mjs")) {
  main().catch((error) => {
    const message = String(error.message || error);
    if (process.argv.includes("--json")) console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(`[trial] 失败：${message}`);
    process.exit(1);
  });
}
