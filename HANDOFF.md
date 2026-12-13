# CrossDesk 协助台 — 开发交接文档

更新时间：2026-12-09

这份文档用于在一台全新电脑上恢复开发，不包含任何生产密码、SSH 私钥、数据库或隧道凭据。

## 1. 项目是什么

一个自托管的远程协助排队系统：

- 求助者用浏览器或 Windows 求助端提交 CrossDesk 设备信息；
- 客服在 Web 工作台或 Windows 客服端看到实时队列；
- 客服认领后，嵌入的 CrossDesk Web 客户端自动填入设备 ID/密码并建立远程会话；
- 本系统负责排队、客服认证、请求状态、审计和凭据加密，不自己实现 WebRTC。

```text
求助端（Web / Electron）
        │  HTTPS
        ▼
Node.js 协助台 ── SQLite（排队、客服账号、加密凭据）
        │
        └── iframe：官方 CrossDesk Web Client
                   │ WSS 信令 + WebRTC
                   ▼
           CrossDesk Server + coturn
                   ▲
                   │
           求助者的 CrossDesk 客户端
```

## 2. 当前完成度

已完成并验证：

- 匿名求助：无需客户账号，浏览器 Cookie 绑定请求，可刷新恢复；
- 实时队列：SSE 推送、等待时间、排队人数、离线/过期状态；
- 客服端：登录、队列、认领、自动连接 iframe、完成/释放、历史、账号管理、系统设置（后台热更新信令地址/ICE，无需改 .env 或重启）；
- 客服单账号单会话：新登录踢掉旧会话；
- 凭据 AES-256-GCM 加密，会话结束后清除；
- Node 内置测试 8/8 通过；
- 交付级解耦：`scripts/install.mjs` 一条命令生成 `.env` + systemd 单元 + nginx 站点；`scripts/configure.mjs` 按 profile 批量生成 `.env`；客户端首启填写服务器地址（或 `DESKTOP_SERVER_URL` 预置）；详见 [docs/DELIVERY.md](docs/DELIVERY.md)；
- 自建 CrossDesk 信令 + WebRTC 真实视频链路已跑通（客服端 <video> readyState=4）；
- Windows 求助端/客服端 Electron 包已能启动并复用 Web 页面。

尚未完成/需要继续：

- 稳定域名 + ICP + HTTPS 生产入口；
- Windows 代码签名、自动更新、安装器；
- Windows 端自动读取 CrossDesk 密码的最终验收（当前依赖管理员权限 + 读取窗口，较脆弱）；
- 键鼠、剪贴板、文件传输的完整回归；
- 多客服路由、技能组、SLA、监控告警；
- 数据库迁移/备份自动化；
- 自建 CrossDesk 的证书轮换。

## 3. 快速启动（本地 Mock）

环境：

- Node.js **24+**（必须，使用内置 `node:sqlite`）
- 现代 Edge/Chrome
- 本地开发不需要安装 npm 依赖；`npm install` 不是启动前提

```powershell
Copy-Item .env.example .env
# 编辑 .env：
#   MOCK_REMOTE=1
#   ADMIN_PASSWORD=<至少10位密码>
node src/server.js
```

打开：

- 首页：<http://127.0.0.1:8787/>
- 求助端：<http://127.0.0.1:8787/help/>
- 客服端：<http://127.0.0.1:8787/agent/>

Mock 模式下客服认领会显示示例远程桌面，不会连接真实设备。

## 4. 目录

```text
src/                     Node 后端（无运行时第三方依赖）
  config.js              .env 解析和配置
  db.js                  SQLite 表、迁移、种子管理员
  auth.js                客服 scrypt 密码、会话、CSRF、单会话
  queue.js               请求状态机、浏览器会话、加密凭据、认领
  server.js              HTTP 路由、静态资源、SSE
  sse.js                 客服实时事件
  static.js              安全静态文件解析
public/
  help/                  求助端
  agent/                 客服工作台
  remote/                官方 CrossDesk Web Client + embed-bridge
  assets/                自研页面 JS/CSS
  mock-remote.html       本地模拟远程页
desktop/                 Electron 双端与打包脚本
test/api.test.mjs        API 集成测试
test/install.test.mjs    安装向导测试
scripts/                 建客服、配置生成、安装向导、浏览器/CDP 联调脚本
deploy/templates/        systemd / nginx 模板（由 install.mjs 渲染）
deploy/tunnel/           仅演示用的 localhost.run 隧道方案
docs/DELIVERY.md         交付部署手册
compose.yaml             协助台 + Caddy
HANDOFF.md               本文件
```

## 5. 环境变量

完整示例见 `.env.example`。生产必须显式设置：

```dotenv
NODE_ENV=production
BASE_URL=https://help.example.com
HOST=0.0.0.0
PORT=8787
TRUST_PROXY=1
MOCK_REMOTE=0
CREDENTIALS_KEY=<32字节随机值base64>
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<至少10位强密码>
CROSSDESK_SIGNALING_URL=wss://<信令域名>:9099
```

`CREDENTIALS_KEY` 丢失后，数据库里未完成的请求密码将无法解密。生产环境必须固定保存。

新服务器初始化推荐用安装向导，一次生成 `.env`、systemd 单元和 nginx 站点（未填的密码/密钥会随机生成并打印一次）：

```bash
node scripts/install.mjs --mode systemd \
  --domain desk.example.com \
  --signaling wss://signal.example.com:9099 \
  --app-dir /opt/helpdesk
```

只需要 `.env` 时，仍可用配置生成器：

```powershell
Copy-Item deploy/instance.example.json deploy/instance.json
node scripts/configure.mjs --profile deploy/instance.json
```

## 6. 真实 CrossDesk 联调

### 6.1 服务端

CrossDesk 服务端在独立仓库：

- <https://github.com/kunkundi/crossdesk-server>

需要：

- 9099/TCP：WSS 信令；
- 3478/TCP+UDP：STUN/TURN；
- 50000-60000/UDP：TURN 中继；
- 服务端证书必须被浏览器/客户端信任。

### 6.2 自托管客户端配置

求助者 CrossDesk 桌面客户端的 `config.ini` 必须使用：

```ini
enable_self_hosted = true
signal_server_host = <信令域名或IP>
signal_server_port = 9099
cert_file_path = <根证书路径>
```

注意：不是 `server_host` / `server_port`，写错会导致客户端持续离线。

改完必须**完全退出并重启 CrossDesk**，只关闭窗口不够。

### 6.3 协助台配置

```dotenv
CROSSDESK_SIGNALING_URL=wss://<信令域名>:9099
CROSSDESK_ICE_SERVERS_JSON=
```

如果服务端下发 TURN 凭据，通常不需要手工填 ICE。

这两项也可以不改 `.env`：管理员登录客服端后，在「系统设置」页填写并保存即可，立即对本实例的新会话生效，覆盖值存储在 SQLite 的 `settings` 表，可一键恢复为环境变量默认值。一个实例连一套 CrossDesk；换服务器就部署新实例（独立数据库 + 独立 `BASE_URL`），在各自后台填各自的信令地址。

### 6.4 验收

1. 求助端提交真实设备 ID/密码；
2. 客服端认领；
3. iframe 出现真实桌面（不是 mock 页）；
4. `/stats` 中 `online_web_client_count` 等计数正常；
5. 关闭请求后确认数据库密文字段已清空。

## 7. Windows 双端

前提：Node 24、pnpm 11。

```powershell
cd desktop
pnpm install
pnpm start:customer
pnpm start:agent
```

打包：

```powershell
cd desktop
pnpm build
```

产物：

```text
desktop/dist-final/CrossDesk-Customer-win32-x64/
desktop/dist-final/CrossDesk-Agent-win32-x64/
```

服务端地址的优先级：`HELPDESK_SERVER_URL` 环境变量 > 用户目录 `config.json`（首次启动的设置窗口、
托盘「设置服务器地址…」写入）> exe 同级的 `config.json`（构建时由 `DESKTOP_SERVER_URL` 预置）。
不预置时首次启动会弹设置窗口，用户填自己的服务器地址即可，换服务器同样从托盘修改，无需重新打包。

已知注意事项：

- 求助端声明了 `requireAdministrator`，用于读取 CrossDesk 窗口信息；
- 自动读取通过 `identity-helper.ps1` 完成，依赖 CrossDesk 窗口布局，CrossDesk 升级后要回归；
- 读取失败时可手动填写 ID/密码；
- 从终端直接启动 Electron 时要确保没有继承 `ELECTRON_RUN_AS_NODE=1`，否则会出现 exit 9；
- 未做代码签名，Windows SmartScreen 会提示未知发布者。

## 8. 部署（Linux）

两种方式，推荐先看 [docs/DELIVERY.md](docs/DELIVERY.md) 的验收清单。

**脚本向导（systemd + nginx）**：

```bash
node scripts/install.mjs --mode systemd --domain desk.example.com \
  --signaling wss://signal.example.com:9099 --app-dir /opt/helpdesk
sudo install -m 600 .env /opt/helpdesk/.env
sudo install -m 644 deploy/generated/helpdesk.service /etc/systemd/system/
sudo systemctl enable --now helpdesk
sudo install -m 644 deploy/generated/helpdesk.conf /etc/nginx/sites-available/helpdesk.conf
sudo ln -sf /etc/nginx/sites-available/helpdesk.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

**Docker Compose + Caddy**：

```bash
git clone <repo>
cd crossdesk-helpdesk
node scripts/install.mjs --mode docker --domain desk.example.com \
  --signaling wss://signal.example.com:9099
docker compose up -d --build
docker compose ps
docker compose logs -f helpdesk
```

Caddy 使用 `DOMAIN` 自动申请证书。

CrossDesk 信令/TURN 是独立部署，不包含在本仓库的 `compose.yaml` 中。

## 9. 测试

```powershell
node --test
```

浏览器冒烟需要 CDP 和 Mock 服务，示例：

```powershell
$env:PORT='8790'
$env:MOCK_REMOTE='1'
$env:ADMIN_PASSWORD='Admin-Test-2026!'
node src/server.js
msedge.exe --headless=new --remote-debugging-port=9223 --user-data-dir="$env:TEMP\helpdesk-edge"
node scripts/browser-smoke.mjs
```

测试使用临时数据目录，不会碰生产数据库。

## 10. 安全边界

- 不要把 `.env`、`deploy/crossdesk.env`、`data/`、`*.db`、SSH 私钥、生产管理员密码提交到 Git；
- 求助请求只允许当前浏览器 Cookie 读取；
- 客服写操作需要 CSRF；
- 凭据只在当前请求生命周期内加密保存，结束后清除；
- 生产必须 HTTPS；`BASE_URL` 必须与真实入口一致，否则 Secure Cookie 不生效；
- 自建信令使用自签证书时必须让终端信任根证书，正式环境请换受信域名证书。

## 11. 继续开发建议顺序

1. 用真实第二台 Windows 设备完成一次“客服端自动读取身份 + 自建信令远程”全链路；
2. 稳定生产域名、HTTPS、服务进程守护；
3. 补键鼠/剪贴板/文件传输回归；
4. 做 Windows 代码签名与自动更新；
5. 增加监控、备份、审计导出和多客服路由。

## 12. 新电脑恢复检查清单

- [ ] 安装 Node 24，确认 `node -v`
- [ ] 安装 pnpm（仅 Windows 双端开发需要）
- [ ] `Copy-Item .env.example .env`
- [ ] 生成新的 `CREDENTIALS_KEY` 和 `ADMIN_PASSWORD`
- [ ] `node --test`
- [ ] `node src/server.js`，打开 `/help/` 和 `/agent/`
- [ ] 需要桌面端时 `cd desktop && pnpm install && pnpm start:customer`
- [ ] 需要真实远程时配置 CrossDesk 信令/TURN 与客户端根证书
- [ ] 不使用生产密码做本地开发
