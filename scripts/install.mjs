#!/usr/bin/env node
/**
 * 部署向导：为一个全新的服务器生成 .env、systemd 服务与 nginx 站点配置。
 *
 * 这个脚本只在本机/服务器上生成文件，不做任何网络请求，也不安装软件。
 * 生成的 CrossDesk helpdesk 实例与任何已有部署完全独立：数据库、证书密钥、
 * 管理员账号、CrossDesk 信令地址都由这次生成的配置决定。
 *
 * 用法：
 *   node scripts/install.mjs --domain desk.example.com --signaling wss://signal.example.com:9099
 *   node scripts/install.mjs --mode docker --domain desk.example.com
 *   node scripts/install.mjs --ip 203.0.113.10 --signaling wss://203.0.113.10:9099
 *   node scripts/install.mjs --help
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  applyEnvEntries,
  envEntriesFromLines,
  envValueFromLines,
  generateSecret,
  parseEnvLines,
  validateEnvEntry,
  writeEnvFile,
} from "./lib/env-file.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OFFICIAL_SIGNALING = "wss://api.crossdesk.cn:9099";
const DOMAIN_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const SERVICE_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

const ENV_ORDER = [
  "NODE_ENV",
  "BASE_URL",
  "HOST",
  "PORT",
  "DOMAIN",
  "DATA_DIR",
  "DB_PATH",
  "CREDENTIALS_KEY",
  "ADMIN_USERNAME",
  "ADMIN_PASSWORD",
  "ADMIN_DISPLAY_NAME",
  "CROSSDESK_SIGNALING_URL",
  "CROSSDESK_ICE_SERVERS_JSON",
  "TRUST_PROXY",
  "COOKIE_SECURE",
  "MOCK_REMOTE",
];

function usage() {
  console.log(`用法:
  node scripts/install.mjs [选项]
  node scripts/install.mjs --help

必填（二选一）:
  --domain <域名>        对外域名，例如 desk.example.com（推荐，默认 https）
  --ip <公网 IPv4>       没有域名时用 IP 对外（默认 http）

常用选项:
  --mode <systemd|docker>   部署方式，默认 systemd
  --signaling <wss://...>   CrossDesk 信令地址；缺省沿用已有 .env 或官方公共地址
  --ice <json>              可选 ICE 配置 JSON 数组，写入 CROSSDESK_ICE_SERVERS_JSON
  --admin-user <name>       管理员账号，默认 admin
  --admin-password <pw>     管理员密码；缺省随机生成并打印一次
  --port <n>                应用监听端口（systemd），默认 8787
  --data-dir <dir>          数据目录；systemd 默认 <app-dir>/data，docker 固定 /app/data
  --app-dir <dir>           systemd 安装目录，默认 /opt/helpdesk
  --run-user <name>         systemd 运行用户，默认 helpdesk
  --node <path>             node 可执行文件，默认 /usr/bin/node
  --service-name <name>     systemd 服务名，默认 helpdesk
  --out <dir>               生成的服务/nginx 文件目录，默认 deploy/generated
  --env <file>              生成的 .env 路径，默认 ./.env
  --https / --no-https      强制协议；默认有域名用 https，有 IP 用 http
  --tls-cert / --tls-key    HTTPS 证书路径，默认 Let's Encrypt 标准路径
  --force                   覆盖已存在的 .env（默认只更新本次涉及的键）
  --print                   只打印生成结果，不写文件
  --yes, --non-interactive  不交互，缺少必填项直接报错
`);
}

function parseArgs(argv) {
  const options = {
    mode: "systemd",
    port: "8787",
    serviceName: "helpdesk",
    out: "deploy/generated",
    env: ".env",
  };
  const valueOptions = {
    "--mode": "mode",
    "--domain": "domain",
    "--ip": "ip",
    "--port": "port",
    "--bind": "bind",
    "--signaling": "signaling",
    "--ice": "ice",
    "--admin-user": "adminUser",
    "--admin-password": "adminPassword",
    "--data-dir": "dataDir",
    "--app-dir": "appDir",
    "--run-user": "runUser",
    "--node": "node",
    "--service-name": "serviceName",
    "--out": "out",
    "--env": "env",
    "--tls-cert": "tlsCert",
    "--tls-key": "tlsKey",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
    if (arg === "--yes" || arg === "--non-interactive") {
      options.yes = true;
      continue;
    }
    if (arg === "--print") {
      options.print = true;
      continue;
    }
    if (arg === "--force") {
      options.force = true;
      continue;
    }
    if (arg === "--https") {
      options.https = true;
      continue;
    }
    if (arg === "--no-https") {
      options.https = false;
      continue;
    }
    const field = valueOptions[arg];
    if (!field) throw new Error(`无法识别的参数：${arg}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
    index += 1;
    options[field] = value;
  }
  return options;
}

function validateHostname(value) {
  if (!DOMAIN_PATTERN.test(value)) {
    throw new Error(`域名格式不合法：${value}（只写主机名，不要带协议或路径）`);
  }
  return value.toLowerCase();
}

function validateIpv4(value) {
  const match = IPV4_PATTERN.exec(value);
  if (!match) throw new Error(`IPv4 地址不合法：${value}`);
  for (const octet of match.slice(1)) {
    const number = Number(octet);
    if (number < 0 || number > 255) throw new Error(`IPv4 地址不合法：${value}`);
  }
  return value;
}

function validatePort(value) {
  if (!/^\d+$/.test(value)) throw new Error(`端口必须是整数：${value}`);
  const port = Number(value);
  if (port < 1 || port > 65535) throw new Error(`端口必须是 1-65535：${value}`);
  return String(port);
}

function renderTemplate(relative, values) {
  const file = path.join(ROOT, relative);
  const text = fs.readFileSync(file, "utf8");
  return text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (placeholder, key) => {
    if (!(key in values)) throw new Error(`模板 ${relative} 缺少占位符值：${key}`);
    return values[key];
  });
}

async function askQuestions(questions) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answers = {};
  try {
    for (const question of questions) {
      const suffix = question.defaultValue ? `（默认 ${question.defaultValue}）` : "";
      const answer = (await rl.question(`${question.label}${suffix}: `)).trim();
      answers[question.key] = answer || question.defaultValue || "";
    }
  } finally {
    rl.close();
  }
  return answers;
}

async function resolveHost(options) {
  let { domain, ip } = options;
  if (!domain && !ip) {
    if (options.yes || !process.stdin.isTTY) {
      throw new Error("必须提供 --domain 或 --ip；没有域名时用 --ip 指向公网地址");
    }
    const answers = await askQuestions([
      { key: "domain", label: "对外域名（没有域名直接回车）" },
      { key: "ip", label: "公网 IPv4（填了域名可忽略）" },
    ]);
    domain = answers.domain;
    ip = answers.ip;
  }
  if (domain && ip) {
    throw new Error("--domain 与 --ip 只能二选一；域名解析到该 IP 时直接传 --domain");
  }
  if (domain) return { host: validateHostname(domain), isDomain: true };
  if (ip) return { host: validateIpv4(ip), isDomain: false };
  throw new Error("必须提供 --domain 或 --ip；没有域名时用 --ip 指向公网地址");
}

async function resolveSignaling(options, envLines) {
  const existing = envValueFromLines(envLines, "CROSSDESK_SIGNALING_URL");
  let signaling = options.signaling || existing || "";
  if (!signaling) {
    if (!options.yes && process.stdin.isTTY) {
      const answers = await askQuestions([
        {
          key: "signaling",
          label: "CrossDesk 信令地址（wss://自建服务器:9099，回车用官方公共地址）",
          defaultValue: OFFICIAL_SIGNALING,
        },
      ]);
      signaling = answers.signaling;
    } else {
      signaling = OFFICIAL_SIGNALING;
    }
  }
  validateEnvEntry("CROSSDESK_SIGNALING_URL", signaling);
  return signaling;
}

function buildEnvEntries({ mode, host, isDomain, scheme, options, appDir, dataDir, signaling, existing }) {
  const env = new Map();
  env.set("NODE_ENV", "production");
  env.set("BASE_URL", `${scheme}://${host}`);
  env.set("HOST", mode === "docker" ? "0.0.0.0" : options.bind || "127.0.0.1");
  env.set("PORT", mode === "docker" ? "8787" : options.port);
  if (mode === "docker") env.set("DOMAIN", host);
  env.set("DATA_DIR", dataDir);
  env.set("DB_PATH", `${dataDir}/helpdesk.db`);
  // 重跑向导时保留已有密钥，避免旧请求的凭据无法解密；--force 才会重新生成。
  const keep = (key) => (options.force ? undefined : existing.get(key));
  env.set("CREDENTIALS_KEY", options.credentialsKey || keep("CREDENTIALS_KEY") || randomBytes(32).toString("base64"));
  env.set("ADMIN_USERNAME", options.adminUser || keep("ADMIN_USERNAME") || "admin");
  env.set("ADMIN_PASSWORD", options.adminPassword || keep("ADMIN_PASSWORD") || generateSecret(18));
  env.set("ADMIN_DISPLAY_NAME", "管理员");
  env.set("CROSSDESK_SIGNALING_URL", signaling);
  if (options.ice) env.set("CROSSDESK_ICE_SERVERS_JSON", options.ice);
  env.set("TRUST_PROXY", "1");
  env.set("COOKIE_SECURE", scheme === "https" ? "1" : "0");
  env.set("MOCK_REMOTE", "0");
  for (const [key, value] of env) validateEnvEntry(key, value);
  return [...env].sort((a, b) => ENV_ORDER.indexOf(a[0]) - ENV_ORDER.indexOf(b[0]));
}

function stepsFor({ mode, host, outDir, serviceName, runUser, envPath, appDir, port, scheme }) {
  const steps = [];
  if (mode === "docker") {
    steps.push(
      "把代码放到服务器任意目录，进入该目录（本向导生成的 .env 与 compose.yaml 同级使用）",
      "启动：docker compose up -d --build",
      "查看：docker compose ps && docker compose logs -f helpdesk",
      `打开 https://${host}/ ，Caddy 会自动申请证书（需要 80/443 可访问）`,
      "CrossDesk 信令/ICE 可在客服端「系统设置」里随时改，不必重建容器",
      "数据在 Docker volume crossdesk-helpdesk_helpdesk-data，升级前先备份该 volume",
    );
    return steps.map((step, index) => `${index + 1}) ${step}`);
  }
  const envDir = path.dirname(envPath);
  steps.push(
    `创建运行用户：sudo useradd --system --home ${appDir} --shell /usr/sbin/nologin ${runUser}`,
    `上传代码到 ${appDir}，确保 Node >= 24（本项目无第三方运行依赖）`,
    `安装配置：sudo install -m 600 ${envPath} ${appDir}/.env && sudo chown -R ${runUser}:${runUser} ${appDir}`,
    `安装服务：sudo install -m 644 ${outDir}/${serviceName}.service /etc/systemd/system/\n   sudo systemctl daemon-reload && sudo systemctl enable --now ${serviceName}\n   systemctl status ${serviceName} --no-pager`,
    `反向代理：sudo install -m 644 ${outDir}/${serviceName}.conf /etc/nginx/sites-available/${serviceName}.conf\n   sudo ln -sf /etc/nginx/sites-available/${serviceName}.conf /etc/nginx/sites-enabled/${serviceName}.conf\n   sudo nginx -t && sudo systemctl reload nginx`,
  );
  if (scheme === "https") {
    steps.push(
      `证书：sudo certbot certonly --webroot -w /var/www/html -d ${host}\n   再把 ${outDir}/${serviceName}-tls.conf 一起启用（或让 certbot --nginx 自动改写）`,
    );
  }
  steps.push(
    `放行端口：sudo ufw allow 'Nginx Full'（或 80/443）`,
    `验证：curl -fsS http://127.0.0.1:${port}/healthz && curl -fsS http://${host}/healthz`,
    `首次登录客服端 ${scheme}://${host}/agent/ ，账号见 .env 的 ADMIN_USERNAME / ADMIN_PASSWORD\n   注意 ${envDir} 只是生成目录，实际生效的是 ${appDir}/.env`,
  );
  return steps.map((step, index) => `${index + 1}) ${step}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!["systemd", "docker"].includes(options.mode)) {
    throw new Error(`--mode 只能是 systemd 或 docker，收到：${options.mode}`);
  }
  if (!SERVICE_NAME_PATTERN.test(options.serviceName)) {
    throw new Error(`--service-name 只能是小写字母、数字和连字符：${options.serviceName}`);
  }
  validatePort(options.port);
  if (options.mode === "docker" && String(options.port) !== "8787") {
    throw new Error("docker 模式固定监听容器内 8787，请不要再传 --port");
  }

  const envPath = path.resolve(options.env);
  const envLines = fs.existsSync(envPath) ? parseEnvLines(fs.readFileSync(envPath, "utf8")) : [];
  const { host, isDomain } = await resolveHost(options);
  if (options.mode === "docker" && !isDomain) {
    throw new Error("docker 模式使用 Caddy 自动签证书，必须提供 --domain");
  }
  const scheme = options.https === true ? "https" : options.https === false ? "http" : isDomain ? "https" : "http";
  if (options.mode === "docker") {
    // Caddy 的 compose 配置固定使用 https://${DOMAIN}。
  }
  const signaling = await resolveSignaling(options, envLines);

  const appDir = path.posix.join(options.appDir || (options.mode === "docker" ? "/app" : "/opt/helpdesk"));
  const dataDir = options.dataDir
    ? options.dataDir
    : options.mode === "docker"
      ? "/app/data"
      : `${appDir}/data`;

  const entries = buildEnvEntries({
    mode: options.mode,
    host,
    isDomain,
    scheme,
    options,
    appDir,
    dataDir,
    signaling,
    existing: new Map(envEntriesFromLines(envLines)),
  });

  const generatedEnvLines = applyEnvEntries(options.force ? [] : envLines, entries);
  const outDir = path.resolve(options.out);
  const serviceName = options.serviceName;
  const runUser = options.runUser || "helpdesk";
  const rendered = [];
  if (options.mode === "systemd") {
    rendered.push([
      path.join(outDir, `${serviceName}.service`),
      renderTemplate("deploy/templates/helpdesk.service.tmpl", {
        SERVICE_NAME: serviceName,
        RUN_USER: runUser,
        APP_DIR: appDir,
        ENV_FILE: `${appDir}/.env`,
        NODE: options.node || "/usr/bin/node",
        DATA_DIR: dataDir,
      }),
    ]);
    rendered.push([
      path.join(outDir, `${serviceName}.conf`),
      renderTemplate("deploy/templates/nginx-helpdesk.conf.tmpl", {
        SERVER_NAME: host,
        UPSTREAM: `http://${options.bind || "127.0.0.1"}:${options.port}`,
      }),
    ]);
    if (scheme === "https") {
      rendered.push([
        path.join(outDir, `${serviceName}-tls.conf`),
        renderTemplate("deploy/templates/nginx-helpdesk-tls.conf.tmpl", {
          SERVER_NAME: host,
          UPSTREAM: `http://${options.bind || "127.0.0.1"}:${options.port}`,
          TLS_CERT: options.tlsCert || `/etc/letsencrypt/live/${host}/fullchain.pem`,
          TLS_KEY: options.tlsKey || `/etc/letsencrypt/live/${host}/privkey.pem`,
        }),
      ]);
    }
  }

  const warnings = [];
  if (signalQualityIssue(signaling)) {
    warnings.push(`CROSSDESK_SIGNALING_URL 仍指向官方公共地址 ${OFFICIAL_SIGNALING}；交付前建议改成客户自建的 CrossDesk 信令地址。`);
  }
  if (scheme === "http") {
    warnings.push("当前是 HTTP：远程协助凭据会明文经过网络，正式交付前请配置域名 + HTTPS。");
  }
  if (appDir.startsWith("/home/")) {
    warnings.push("systemd 模板启用了 ProtectHome=true；应用目录放在 /home 下会启动失败，请改用 /opt 或 /srv。");
  }

  if (options.print) {
    console.log("--- .env ---");
    console.log(generatedEnvLines.join("\n").trim());
    for (const [file, content] of rendered) {
      console.log(`\n--- ${file} ---`);
      console.log(content.trim());
    }
  } else {
    writeEnvFile(envPath, generatedEnvLines);
    for (const [file, content] of rendered) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, { mode: 0o644 });
    }
    console.log(`✅ 已写入配置：${envPath}`);
    for (const [file] of rendered) console.log(`✅ 已生成部署文件：${file}`);
  }

  if (warnings.length) {
    console.log("");
    for (const warning of warnings) console.log(`⚠️  ${warning}`);
  }

  const envEntries = new Map(entries);
  console.log("\n管理员账号：%s，密码：%s", envEntries.get("ADMIN_USERNAME"), envEntries.get("ADMIN_PASSWORD"));
  console.log(`CrossDesk 信令：${signaling}`);
  console.log(`数据库：${envEntries.get("DB_PATH")}（全新空库，与任何已有实例无关）`);

  console.log("\n下一步：");
  const steps = stepsFor({
    mode: options.mode,
    host,
    outDir,
    serviceName,
    runUser,
    envPath,
    appDir,
    port: options.port,
    scheme,
  });
  for (const step of steps) console.log(`  ${step}`);
}

function signalQualityIssue(signaling) {
  return signaling === OFFICIAL_SIGNALING;
}

main().catch((error) => {
  console.error(`安装向导失败：${error.message}`);
  process.exit(1);
});
