#!/usr/bin/env node
/**
 * 升级向导：把一个发布包（git archive 生成的 .tar.gz）安全地覆盖到已部署实例上。
 *
 *   node scripts/update.mjs --bundle helpdesk-1.0.1.tar.gz
 *   node scripts/update.mjs --check
 *   node scripts/update.mjs --rollback /var/backups/helpdesk/20261213-2100
 *
 * 设计约束：
 *   - 只覆盖代码（src/ public/ scripts/ package.json 等），永不改动 .env 与 data/；
 *   - 升级前把代码与数据目录一起备份，升级后健康检查失败自动回滚；
 *   - 以 root / sudo 运行（需要 systemctl 与目录写权限）。
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const DEFAULT_APP_DIR = "/opt/helpdesk";
const DEFAULT_SERVICE = "helpdesk";
const DEFAULT_KEEP = 5;
const HEALTH_RETRIES = 40;
const HEALTH_INTERVAL_MS = 500;

function parseArgs(argv) {
  const options = {
    bundle: "",
    appDir: "",
    service: "",
    backupDir: "",
    keep: DEFAULT_KEEP,
    check: false,
    dryRun: false,
    rollback: "",
    healthUrl: "",
    noHealth: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} 缺少参数`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--bundle": options.bundle = next(); break;
      case "--app-dir": options.appDir = next(); break;
      case "--service": options.service = next(); break;
      case "--backup-dir": options.backupDir = next(); break;
      case "--keep": options.keep = Math.max(1, Number.parseInt(next(), 10) || DEFAULT_KEEP); break;
      case "--rollback": options.rollback = next(); break;
      case "--health-url": options.healthUrl = next(); break;
      case "--no-health": options.noHealth = true; break;
      case "--check": options.check = true; break;
      case "--dry-run": options.dryRun = true; break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function usage() {
  return `用法：node scripts/update.mjs [选项]

  --check                    只查看当前版本、服务状态与数据大小，不做修改
  --bundle <file>            发布包（git archive 生成的 .tar.gz）
  --app-dir <dir>            已部署目录，默认 ${DEFAULT_APP_DIR}
  --service <name>           systemd 服务名，默认 ${DEFAULT_SERVICE}
  --backup-dir <dir>         备份目录，默认 <app-dir>/../backups/helpdesk
  --keep <n>                 保留最近几份备份，默认 ${DEFAULT_KEEP}
  --rollback <dir>           从某个备份目录回滚（含 code.tar.gz 与数据包）
  --health-url <url>         健康检查地址，默认按 .env 的 PORT 拼 http://127.0.0.1:<port>/healthz
  --no-health                跳过健康检查（不推荐）
  --dry-run                  只打印将要执行的动作
`;
}

function parseEnvFile(text) {
  const values = new Map();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

function healthUrlFor(envText, explicit) {
  if (explicit) return explicit;
  const env = parseEnvFile(envText || "");
  const port = env.get("PORT") || "8787";
  return `http://127.0.0.1:${port}/healthz`;
}

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function run(command, args, { dryRun = false, cwd } = {}) {
  if (dryRun) {
    console.log(`[dry-run] ${command} ${args.join(" ")}`);
    return { status: 0, stdout: "" };
  }
  const result = spawnSync(command, args, { stdio: ["inherit", "pipe", "inherit"], cwd, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: result.stdout || "" };
}

function mustRun(command, args, options) {
  const result = run(command, args, options);
  if (result.status !== 0) throw new Error(`${command} 执行失败（退出码 ${result.status}）`);
  return result;
}

function readVersion(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version || "unknown";
  } catch {
    return "unknown";
  }
}

function listBackups(backupDir) {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function pruneBackups(backupDir, keep, { dryRun = false } = {}) {
  const dirs = listBackups(backupDir);
  const excess = dirs.slice(0, Math.max(0, dirs.length - keep));
  for (const name of excess) {
    const target = path.join(backupDir, name);
    if (dryRun) {
      console.log(`[dry-run] 删除旧备份 ${target}`);
      continue;
    }
    fs.rmSync(target, { recursive: true, force: true });
    console.log(`已删除旧备份 ${target}`);
  }
  return excess.length;
}

function copyTree(source, target, { exclude = [] } = {}) {
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (exclude.includes(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      copyTree(from, to);
    } else if (entry.isFile()) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

function readFileSafe(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

async function waitForHealth(url, retries = HEALTH_RETRIES, interval = HEALTH_INTERVAL_MS) {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return true;
    } catch {
      // 服务还在启动
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return false;
}

async function check({ appDir, service, backupDir }) {
  console.log(`应用目录：${appDir}`);
  console.log(`当前版本：${readVersion(appDir)}`);
  const envPath = path.join(appDir, ".env");
  const envText = readFileSafe(envPath);
  console.log(`.env：${fs.existsSync(envPath) ? "存在" : "缺失"}`);
  console.log(`健康检查：${healthUrlFor(envText)}`);
  const dataDir = parseEnvFile(envText).get("DATA_DIR") || path.join(appDir, "data");
  const dbPath = path.join(dataDir, "helpdesk.db");
  if (fs.existsSync(dbPath)) {
    const size = fs.statSync(dbPath).size;
    console.log(`数据库：${dbPath}（${(size / 1024 / 1024).toFixed(2)} MB）`);
  } else {
    console.log(`数据库：${dbPath}（未找到）`);
  }
  const status = run("systemctl", ["is-active", service]);
  console.log(`服务 ${service}：${(status.stdout || "").trim() || "unknown"}`);
  const backups = listBackups(backupDir);
  console.log(`备份：${backupDir}（${backups.length} 份${backups.length ? `，最近 ${backups.at(-1)}` : ""}）`);
}

function backup({ appDir, backupDir, service }, options) {
  const stamp = timestamp();
  const target = path.join(backupDir, stamp);
  console.log(`备份到 ${target}`);
  if (!options.dryRun) fs.mkdirSync(target, { recursive: true });
  mustRun("tar", ["-czf", path.join(target, "code.tar.gz"), "-C", path.dirname(appDir), path.basename(appDir)], options);
  const env = parseEnvFile(readFileSafe(path.join(appDir, ".env")));
  const dataDir = env.get("DATA_DIR") || path.join(appDir, "data");
  if (fs.existsSync(dataDir)) {
    mustRun("tar", ["-czf", path.join(target, "data.tar.gz"), "-C", path.dirname(dataDir), path.basename(dataDir)], options);
  }
  if (!options.dryRun) {
    fs.writeFileSync(
      path.join(target, "meta.json"),
      JSON.stringify({ stamp, fromVersion: readVersion(appDir), service }, null, 2),
      "utf8"
    );
  }
  return target;
}

function extractBundle(bundle, workDir, options) {
  if (!options.dryRun) fs.mkdirSync(workDir, { recursive: true });
  mustRun("tar", ["-xzf", bundle, "-C", workDir], options);
  if (!options.dryRun && !fs.existsSync(path.join(workDir, "package.json"))) {
    throw new Error("发布包里没有 package.json，确认它是 git archive 生成的包");
  }
}

async function rollback({ backupDirEntry, appDir, service, healthUrl, noHealth }, options) {
  const code = path.join(backupDirEntry, "code.tar.gz");
  if (!fs.existsSync(code)) throw new Error(`备份里没有 code.tar.gz：${backupDirEntry}`);
  console.log(`从 ${backupDirEntry} 回滚`);
  mustRun("systemctl", ["stop", service], options);
  mustRun("tar", ["-xzf", code, "-C", path.dirname(appDir)], options);
  const data = path.join(backupDirEntry, "data.tar.gz");
  const env = parseEnvFile(readFileSafe(path.join(appDir, ".env")));
  const dataDir = env.get("DATA_DIR") || path.join(appDir, "data");
  if (fs.existsSync(data) && fs.existsSync(dataDir)) {
    console.log("恢复数据目录");
    if (!options.dryRun) {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dataDir), { recursive: true });
    }
    mustRun("tar", ["-xzf", data, "-C", path.dirname(dataDir)], options);
  }
  mustRun("systemctl", ["start", service], options);
  if (!noHealth) {
    const ok = await waitForHealth(healthUrl);
    console.log(ok ? "回滚后健康检查通过" : "回滚后健康检查未通过，请查看 journalctl");
    return ok;
  }
  return true;
}

async function update(options) {
  const appDir = options.appDir || DEFAULT_APP_DIR;
  const service = options.service || DEFAULT_SERVICE;
  const backupDir = options.backupDir || path.join(path.dirname(appDir), "backups", "helpdesk");
  const envText = readFileSafe(path.join(appDir, ".env"));
  const healthUrl = healthUrlFor(envText, options.healthUrl);

  if (options.check) {
    await check({ appDir, service, backupDir });
    return;
  }
  if (options.rollback) {
    const ok = await rollback(
      { backupDirEntry: options.rollback, appDir, service, healthUrl, noHealth: options.noHealth },
      options
    );
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (!options.bundle) throw new Error("缺少 --bundle（或使用 --check / --rollback）");
  if (!fs.existsSync(options.bundle)) throw new Error(`发布包不存在：${options.bundle}`);

  console.log(`当前版本：${readVersion(appDir)}，目标：${appDir}`);
  const backupEntry = backup({ appDir, backupDir, service }, options);

  mustRun("systemctl", ["stop", service], options);
  const workDir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "helpdesk-update-"));
  try {
    extractBundle(options.bundle, workDir, options);
    console.log(`新版本：${readVersion(workDir)}`);
    copyTree(workDir, appDir, { exclude: [".env", "data", "backups", ".git", "node_modules"] });
  } finally {
    if (!options.dryRun) fs.rmSync(workDir, { recursive: true, force: true });
  }

  mustRun("systemctl", ["start", service], options);
  if (!options.noHealth) {
    const ok = await waitForHealth(healthUrl);
    if (!ok) {
      console.error("健康检查失败，自动回滚");
      await rollback({ backupDirEntry: backupEntry, appDir, service, healthUrl, noHealth: false }, options);
      process.exitCode = 1;
      return;
    }
  }
  pruneBackups(backupDir, options.keep, options);
  console.log(`升级完成：${readVersion(appDir)}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  await update(options);
}

export { parseArgs, parseEnvFile, healthUrlFor, timestamp, pruneBackups, readVersion, main };

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`升级失败：${error.message}`);
    process.exit(1);
  });
}
