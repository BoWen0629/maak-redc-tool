# CrossDesk 协助台

一个自托管的远程协助排队系统：求助者在网页上点击「我需要远程帮助」进入排队，客服在独立工作台看到实时队列，选择请求后由官方 CrossDesk Web 客户端自动填入设备信息并尝试建立远程会话。

> 本项目负责排队、客服账号、权限、审计和连接编排；真正的远程画面、键鼠控制和文件传输由 [CrossDesk](https://github.com/kunkundi/crossdesk) 提供。

完整的开发环境、构建步骤、已知限制和恢复清单见 [HANDOFF.md](HANDOFF.md)；
把系统交付给别的客户、部署到对方服务器，见 [docs/DELIVERY.md](docs/DELIVERY.md)；
一套代码交付给多家公司（每家公司自己的服务器和安装包），见 [docs/MULTI-TENANT.md](docs/MULTI-TENANT.md)。

## 开源与二次开发

本项目以 **MIT** 协议开源，欢迎 Fork、改造和二次开发：<https://github.com/BoWen0629/maak-redc-tool>

```bash
git clone https://github.com/BoWen0629/maak-redc-tool.git
cd maak-redc-tool
cp .env.example .env
npm start        # 需要 Node.js 24+；求助端 http://127.0.0.1:8787/help/
```

- **技术栈**：Node.js 24（内置 `node:sqlite`，无运行时第三方依赖）+ 原生 ES Modules；前端无框架；桌面端 Electron + NSIS。
- **代码入口**：`src/server.js`（路由与 API）、`src/queue.js`（排队状态机）、`src/db.js`（SQLite 迁移）、`public/`（求助端 / 客服端）、`desktop/`（Windows 客户端与打包）、`scripts/`（安装、试用实例、升级）。
- **二次开发建议**：产品名、Logo、公司信息通过管理员品牌模式（`desktop/brand.mjs` + `brands/*.json`）修改，不要直接改 `public/remote/`（官方客户端）。
- **文档索引**：[docs/DELIVERY.md](docs/DELIVERY.md) 交付部署 · [docs/AI-TRIAL-HANDBOOK.md](docs/AI-TRIAL-HANDBOOK.md) AI 部署手册 · [docs/MULTI-TENANT.md](docs/MULTI-TENANT.md) 多公司品牌包 · [docs/remote-connection.md](docs/remote-connection.md) 远程连接架构 · [HANDOFF.md](HANDOFF.md) 开发交接。
- **第三方组件**：CrossDesk（GPL-3.0）、CrossDesk Web Client（LGPL-3.0），许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，重新分发时请保留。

## 功能

- 求助端 Web/PWA：免安装、**无需注册账号**，填写 CrossDesk 设备 ID、连接密码和问题描述后直接进入队列。
- 浏览器会话：求助请求与当前浏览器的 HttpOnly Cookie 绑定；刷新页面仍可查看排队进度，换浏览器则不能接管原请求。
- 实时排队：显示等待时长、前面人数、当前状态，并明确提示「排队中请勿关闭窗口」。
- 心跳与断线恢复：求助页面定时发送心跳；关闭页面超过离线阈值后，请求会标记为离线或过期。
- 客服实时队列：SSE 推送，按先来后到显示等待用户、等待时间、设备尾号和问题描述。
- 一键接入：客服认领请求后，自动在嵌入的 CrossDesk Web 客户端中填入设备 ID / 密码并尝试连接。
- 手动兜底：自动连接失败时，客服仍可复制设备信息，在 CrossDesk 客户端中手动连接。
- 客服单账号单设备：仅客服账号保留一个有效登录会话，新登录会让旧设备下线并提示原因。
- 单设备单请求：同一台 CrossDesk 设备再次发起求助时，旧的等待/处理中请求会被新请求取代，避免重复连接。
- 连接凭据保护：设备 ID 和连接密码使用 AES-256-GCM 加密存储；会话结束后清除密文。
- 客服/管理员账号：管理员可创建客服、重置密码、禁用账号、查看历史记录。
- Windows 客户端：一个 Electron 程序可在求助端 / 客服端之间切换，复用已验证的 Web 页面，支持托盘、后台心跳、原生通知和独立配置。
- 本地模拟模式：没有 CrossDesk 服务端时，也能完整体验排队、认领、自动连接和结束流程。

## 架构

```text
求助者浏览器 ── HTTPS ──┐
                        ├──> CrossDesk 协助台（Node.js + SQLite）
客服浏览器 ── HTTPS ────┘         │
        │                          ├── 排队、客服账号、审计、SSE
        │                          └── 加密保存本次连接凭据
        │
        └── iframe：CrossDesk Web 客户端
                    │
                    └── WSS 信令 + WebRTC 媒体
                              │
                    ┌─────────┴─────────┐
                    │ CrossDesk Server  │  （独立部署）
                    │ + Coturn / TURN   │
                    └─────────┬─────────┘
                              │
                    求助者的 CrossDesk 桌面客户端
```

请求状态：

```text
waiting ──> assigned ──> connected ──> completed
   │            │
   ├──> offline ┘
   ├──> cancelled
   └──> expired
```

## 快速开始（本地模拟）

### 环境要求

- Node.js **24 或更高版本**（使用内置的 `node:sqlite`，无 npm 运行时依赖）
- 现代浏览器（推荐最新版 Edge / Chrome；文件传输、剪贴板等能力依赖浏览器支持）

### 启动

```powershell
Copy-Item .env.example .env
# 编辑 .env，至少设置 ADMIN_PASSWORD；本地演示把 MOCK_REMOTE 改为 1
node src/server.js
```

打开：

- 求助端：<http://127.0.0.1:8787/help/>
- 客服端：<http://127.0.0.1:8787/agent/>
- 首页：<http://127.0.0.1:8787/>

本地模拟模式的默认管理员由 `.env` 中的 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 决定。如果没有设置 `ADMIN_PASSWORD`，首次启动会在 `data/initial-admin-password.txt` 生成一次性密码。

打开求助端后无需登录，直接填写称呼、设备的 9 位 ID 和 6 位连接密码。模拟模式不会连接任何真实设备，远程区域会显示「示例数据 · 当前为本地模拟远程桌面，未连接任何真实设备。」

## Windows 客户端

`desktop/` 是一个 Electron 程序、两种身份，复用同一套 Web 页面：

- 首次启动选择「求助端」或「客服端」，之后可在菜单/托盘「身份与服务器设置…」随时切换（切换会重启程序）。
- 求助端：客户填写设备信息、排队、接收客服接入通知。
- 客服端：客服登录、实时队列、嵌入官方 CrossDesk Web 客户端并建立远程会话。

开发和打包说明见 [desktop/README.md](desktop/README.md)。打包产物只有一个：

```text
desktop/dist-final/CrossDesk-win32-x64/CrossDesk.exe
```

关闭窗口默认隐藏到托盘，后台心跳和 SSE 不会中断；真正退出使用托盘菜单或 `Ctrl+Q`。服务器地址可在设置窗口、菜单或 exe 同级的 `config.json` 中修改。

给公司批量交付时用品牌包（地址与身份锁死在安装包里、客户零配置、内置官方 CrossDesk 安装程序），命令和验收步骤见 [docs/MULTI-TENANT.md](docs/MULTI-TENANT.md)。

还可以再包成单文件安装程序（`pnpm build:installer`，NSIS），双击下一步即可安装，产物在 `desktop/dist-final/installers/`。

## 接入真实 CrossDesk

### 1. 准备 CrossDesk 服务端

CrossDesk 的信令服务端在独立仓库中维护：

- <https://github.com/kunkundi/crossdesk-server>

官方推荐 Linux + Docker Compose 部署 `crossdesk-server` 和 `coturn`。需要放通：

| 端口 | 协议 | 用途 |
| --- | --- | --- |
| 9099 | TCP | WSS 信令、HTTPS 状态页 |
| 3478 | TCP / UDP | STUN / TURN |
| 50000-60000 | UDP | TURN 中继（按实际配置调整） |

生产环境请为信令服务配置可被浏览器信任的 TLS 证书（域名证书，或把自建 CA 导入客户端和浏览器信任库）。浏览器访问的是 `wss://` 地址，不是普通 HTTP。

部署完成后，先确认：

```text
https://<信令域名>:9099/stats
```

可以正常访问，并且证书没有浏览器警告。

### 2. 配置本系统

在 `.env` 中修改：

```dotenv
CROSSDESK_SIGNALING_URL=wss://<信令域名>:9099

# 如果需要指定 TURN/STUN，可填入浏览器端使用的 ICE 配置
CROSSDESK_ICE_SERVERS_JSON=[{"urls":["turn:<TURN域名>:3478?transport=udp"],"username":"<用户名>","credential":"<密码>"}]
```

`CROSSDESK_SIGNALING_URL` 是**浏览器**访问的地址，必须公网可达；不能写容器内的 `localhost`。如果 CrossDesk 服务端会自动下发 TURN 凭据，通常不需要手动设置 `CROSSDESK_ICE_SERVERS_JSON`。

修改 `.env` 后需要重启服务。如果不想改 `.env`、不想重启，也可以登录客服端后在「高级连接设置」页直接修改信令地址和 ICE 配置（见下一节）。默认值就是 CrossDesk 官方服务器，通常不需要动。

### 3. 配置求助者的 CrossDesk 客户端

求助者的 Windows / macOS / Linux CrossDesk 客户端需要：

1. 打开「允许被远程控制」。
2. 记下 9 位设备 ID 和 6 位连接密码。
3. 如果使用自建 CrossDesk 服务端，在「设置 → 通用 → 自托管配置」中填写相同的信令地址并启用；双方必须使用同一服务。
4. 确认客户端信任自建服务端证书。

求助者不需要安装本系统，只需要浏览器打开求助页面。

### 4. 验证真实会话

1. 求助端提交设备 ID、连接密码。
2. 客服端认领请求。
3. 观察远程区域是否从「正在连接」变成「已连接」。
4. 如果失败，展开「自动连接未成功？查看手动连接信息」，用官方 CrossDesk 客户端手动连接，排除信令或证书问题。

> 自动连接依赖于官方 Web 客户端的表单和连接流程。CrossDesk 升级后如果改动了 DOM 结构，需要同步调整 `public/remote/embed-bridge.js`。

### 5. 可选：私有化 CrossDesk 服务端

默认情况下不需要这一节：客户端直接使用 CrossDesk 官方服务器，本系统只负责排队与计时。只有客户要求「画面和信令都不出客户网络」时，才按下面的替用方案部署（架构取舍见 [docs/remote-connection.md](docs/remote-connection.md)）。

本仓库已在 Ubuntu 24.04 + Docker Compose 上完成真实联调：

- 部署 `crossdesk-server` 和 `coturn`，信令端口 9099，TURN 3478 TCP/UDP，中继 50000-60000 UDP；
- 自建 IP 证书导入 Linux 侧容器信任链、浏览器 Root 信任库，以及 Windows 桌面客户端的「本地计算机 → 受信任的根证书颁发机构」；
- 客服端使用 `wss://<服务器IP>:9099` 连接自建信令；
- 桌面客户端 `config.ini` 使用正确的键名：

```ini
enable_self_hosted = true
signal_server_host = <服务器IP>
signal_server_port = 9099
cert_file_path = <导出的根证书路径>
```

`server_host` / `server_port` 不是 CrossDesk 读取的键名，写成这两个会导致客户端一直离线。

验证时，服务端 `/stats` 应同时出现：

```json
{
  "online_device_count": 1,
  "online_pc_client_count": 1,
  "online_web_client_count": 1
}
```

此时客服认领请求后，远程区域会显示真实桌面画面，`<video>` 的 `readyState` 为 4、分辨率为 1920×1080。

当前开发环境仍然通过 `http://<服务器IP>` 访问本系统；正式对外使用前，按下一节配置域名和 HTTPS。

### 6. 换服务器 / 多实例部署

本系统把「实例相关的配置」和代码分开，同一份代码可以部署到不同服务器，各自连各自的 CrossDesk 服务端：

- 基础配置（监听地址、端口、`BASE_URL`、证书、加密密钥）来自 `.env`；
- CrossDesk 信令地址与 ICE 配置可以在客服端「高级连接设置」页热更新（默认就是官方服务器，通常无需修改），保存在本实例自己的 SQLite 中，只影响当前实例，不需要改代码或重新打包客户端；
- 初始化一台新服务器，用安装向导一次性生成 `.env`、systemd 单元和 nginx 站点：

```bash
node scripts/install.mjs --mode systemd \
  --domain desk.example.com \
  --signaling wss://signal.example.com:9099 \
  --app-dir /opt/helpdesk
```

`--mode docker --domain ...` 生成 Docker Compose + Caddy 方案所需的 `.env`；
`--ip 203.0.113.10 --no-https` 是没有域名时的临时 HTTP 方案。管理员密码、
`CREDENTIALS_KEY` 缺省都会随机生成并打印一次，请立即保存。`--print` 只打印不写文件。
完整步骤见 [docs/DELIVERY.md](docs/DELIVERY.md)。

更底层的批量写法（只生成 `.env`）仍然可用：

```powershell
Copy-Item deploy/instance.example.json deploy/instance.json
node scripts/configure.mjs --profile deploy/instance.json
```

| 设置项 | 存储位置 | 生效方式 |
| --- | --- | --- |
| `BASE_URL`、端口、证书 | `.env` | 重启服务 |
| CrossDesk 信令地址 | 后台「高级连接设置」优先，未设置时回落到 `.env` | 保存后新会话立即生效 |
| ICE 服务器 | 同上 | 保存后新会话立即生效 |

每台服务器部署一套独立实例（独立数据库），不要多台服务器共用一个实例的队列。

### 7. 给客户开试用环境（一条命令 / AI 可调用）

如果客户暂时没有自己的服务器，可以在你现有服务器上开一套**独立试用实例**（独立端口、数据库、密钥、管理员和 systemd 服务），一条命令完成：

```bash
sudo node scripts/trial-instance.mjs --name acme --json
```

默认对外地址是 `http://<公网IP>/t/acme/`（子路径模式，不需要域名、不受未备案域名拦截），返回 JSON 里带管理员账号密码，直接交给客户即可。用完 `--destroy` 一键清理。
完整参数与网络限制见 [docs/AI-DEPLOY.md](docs/AI-DEPLOY.md)；要把「部署→自检→交付账号密码」整件事交给 AI 代理，直接用单文件手册 [docs/AI-TRIAL-HANDBOOK.md](docs/AI-TRIAL-HANDBOOK.md)。

## 生产部署（Docker Compose + Caddy）

> 推荐直接用 `node scripts/install.mjs --mode docker --domain help.example.com` 生成 `.env`，
> 再执行下面的 compose 命令。完整的交付与验收步骤见 [docs/DELIVERY.md](docs/DELIVERY.md)。

### 1. 准备域名和服务器

- 一台公网 Linux VPS；
- 一个解析到该 VPS 的域名，例如 `help.example.com`；
- 防火墙放通 80/443；
- CrossDesk 信令服务和 TURN 按上一节单独部署。

### 2. 配置 `.env`

```powershell
Copy-Item .env.example .env
```

至少修改：

```dotenv
NODE_ENV=production
DOMAIN=help.example.com
BASE_URL=https://help.example.com
HOST=0.0.0.0
PORT=8787

# 生成方式见文件内注释，必须固定保存，丢失后旧凭据无法解密
CREDENTIALS_KEY=<32 字节随机值的 base64>

ADMIN_USERNAME=admin
ADMIN_PASSWORD=<至少 8 位的强密码>
ADMIN_DISPLAY_NAME=管理员

TRUST_PROXY=1
MOCK_REMOTE=0
CROSSDESK_SIGNALING_URL=wss://<信令域名>:9099
```

生成 `CREDENTIALS_KEY`：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

不要把 `.env`、数据库或 `data/` 提交到版本库。

### 3. 启动

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f helpdesk
```

Caddy 会自动为 `DOMAIN` 申请 Let's Encrypt 证书并反向代理到应用。SSE 已配置 `flush_interval -1`，否则客服队列可能不会实时更新。

首次启动后访问 `https://help.example.com/agent/` 登录。新增客服：

```bash
docker compose exec helpdesk node scripts/create-agent.js \
  --username support2 \
  --display-name "客服二号" \
  --password "至少10位密码" \
  --role agent
```

### 4. 数据备份

SQLite 数据库和开发密钥位于 `helpdesk-data` 卷：

```bash
docker run --rm -v crossdesk-helpdesk_helpdesk-data:/data -v "$PWD":/backup \
  alpine tar czf /backup/helpdesk-backup.tgz -C /data .
```

实际卷名以 `docker volume ls` 为准。备份应包含 `helpdesk.db`；如果还使用文件形式的开发密钥，也要一并备份。

### 5. 本机验证状态

当前仓库已通过：

- `node --test`：44 个测试通过（API 集成、安装向导、升级向导、桌面端身份读取、品牌配置）；
- 浏览器端到端测试（本地模拟远程）：匿名求助、排队、认领、自动连接、完成、历史，以及客服账号单会话下线通过；
- 自建 CrossDesk 信令 + WebRTC 真实视频链路已在本机环境跑通。

当前已在 Ubuntu 24.04 + Docker 上完成 `crossdesk-server` / `coturn` 自建部署，并验证了真实 CrossDesk 信令、WebRTC 视频和数据通道。客服端与桌面端均使用自建信令；求助端到客服端的完整链路已跑通。本仓库的 `Dockerfile`、`compose.yaml` 和 `deploy/Caddyfile` 仍未在当前机器上做容器构建，正式域名/HTTPS 入口尚未配置。

## 升级已部署实例

已部署到服务器后，用升级向导升级（自动备份代码与 `data/`，健康检查失败自动回滚）：

```bash
sudo node scripts/update.mjs --check
sudo node scripts/update.mjs --bundle helpdesk-<版本>.tar.gz
```

详见 [docs/DELIVERY.md](docs/DELIVERY.md) 第 6 节与第 10 节。

## 配置项

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `BASE_URL` | `http://127.0.0.1:8787` | 对外访问地址，生产环境必须是 HTTPS |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | 监听地址；容器内使用 `0.0.0.0:8787` |
| `DATA_DIR` / `DB_PATH` | `./data` / `./data/helpdesk.db` | SQLite 和运行数据 |
| `CREDENTIALS_KEY` | 开发模式自动生成 | 凭据加密主密钥，生产必须显式设置 |
| `ADMIN_USERNAME` | `admin` | 初始管理员用户名 |
| `ADMIN_PASSWORD` | 空 | 初始管理员密码；为空时生成一次性密码文件 |
| `CROSSDESK_SIGNALING_URL` | `wss://api.crossdesk.cn:9099` | 浏览器使用的 CrossDesk 信令地址（默认官方，可被后台「高级连接设置」覆盖） |
| `CROSSDESK_ICE_SERVERS_JSON` | 空 | 可选的浏览器 ICE 配置 JSON（同上可被覆盖） |
| `QUEUE_HEARTBEAT_MS` | `5000` | 求助端心跳间隔 |
| `QUEUE_OFFLINE_MS` | `30000` | 超过该时间无心跳标记离线 |
| `QUEUE_EXPIRE_MS` | `120000` | 离线后彻底过期 |
| `CLAIM_TIMEOUT_MS` | `90000` | 客服认领后未建立连接则自动释放 |
| `AGENT_SESSION_TTL_MS` | `43200000` | 客服登录有效期（12 小时） |
| `CLIENT_SESSION_TTL_MS` | `43200000` | 匿名求助浏览器会话有效期（12 小时） |
| `TRUST_PROXY` | `false` | 是否信任反向代理的 `X-Forwarded-For`（示例/生产配置为 `1`） |
| `MOCK_REMOTE` | `0` | `1` 时使用本地模拟远程，不连接真实 CrossDesk |

## 目录结构

```text
src/                 后端：配置、SQLite、认证、队列、SSE、HTTP 服务
public/              求助端、客服端、静态资源
public/remote/       官方 CrossDesk Web 客户端（LGPL-3.0）及嵌入适配层
desktop/             单程序双身份的 Electron Windows 客户端及打包脚本
test/api.test.mjs    Node 内置测试运行器的 API 集成测试
scripts/             账号创建、实例配置生成（configure.mjs）、安装向导（install.mjs）、升级向导（update.mjs）、浏览器冒烟测试
deploy/templates/    systemd 单元与 nginx 站点模板（由 install.mjs 渲染）
deploy/Caddyfile     Caddy 反向代理与 TLS
docs/DELIVERY.md     交付部署手册（换服务器、多实例、验收清单）
compose.yaml         生产编排（应用 + Caddy）
HANDOFF.md           新电脑恢复与交接说明
```

## 安全说明

- 设备连接密码只用于本次远程会话。数据库中保存的是密文；请求完成、取消或过期时会清除密文。
- 求助端使用 HttpOnly 浏览器 Cookie 标识本次求助，不需要注册账号；客服/管理员写操作校验 CSRF Token 和 Origin。
- 求助请求按浏览器 Cookie 归属校验，其他浏览器无法读取或操作该请求；清除 Cookie 后只能重新发起求助。
- 客服登录失败有速率限制；心跳接口也有限流。
- 服务默认不录制屏幕，不保存远程画面。
- 远程控制本身会授予对方键鼠操作能力。请只把客服账号发给可信人员，并为 CrossDesk 连接使用强密码。
- 生产环境必须使用 HTTPS；如果反向代理终止 TLS，`BASE_URL` 必须写 `https://`，否则 Cookie 的 Secure 标志不会生效。
- 自建 CrossDesk 服务端的证书必须被浏览器信任，否则自动连接会在 WebSocket 阶段失败。

## 已知限制

- Windows 客户端已经提供 Electron 包（单程序双身份），但尚未做代码签名、自动更新和安装器；正式分发前需要补签名，避免 SmartScreen 提示未知发布者。
- 单账号单设备只针对客服端：同一客服账号只保留一个有效登录会话，不是设备指纹或硬件绑定。求助端不需要账号。
- 求助端使用浏览器 Cookie 保存当前请求；刷新页面可继续查看，换浏览器则无法接管原请求。
- 客服端目前不区分技能组、并发上限或转接；按先来后到认领。
- 自动连接依赖 CrossDesk Web 客户端的 DOM 和全局 `window.connect` 接口，CrossDesk 大版本升级后需要回归测试。
- 没有内置 CrossDesk Server / Coturn；需要按官方仓库单独部署，或先使用公共信令服务。
- 自建信令使用 IP 证书时，浏览器和桌面客户端都需要额外信任根证书；正式环境应改用受信任的域名证书。
- 当前远程控制只验证了视频和 DataChannel 已建立，尚未做完整的键鼠、剪贴板和文件传输回归。

## 开发与测试

```bash
node src/server.js            # 启动
node --watch src/server.js    # 开发模式
node --test                   # API 集成测试（自动启动临时服务，含安装向导用例）
node scripts/create-agent.js --username demo --display-name 演示客服 --password 1234567890
```

浏览器冒烟测试需要单独启动一个 Edge/Chrome 的 CDP 端口，并让应用运行在 `http://127.0.0.1:8790`：

```powershell
# 终端 1：启动模拟服务
$env:ADMIN_PASSWORD='Admin-Test-2026!'
$env:PORT='8790'
$env:MOCK_REMOTE='1'
node src/server.js

# 终端 2：启动 Edge 远程调试（路径按本机调整）
msedge.exe --headless=new --remote-debugging-port=9223 --user-data-dir="$env:TEMP\helpdesk-edge-profile"

# 终端 3
node scripts/browser-smoke.mjs
```

测试使用临时数据目录，不会写入生产数据库。不要把测试管理员密码用于生产。

## 第三方组件

- CrossDesk：GPL-3.0，见 <https://github.com/kunkundi/crossdesk>。
- CrossDesk Web Client：LGPL-3.0，见 `public/remote/LICENSE` 和 `THIRD_PARTY_NOTICES.md`。
- 运行时无 npm 第三方依赖，使用 Node.js 内置模块。

## 相关链接

- CrossDesk：<https://github.com/kunkundi/crossdesk>
- CrossDesk Server：<https://github.com/kunkundi/crossdesk-server>
- CrossDesk Web Client：<https://github.com/kunkundi/crossdesk-web-client>
