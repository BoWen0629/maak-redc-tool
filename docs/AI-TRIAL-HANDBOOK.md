# 交付测试手册（给 AI 代理的单文件版本）

> 你是一个可以 SSH 登录 Linux 服务器的 AI 代理。你的任务：按本文件在一台服务器上部署**一套独立的试用实例**，完成自检，然后输出给客户的**测试账号和密码**。
> 本文件是自包含的：不需要再读其他文档。所有命令都可以直接执行，所有输出都以 JSON 为准。

---

## 0. 任务目标（一句话）

在一台 Ubuntu 服务器上创建独立的 CrossDesk 协助台试用实例，验证服务可用，然后按第 6 节的模板把**访问地址 + 管理员账号 + 管理员密码**交给客户。

---

## 1. 开始前必须确认

| 检查项 | 要求 | 命令 |
| --- | --- | --- |
| 系统 | Ubuntu 22.04 / 24.04，有 root（sudo 免密） | `lsb_release -ds` |
| Node | ≥ 24 | `node -v`（或 `/opt/node/bin/node -v`） |
| nginx | 已安装并运行 | `systemctl is-active nginx` |
| 80 端口 | 对外可达 | `curl -fsS http://127.0.0.1/ -o /dev/null -w '%{http_code}'` |
| 代码 | 仓库或发布包已上传 | `ls src/server.js package.json` |

缺 Node 24 时：

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs
```

缺 nginx 时：`apt-get install -y nginx`。

代码获取（二选一）：

```bash
# A. 正式交付包（推荐给客户服务器）
unzip /root/maak-redc-tool-1.0.0-src.zip -d /opt/maak-redc-tool && cd /opt/maak-redc-tool
# B. 直接 clone（需要仓库权限）
git clone <仓库地址> /opt/maak-redc-tool && cd /opt/maak-redc-tool
```

> ⚠️ 部署前先确认没有同名实例：`systemctl list-unit-files 'helpdesk-*'`。不要覆盖别人的实例。

---

## 2. 部署（一条命令）

```bash
sudo node scripts/trial-instance.mjs --name acme --host <服务器公网IP> --json
```

参数规则：

- `--name`：小写字母开头，只能 `a-z 0-9 -`，2–24 位（例如 `acme`、`trial-01`）。
- `--host`：**公网 IP**。云服务器上脚本自动探测公网 IP 常常失败（探测到的是内网 IP），所以必须显式传 `--host`。
- 不要传 `--domain`：没有备案域名时会被 WAF 拦截（第 9 节）。
- 不要加 `--force`：除非你确认这个实例是你自己刚建坏的。
- 每条命令都加 `--json`，输出就是机器可读结果。

成功时 stdout 是类似这样的 JSON（**只解析 stdout 的 JSON，不要解析日志**）：

```json
{
  "ok": true,
  "action": "create",
  "name": "acme",
  "url": "http://203.0.113.10/t/acme",
  "healthz": "http://203.0.113.10/t/acme/healthz",
  "admin": { "username": "admin", "password": "Ab3xY9kLmN2pQ7rT" },
  "port": 8790,
  "pathPrefix": "/t/acme",
  "service": "helpdesk-acme",
  "appDir": "/opt/helpdesk-acme",
  "envFile": "/opt/helpdesk-acme/.env",
  "commands": {
    "logs": "journalctl -u helpdesk-acme -f",
    "restart": "systemctl restart helpdesk-acme",
    "destroy": "node scripts/trial-instance.mjs --name acme --destroy --json"
  }
}
```

失败时：

```json
{ "ok": false, "error": "……具体原因……" }
```

必须把 `error` 原文回给用户，不要自己改写原因。

---

## 3. 部署后自检（必须全部通过）

把下面变量换成上一步 JSON 里的值，整段复制执行：

```bash
BASE="http://203.0.113.10/t/acme"          # 取 JSON 的 url
ADMIN_USER="admin"                          # 取 JSON 的 admin.username
ADMIN_PASS="Ab3xY9kLmN2pQ7rT"               # 取 JSON 的 admin.password
ORIGIN=$(printf '%s' "$BASE" | sed -E 's#(https?://[^/]+).*#\1#')

# 1) 健康检查：必须是 {"ok":true,...}
curl -fsS "$BASE/healthz"

# 2) 首页可打开：必须输出 200
curl -fsS -o /dev/null -w '%{http_code}\n' "$BASE/"

# 3) 客服端可打开：必须输出 200
curl -fsS -o /dev/null -w '%{http_code}\n' "$BASE/agent/"

# 4) 管理员登录：拿到 csrf
LOGIN=$(curl -fsS -c /tmp/cj -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}" "$BASE/api/auth/login")
CSRF=$(printf '%s' "$LOGIN" | sed -E 's/.*"csrf":"([^"]+)".*/\1/')
printf '%s' "$LOGIN" | grep -q '"agent"' && echo "login ok"

# 5) 提交一条自检求助（模拟客户）
REQ=$(curl -fsS -c /tmp/cc -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d '{"displayName":"AI 自检","deviceId":"123456789","password":"abc123","note":"部署自检"}' \
  "$BASE/api/requests")
REQUEST_ID=$(printf '%s' "$REQ" | sed -E 's/.*"id":"([0-9a-f-]{36})".*/\1/')
printf '%s' "$REQ" | grep -q '"status":"waiting"' && echo "request ok"

# 6) 客服队列能看到这条请求（页面只展示设备 ID 后四位）
curl -fsS -b /tmp/cj "$BASE/api/agent/queue" | grep -q '"deviceIdLast4":"6789"' && echo "queue ok"

# 7) 认领成功（验证链路）
curl -fsS -b /tmp/cj -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -X POST \
  "$BASE/api/agent/requests/$REQUEST_ID/claim" | grep -q '"request"' && echo "claim ok"

# 8) 清理自检请求：释放 -> 取消
curl -fsS -b /tmp/cj -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" \
  -H 'Content-Type: application/json' -X POST "$BASE/api/agent/requests/$REQUEST_ID/release" >/dev/null
curl -fsS -b /tmp/cc -H "Origin: $ORIGIN" \
  -H 'Content-Type: application/json' -X POST "$BASE/api/requests/$REQUEST_ID/cancel" >/dev/null
echo "cleanup ok"
```

判定标准：

- 第 1 步返回 `{"ok":true,...}`；
- 第 2、3 步都是 `200`；
- 第 4–8 步都打印 `xxx ok`。

任何一步失败：先看 `journalctl -u helpdesk-<name> -n 50 --no-pager`，再按第 10 节排查；**失败时不要输出账号密码**。

---

## 4. 交付给客户的地址

| 用途 | 地址 |
| --- | --- |
| 客户求助页 | `${url}/help/` |
| 客服工作台（你自己用） | `${url}/agent/` |
| 健康检查 | `${url}/healthz` |

客户侧使用方法（写进交付消息里）：

1. 打开求助页，点「读取本机 CrossDesk 信息」，或手动填写 CrossDesk 的 **9 位设备 ID** 和 **6 位连接密码**；
2. 点「我需要远程帮助」，保持页面打开；
3. 你在客服端认领并建立远程协助。

> CrossDesk 客户端本身不用改任何服务器配置——这套系统只负责排队与计时，远程画面由 CrossDesk 用官方服务器直连。

---

## 5. 必须遵守的规则（AI 行为约定）

1. **只执行本文件里的命令**，不要手动改 nginx 配置、systemd 单元或数据库。
2. **每次调用脚本都加 `--json`**，按返回的 `ok` 判断成败。
3. **不要对别人的实例使用 `--force` 或 `--destroy`**。`--destroy` 只用于清理你自己刚建的实例。
4. **不要覆盖生产实例**（例如 `helpdesk`、`helpdesk-demo` 之外的已有服务），先 `systemctl list-unit-files 'helpdesk-*'` 确认。
5. **不要泄露生产环境的账号密码**；试用密码只输出给当前用户一次。
6. `--force` 重建和 `--destroy` 都会删除该实例数据，执行前确认实例名。
7. 自检产生的测试请求必须清理（第 3 节第 8 步），不要留在客户队列里。
8. 实例创建后**必须**验证 `healthz` 返回 `{"ok":true}`，否则视为部署失败，不得输出账号密码。
9. 客户正式使用时用客户自己的服务器；本服务器上的实例只用于试用，到期清理。
10. 遇到脚本报错，把 JSON 的 `error` 原文回给用户，不要猜测性修复。

---

## 6. 输出模板（直接照抄给客户）

```markdown
## 试用环境已就绪 ✅

- 访问地址：http://203.0.113.10/t/acme/
- 求助端（发给客户）：http://203.0.113.10/t/acme/help/
- 客服端（客服登录）：http://203.0.113.10/t/acme/agent/
- 管理员账号：admin
- 管理员密码：Ab3xY9kLmN2pQ7rT
- 健康检查：http://203.0.113.10/t/acme/healthz（返回 {"ok":true}）
- 服务器上的实例：helpdesk-acme（端口 8790，目录 /opt/helpdesk-acme）

客户使用步骤：打开求助页 → 读取/填写 CrossDesk 设备 ID 与连接密码 → 提交求助 → 客服端认领。

试用结束清理：sudo node scripts/trial-instance.mjs --name acme --destroy --json
```

同时给出一段机器可读摘要，方便后续自动处理：

```json
{ "ok": true, "name": "acme", "url": "http://203.0.113.10/t/acme", "agentUrl": "http://203.0.113.10/t/acme/agent/", "helpUrl": "http://203.0.113.10/t/acme/help/", "admin": { "username": "admin", "password": "Ab3xY9kLmN2pQ7rT" }, "service": "helpdesk-acme", "port": 8790, "destroy": "sudo node scripts/trial-instance.mjs --name acme --destroy --json" }
```

---

## 7. 日常运维命令

```bash
journalctl -u helpdesk-acme -n 100 --no-pager     # 看日志
sudo systemctl restart helpdesk-acme              # 重启
curl -fsS http://127.0.0.1:8790/healthz           # 本机健康检查
sudo node scripts/trial-instance.mjs --name acme --destroy --json   # 删除实例
```

实例数据在 `/opt/helpdesk-acme/data/helpdesk.db`；`.env` 在 `/opt/helpdesk-acme/.env`（含管理员密码与加密密钥，权限 600）。

---

## 8. 多实例说明

- 每个实例独立端口（自动从 8790 起）、独立数据库、独立 `CREDENTIALS_KEY`、独立管理员密码、独立 systemd 服务；
- 对外都挂在 80 端口的子路径下：`/t/<name>/`，互不影响；
- 同一台服务器可以同时跑很多个客户试用实例；
- 不要在实例之间复制 `.env`（密钥必须各用各的）。

---

## 9. 网络限制（为什么用子路径而不是域名/端口）

在未备案的云服务器上实测：

- 非 80 端口（如 8790、8788）从外网返回 `502 错误的网关` —— 只有 80 端口可达；
- 未备案域名（`*.sslip.io` 等）访问 80 端口返回 `566 Waf Forbid` —— 被 WAF 拦截；
- `http://<IP>/...` 正常。

所以试用实例一律使用 **`http://<公网IP>/t/<name>/`**。等客户域名备案通过后再用域名 + HTTPS：

```bash
sudo node scripts/trial-instance.mjs --name acme --domain trial.客户域名.com --tls --json
```

---

## 10. 故障排查

| 现象 | 原因 / 处理 |
| --- | --- |
| `{ "ok": false, "error": "需要 root 权限" }` | 前面加 `sudo` |
| `缺少依赖：nginx` | `apt-get install -y nginx` |
| `实例 acme 已存在` | 换名字，或确认是自己的实例后加 `--force` |
| `端口 8790 已被占用` | 不传 `--port`，让脚本自动挑 |
| `服务启动失败，健康检查未通过` | 看输出里的最近日志；常见是 Node 版本 < 24 或目录权限 |
| 外网访问 404 | 确认地址带 `/t/<name>/` 前缀，而不是访问 `:端口` |
| 页面能开但接口 404 | `.env` 的 `BASE_URL` 与 nginx 前缀不一致，删除实例重建 |
| 返回 566 Waf Forbid | 用了未备案域名，改回 IP + 子路径 |
| 返回 502 | 访问了非 80 端口，改用 `http://<公网IP>/t/<name>/` |

---

## 11. 给用户的首条指令（可直接粘贴）

```text
请先完整阅读 docs/AI-TRIAL-HANDBOOK.md，然后严格按它执行：
1. SSH 登录服务器 <IP>（用户 <ubuntu>），确认前置条件；
2. 用 sudo node scripts/trial-instance.mjs --name <实例名> --host <公网IP> --json 部署；
3. 按第 3 节完成全部自检（healthz、登录、提交、队列、认领、清理）；
4. 按第 6 节模板输出访问地址、管理员账号和密码；
5. 不要动生产实例，不要用 --force/--destroy 清理别人的实例。
```

---

## 12. 附：JSON 字段速查

| 字段 | 含义 |
| --- | --- |
| `ok` | 是否成功，唯一判定依据 |
| `name` | 实例名 |
| `url` | 对外访问地址（含子路径） |
| `healthz` | 健康检查地址 |
| `admin.username` / `admin.password` | 试用管理员账号密码 |
| `port` | 实例内部监听端口 |
| `pathPrefix` | 子路径前缀 |
| `service` | systemd 服务名 |
| `appDir` / `envFile` / `dataDir` | 部署目录、配置文件、数据目录 |
| `commands` | 日志/重启/销毁命令 |
| `error` | 失败原因（仅 `ok:false`） |
