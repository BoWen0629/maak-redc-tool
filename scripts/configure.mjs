import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const URL_KEYS = new Set(["BASE_URL", "CROSSDESK_SIGNALING_URL"]);
const INT_KEYS = new Set(["PORT", "HEARTBEAT_MS", "OFFLINE_MS", "CLAIM_TIMEOUT_MS", "ADMIN_MAX_ACTIVE"]);
const BOOL_KEYS = new Set(["TRUST_PROXY", "COOKIE_SECURE", "MOCK_REMOTE"]);
const JSON_KEYS = new Set(["CROSSDESK_ICE_SERVERS_JSON"]);
const SECRET_KEYS = new Set(["ADMIN_PASSWORD", "CREDENTIALS_KEY"]);
const REQUIRED_KEYS = ["NODE_ENV", "HOST", "PORT", "BASE_URL"];

function usage() {
  console.log(`用法:
  node scripts/configure.mjs --profile deploy/instance.json [--env .env] [--print-only] [--force]
  node scripts/configure.mjs --set BASE_URL=https://desk.example.com --set CROSSDESK_SIGNALING_URL=wss://signal.example.com:9099

选项:
  --profile <文件>   JSON 对象，键值会写入 .env（保留其余已有配置）
  --set K=V          单条覆盖，可重复
  --env <文件>       目标 env 文件，默认 ./.env
  --print-only       只打印结果，不写文件
  --force            覆盖写入（默认保留已有值，只更新 --profile/--set 指定的键）

留空或缺失 ADMIN_PASSWORD / CREDENTIALS_KEY 时会随机生成，并在输出里打印一次。`);
}

function parseArgs(argv) {
  const result = { sets: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
    if (arg === "--print-only") {
      result.printOnly = true;
      continue;
    }
    if (arg === "--force") {
      result.force = true;
      continue;
    }
    if (!arg.startsWith("--")) throw new Error(`无法识别的参数：${arg}`);
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
    index += 1;
    if (key === "set") {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(value);
      if (!match) throw new Error(`--set 需要 K=V 格式，收到：${value}`);
      result.sets.push([match[1], match[2]]);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function validate(key, value) {
  if (value === "") return;
  if (INT_KEYS.has(key) && !/^\d+$/.test(value)) {
    throw new Error(`${key} 必须是整数，收到：${value}`);
  }
  if (BOOL_KEYS.has(key) && !["0", "1", "true", "false"].includes(value)) {
    throw new Error(`${key} 只能是 0/1/true/false，收到：${value}`);
  }
  if (URL_KEYS.has(key)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${key} 不是合法 URL：${value}`);
    }
    if (key === "CROSSDESK_SIGNALING_URL" && !["ws:", "wss:"].includes(url.protocol)) {
      throw new Error(`${key} 必须是 ws:// 或 wss:// 地址，收到：${value}`);
    }
    if (key === "BASE_URL" && !["http:", "https:"].includes(url.protocol)) {
      throw new Error(`${key} 必须是 http:// 或 https:// 地址，收到：${value}`);
    }
  }
  if (JSON_KEYS.has(key)) {
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) throw new Error("必须是数组");
    } catch {
      throw new Error(`${key} 必须是 JSON 数组`);
    }
  }
}

function parseEnvFile(content) {
  return content.replace(/^\uFEFF/, "").split(/\r?\n/);
}

function envValueFor(lines, key) {
  const prefix = `${key}=`;
  for (const line of lines) {
    if (line.startsWith(prefix)) return line.slice(prefix.length);
  }
  return undefined;
}

function applyEntries(lines, entries) {
  const remaining = new Map(entries);
  const output = lines.map((line) => {
    for (const [key, value] of remaining) {
      if (line.startsWith(`${key}=`)) {
        remaining.delete(key);
        return `${key}=${value}`;
      }
    }
    return line;
  });
  while (output.length && output[output.length - 1].trim() === "") output.pop();
  for (const [key, value] of remaining) {
    output.push(`${key}=${value}`);
  }
  return output;
}

function generateSecret(size) {
  return randomBytes(size).toString("base64url");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const envPath = path.resolve(args.env || ".env");
  const existing = fs.existsSync(envPath) ? parseEnvFile(fs.readFileSync(envPath, "utf8")) : [];

  const entries = [];
  if (args.profile) {
    const profilePath = path.resolve(args.profile);
    if (!fs.existsSync(profilePath)) throw new Error(`找不到 profile 文件：${profilePath}`);
    let profile;
    try {
      profile = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    } catch (error) {
      throw new Error(`profile 不是合法 JSON：${error.message}`);
    }
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
      throw new Error("profile 必须是 JSON 对象（键为环境变量名）");
    }
    for (const [key, value] of Object.entries(profile)) {
      entries.push([key, String(value ?? "")]);
    }
  }
  entries.push(...args.sets);

  if (!entries.length) throw new Error("至少需要一个 --profile 或 --set");

  for (const [key, value] of entries) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`环境变量名不合法：${key}`);
    validate(key, value);
  }

  const merged = new Map(args.force ? [] : existing.map((line) => {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    return match ? [match[1], match[2]] : null;
  }).filter(Boolean));
  for (const [key, value] of entries) merged.set(key, value);

  const generated = new Map();
  for (const key of SECRET_KEYS) {
    if (!merged.get(key)) {
      const value = generateSecret(key === "CREDENTIALS_KEY" ? 32 : 18);
      merged.set(key, value);
      generated.set(key, value);
    }
  }

  const lines = parseEnvFile(existing.length ? fs.readFileSync(envPath, "utf8") : "");
  const output = applyEntries(args.force ? [] : lines, [...merged]);
  const content = `${output.join("\n").replace(/\n+$/, "")}\n`;

  const missing = REQUIRED_KEYS.filter((key) => !merged.get(key));
  if (missing.length) {
    console.warn(`⚠️  以下必填项尚未配置：${missing.join(", ")}`);
  }

  if (args.printOnly) {
    console.log(content.trim());
  } else {
    fs.mkdirSync(path.dirname(envPath), { recursive: true });
    fs.writeFileSync(envPath, content, { mode: 0o600 });
    console.log(`✅ 已写入 ${envPath}`);
  }

  for (const [key, value] of generated) {
    console.log(`🔑 已生成 ${key}：${value}（请自行保存，之后不会再显示）`);
  }
  console.log(`\n下一步：按 README 启动服务；修改部署环境后建议重启服务使配置生效。`);
}

try {
  main();
} catch (error) {
  console.error(`配置失败：${error.message}`);
  process.exit(1);
}
