import readline from "node:readline/promises";
import process from "node:process";
import { migrate } from "../src/db.js";
import { createAgent } from "../src/auth.js";
import { config } from "../src/config.js";

function usage() {
  console.log(`用法:
  node scripts/create-agent.js --username <用户名> --display-name <显示名> --password <密码> [--role agent|admin]

密码至少 10 位。此命令需要直接访问服务器数据目录，适合初始化和运维，不经过 Web 登录。`);
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
    result[key] = value;
    index += 1;
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  try {
    const username = args.username || (await rl.question("用户名: ")).trim();
    const displayName = args["display-name"] || (await rl.question("显示名称: ")).trim();
    const password = args.password || (await rl.question("密码（至少 10 位）: ")).trim();
    const role = args.role || "agent";

    if (!username || !displayName || !password) throw new Error("用户名、显示名称和密码都不能为空");
    if (!["agent", "admin"].includes(role)) throw new Error("角色只能是 agent 或 admin");

    await migrate();
    const agent = await createAgent({ username, displayName, password, role });
    console.log(`已创建${role === "admin" ? "管理员" : "客服"}账号：${agent.username}（${agent.display_name}）`);
    console.log(`数据库：${config.dbPath}`);
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error(`创建失败：${error.message}`);
  usage();
  process.exit(1);
});
