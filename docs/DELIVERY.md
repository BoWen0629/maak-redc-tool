# 交付部署手册

这份文档面向「把这套系统交付给另一个客户、部署到客户自己的服务器」的场景。
目标：**每台服务器一套完全独立的实例**——独立的数据库、独立的管理员、独立的
`CREDENTIALS_KEY`、独立的 CrossDesk 信令地址，彼此之间没有任何共享依赖。

> 只想在本机跑起来看效果，看根目录 [README.md](../README.md) 的「快速开始」即可。

> 给多家公司分别交付（每家公司自己的服务器 + 自己的安装包，客户机零配置），
> 在第 4 节之后按 [MULTI-TENANT.md](MULTI-TENANT.md) 打品牌包。

## 目录

1. [交付物与前置条件](#1-交付物与前置条件)
2. [方案 A：systemd + nginx（推荐）](#2-方案-asystemd--nginx推荐)
3. [方案 B：Docker Compose + Caddy](#3-方案-bdocker-compose--caddy)
4. [客户端交付](#4-客户端交付)
5. [换服务器 / 多实例](#5-换服务器--多实例)
6. [升级与备份](#6-升级与备份)
7. [验收清单](#7-验收清单)
8. [安全清单](#8-安全清单)
9. [常见问题](#9-常见问题)
10. [后期维护与升级](#10-后期维护与升级)

## 1. 交付物与前置条件

一个「实例」由三部分组成，三者必须一一对应：

| 组成 | 位置 | 说明 |
| --- | --- | --- |
| 代码 | 服务器上的一个目录（如 `/opt/helpdesk`） | 本仓库，运行时无第三方 npm 依赖 |
| 配置 | 同目录 `.env` | 含 `CREDENTIALS_KEY`、管理员密码、`BASE_URL` |
| 数据 | `DATA_DIR/helpdesk.db` | SQLite，排队记录、客服账号、后台覆盖的配置 |

前置条件：

- Linux 服务器（Ubuntu 22.04+ / Debian 12+ 已验证路径），1 核 1G 起；
- **Node.js 24+**（使用内置 `node:sqlite`），或者 Docker + Docker Compose v2；
- 一个能解析到该服务器的域名（强烈推荐；没有域名时可临时用 IP + HTTP，见第 9 节）；
- 可选：自建 CrossDesk 信令服务（`crossdesk-server` + `coturn`），否则可以先用官方公共信令。

对外端口：

| 端口 | 用途 |
| --- | --- |
| 80 / 443 | 客户与客服访问本系统（nginx / Caddy） |
| 8787（仅本机） | 应用自身监听，不对外开放 |
| 9099 (TCP) / 3478 / 50000-60000 (UDP) | 仅当自建 CrossDesk 时需要 |

### 1.1 角色分工

| 角色 | 负责 |
| --- | --- |
| 客户公司 | 提供服务器（1 核 1G 起）、域名与证书、公司名称与 logo、客服人员名单；决定是否自建 CrossDesk 信令 |
| 交付方 | 提供源码、部署手册、通用安装包、品牌打包支持；协助首次部署与验收 |
| 双方共同 | 按第 7 节验收清单逐项确认，并记录实例信息（域名、版本、管理员、备份路径） |

### 1.2 交付物清单

| 交付物 | 形式 | 说明 |
| --- | --- | --- |
| 源码 | `maak-redc-tool-<版本>-src.zip` | `git archive` 产物，不含 `.env`、`data/`、依赖 |
| 服务端 | 源码即可 | Node 24，运行时无第三方 npm 依赖 |
| 桌面客户端 | `crossdesk-Setup-<版本>.exe` | 通用包，首次启动填写服务器地址 |
| 品牌客户端 | `<公司>-customer-Setup-<版本>.exe` | 预置服务器地址、锁定求助端，见 [MULTI-TENANT.md](MULTI-TENANT.md) |
| 文档 | `docs/` | DELIVERY / MULTI-TENANT / remote-connection |
| 校验和 | `SHA256SUMS.txt` | 校验源码包与安装包 |

### 1.3 30 分钟上线路径

1. 客户提供域名并解析到服务器公网 IP；
2. 上传源码到 `/opt/helpdesk`，按 2.1 安装 Node 24；
3. `node scripts/install.mjs --domain <域名>` 生成 `.env`、systemd 单元与 nginx 站点；
4. 按向导输出安装服务、配置证书（约 10 分钟）；
5. 打开 `https://<域名>/agent/`，用 `.env` 里的管理员登录；
6. 可选：打品牌客户端发给客户机 → 按第 7 节验收。

## 2. 方案 A：systemd + nginx（推荐）

### 2.1 准备服务器

```bash
# 运行用户（无登录权限）
sudo useradd --system --home /opt/helpdesk --shell /usr/sbin/nologin helpdesk

# Node 24（示例：官方二进制；也可以装到 /usr/local/node 后改 --node 参数）
curl -fsSL https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz -o /tmp/node.tar.xz
sudo mkdir -p /opt/node && sudo tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1
sudo ln -sf /opt/node/bin/node /usr/local/bin/node && sudo ln -sf /opt/node/bin/npm /usr/local/bin/npm

# 代码
sudo mkdir -p /opt/helpdesk
# 把本仓库内容上传/解压到 /opt/helpdesk（不要带 node_modules、data/、.env）
```

### 2.2 生成配置与部署文件

在**仓库目录**（任意一台机器都行，生成的是文本文件）执行：

```bash
node scripts/install.mjs \
  --mode systemd \
  --domain desk.example.com \
  --signaling wss://signal.example.com:9099 \
  --app-dir /opt/helpdesk \
  --node /opt/node/bin/node \
  --out deploy/generated
```

- 不传 `--admin-password` 会自动生成强密码并打印一次；
- 不传 `--signaling` 时沿用已有 `.env`，否则用官方公共地址（脚本会提示）；
- `--ip 203.0.113.10 --no-https` 可生成 HTTP 版本（仅测试）；
- `--print` 只打印不写文件。

生成的文件：

```text
.env                          实例配置（含 CREDENTIALS_KEY，600 权限）
deploy/generated/helpdesk.service
deploy/generated/helpdesk.conf
deploy/generated/helpdesk-tls.conf   （--domain 且 https 时生成）
```

`deploy/instance.example.json` + `scripts/configure.mjs` 是更底层的写法，需要批量
自定义其他变量时使用，和向导产物等价。

### 2.3 安装服务

```bash
sudo install -m 600 .env /opt/helpdesk/.env
sudo chown -R helpdesk:helpdesk /opt/helpdesk

sudo install -m 644 deploy/generated/helpdesk.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now helpdesk
systemctl status helpdesk --no-pager
```

单元文件已启用 `ProtectSystem=strict`、`NoNewPrivileges`，只允许写
`DATA_DIR`。如果应用目录放在 `/home` 下，请去掉 `ProtectHome=true`（脚本会警告）。

### 2.4 安装 nginx 与 HTTPS

```bash
sudo apt install -y nginx
sudo install -m 644 deploy/generated/helpdesk.conf /etc/nginx/sites-available/helpdesk.conf
sudo ln -sf /etc/nginx/sites-available/helpdesk.conf /etc/nginx/sites-enabled/helpdesk.conf
sudo nginx -t && sudo systemctl reload nginx

# 证书（任选其一）
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d desk.example.com          # 自动改写站点并续期
# 或：sudo certbot certonly --webroot -w /var/www/html -d desk.example.com
#     然后把 deploy/generated/helpdesk-tls.conf 一并启用
```

nginx 站点里已经关闭了 SSE 缓冲（`proxy_buffering off`），否则客服队列不会实时刷新。

### 2.5 验证

```bash
curl -fsS http://127.0.0.1:8787/healthz        # {"ok":true,...}
curl -fsS https://desk.example.com/healthz
```

浏览器打开 `https://desk.example.com/agent/`，用生成的管理员账号登录。

## 3. 方案 B：Docker Compose + Caddy

```bash
node scripts/install.mjs --mode docker --domain desk.example.com \
  --signaling wss://signal.example.com:9099
docker compose up -d --build
docker compose ps
docker compose logs -f helpdesk
```

- Caddy 会自动申请并续期 Let's Encrypt 证书，需要 80/443 可达、域名已解析；
- 数据存放在 Docker volume（默认 `crossdesk-helpdesk_helpdesk-data`）；
- `docker compose down` 不会删除数据，`down -v` 会，务必确认后再用。

## 4. 客户端交付

Windows 客户端是**一个程序、两种身份**（求助端 / 客服端），首次启动时选择身份；同一份安装包可以发给客户，支持两种交付形态：

### 4.1 通用包（首次启动填写服务器地址）

```powershell
cd desktop
pnpm install
pnpm build        # 不设置 DESKTOP_SERVER_URL
```

生成的客户端第一次启动会弹「身份与服务器地址」窗口，用户选「求助端 / 客服端」并填 `https://desk.example.com` 即可。地址和身份保存在用户目录，后续可从菜单/托盘「身份与服务器设置…」修改（切换身份会重启程序）。

### 4.2 品牌包（每家公司一个安装包，推荐）

最省事的方式：在桌面客户端里选「管理员」，改公司名/Logo/安装包名后点「导出品牌配置…」，导出的 JSON 直接用于下面第 2、3 步（图标会自动带上）。手写品牌文件也可以：

```powershell
cd desktop

# 1) 复制品牌模板，改成这家公司的名字
#    字段含义见 docs/MULTI-TENANT.md 第 2 节
Copy-Item brands\example.json brands\a-company.json

# 2) 打包（--server-url 可以在打包时补地址，品牌 JSON 里也可以直接填）
pnpm build -- --brand brands/a-company.json --server-url https://help.a-company.com

# 3) 生成单文件安装程序
pnpm build:installer -- --brand brands/a-company.json

# 4) 代码签名（自签名证书，首次运行自动生成）
pnpm sign -- --app-dir dist-final/company-customer-win32-x64
pnpm sign -- --files dist-final/installers/crossdesk-customer-Setup-1.0.0.exe
```

品牌包会把公司名、服务器地址、身份写进 `config.json` 并锁定：客户安装后打开即用，界面上没有任何服务器/身份入口。客服端用同样的方法，把品牌文件里的 `role` 改成 `"agent"` 单独出一个包。

完整步骤（含 A/B 两家公司并行交付、模板包、可切换包）见 [MULTI-TENANT.md](MULTI-TENANT.md)。

产物：

```text
desktop/dist-final/CrossDesk-win32-x64/
 └── CrossDesk.exe
desktop/dist-final/installers/company-customer-Setup-1.0.0.exe   # 单文件安装程序
```

### 4.3 客户公司服务器地址的三种配置方式

交接给客户公司时，服务器地址按场景选一种：

| 方式 | 谁配置 | 适用场景 | 做法 |
| --- | --- | --- | --- |
| 打包时写死（推荐） | 交付方 | 正式交付、客户零配置 | 品牌 JSON 填 `serverUrl`，或打包加 `--server-url https://客户地址` |
| 模板包 + 首启填写 | 客户公司 | 先出通用包、地址后定 | 品牌 JSON 的 `serverUrl` 留空、`"lockServer": false`；客户安装后第一次启动只填服务器地址 |
| 安装后手动修改 | 客户公司 | 试用、地址会变 | 同上，之后从托盘/菜单「服务器地址…」修改 |

客户怎么知道自己该填什么：交接文档里写明「客服工作台地址」即可，例如 `https://help.a-company.com`；客户端只需要这个 origin，不要带 `/agent/`、`/help/` 等路径，也支持 `http://`（内网无域名时）。

验证地址是否填对：浏览器打开 `https://客户地址/healthz` 应返回 `{"ok":true,...}`；客户端填完后会直接进入求助页/客服工作台，连不上会显示「无法连接到服务器」的离线页并自动重试。

### 4.4 代码签名（当前使用自签名）

未签名的 exe 会显示「未知发布者」。项目内置自签名流程（无需购买证书）：

```powershell
cd desktop
pnpm sign -- --app-dir dist-final/CrossDesk-win32-x64
pnpm sign -- --files dist-final/installers/crossdesk-Setup-1.0.0.exe
```

首次运行会在当前用户的证书存储里创建 `CN=CrossDesk Helpdesk Delivery` 代码签名证书（3 年有效），并导出：

- `desktop/signing/codesign.pfx`：含私钥，**不要外发、不要提交 git**（已在 .gitignore）；
- `desktop/signing/codesign.cer`：公钥证书，**随安装包一起发给客户**。

客户机信任步骤（自签名必须做，否则仍提示未知发布者）：

1. 双击 `codesign.cer` →「安装证书」→「本地计算机」→「受信任的根证书颁发机构」→ 完成；
2. 再导入一次到「受信任的发布者」；
3. 右键安装程序 →「属性 → 数字签名」应显示「此数字签名正常」。

签名的正确顺序：先签打包目录里的 `CrossDesk.exe`，再生成安装程序，最后签安装程序本身。换正式证书时，把 PFX 放到 `desktop/signing/codesign.pfx`（或用 `SIGN_PFX_PASSWORD` 指定口令）再执行同样的命令即可，脚本会自动复用。

注意：自签名能避免「未知发布者」，但 SmartScreen 的蓝色拦截（基于下载声誉）仍可能出现，点「更多信息 → 仍要运行」即可；要彻底消除需购买公共 CA 的代码签名证书。

## 5. 换服务器 / 多实例

要让同一份代码再服务一个客户：

1. 在一台新服务器上重复第 2 节（或第 3 节），**重新生成** `.env`；
2. 新实例使用**新的数据库**（空库即可），不要复制另一家的 `helpdesk.db`；
3. 默认不需要动 CrossDesk 信令（客户端直接用官方服务器）；只有该客户自建了 `crossdesk-server` 时，才在「高级连接设置」里填该客户的地址；
4. 客户端用 `DESKTOP_SERVER_URL` 指向新地址打包，或让用户首启时填写。

不要做的事：

- 多台服务器共用同一个 SQLite 文件或同一个 `CREDENTIALS_KEY`；
- 把 `.env`、`data/` 提交进 git；
- 复制旧实例的数据库后仍沿用旧的管理员密码（换服务器时应重新设置）。

迁移一台已有实例：

```bash
# 旧机
sudo tar czf helpdesk-backup.tgz -C /opt helpdesk      # 代码+配置+数据库
# 新机
sudo tar xzf helpdesk-backup.tgz -C /opt
sudo chown -R helpdesk:helpdesk /opt/helpdesk
# 修改 BASE_URL、端口（如不同），然后重装 systemd 单元并启动
```

`CREDENTIALS_KEY` 必须一起迁移，否则历史请求里加密的设备凭据无法解密。

## 6. 升级与备份

升级统一用 `scripts/update.mjs`（在服务器上以 root / sudo 运行）：

```bash
# 1) 交付方发布升级包
git archive --format=tar.gz -o helpdesk-1.0.1.tar.gz HEAD

# 2) 先看现状（版本、服务状态、数据库大小、已有备份）
sudo node scripts/update.mjs --check

# 3) 升级：自动备份代码与 data/，健康检查失败自动回滚
sudo node scripts/update.mjs --bundle /tmp/helpdesk-1.0.1.tar.gz

# 4) 需要时回滚到某次备份
sudo node scripts/update.mjs --rollback /opt/backups/helpdesk/20261213-2100
```

- 升级只覆盖代码，`.env` 与 `data/` 永远不会被改动；数据库迁移在启动时自动执行（`user_version` 递增），不需要手工 SQL；
- 备份默认写入 `/opt/backups/helpdesk/<时间戳>/`（`code.tar.gz`、`data.tar.gz`、`meta.json`），默认保留最近 5 份，可用 `--keep` 调整；
- 健康检查地址默认取 `.env` 的 `PORT` 拼出 `http://127.0.0.1:<port>/healthz`，也可用 `--health-url` 指定；`--dry-run` 只打印动作。

客户端升级：版本号 +1 后重新打包，把新安装程序发给客户机覆盖安装，NSIS 会保留用户配置（服务器地址、身份选择）。

## 7. 验收清单

- [ ] `curl https://<域名>/healthz` 返回 `{"ok":true}`
- [ ] 客服端能登录，且「高级连接设置」页能读到当前信令地址
- [ ] 求助端提交一次请求，客服端 SSE 队列 1 秒内出现
- [ ] 认领后远程区域能连到真实 CrossDesk 设备（或 `MOCK_REMOTE=1` 下的模拟画面）
- [ ] 完成/挂断后请求进入历史，数据库文件正常增长
- [ ] 重启服务器后 `systemctl status helpdesk` 自动恢复
- [ ] 备份包含 `.env` 与 `helpdesk.db`

## 8. 安全清单

- [ ] 生产必须 HTTPS，`BASE_URL` 写 `https://`（否则 Cookie 不带 Secure）
- [ ] `.env` 权限 600，仅运行用户可读；`CREDENTIALS_KEY` 单独备份
- [ ] 管理员密码 ≥ 8 位且不使用默认值；客服账号按人发放
- [ ] 防火墙只放行 22 / 80 / 443（以及自建 CrossDesk 需要的端口）
- [ ] 自建信令的证书被浏览器和 CrossDesk 客户端信任（IP 证书需导入根证书）
- [ ] 数据库目录不在 Web 根目录下（本项目不会暴露静态目录）

## 9. 常见问题

**没有域名，能先用 IP 吗？**
可以：`node scripts/install.mjs --ip 203.0.113.10 --no-https`。此时凭据明文过网，
仅限内部测试；拿到域名后重新生成 `.env` 的 `BASE_URL` 并配 HTTPS。

**首次登录密码在哪？**
向导会打印一次；没记录的话看服务器上的 `.env` 的 `ADMIN_PASSWORD`。若该值为空，
首次启动会生成 `data/initial-admin-password.txt`。

**怎么改管理员密码？**

```bash
# 1. 生成新密码（至少 8 位，建议 20 位随机）
NEW_PASSWORD=$(openssl rand -base64 18)
echo "$NEW_PASSWORD"        # 记到密码管理器

# 2. 写入 .env 并重启（只影响管理员登录，不影响已加密的历史记录）
sudo sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=${NEW_PASSWORD}|" /opt/helpdesk/.env
sudo systemctl restart helpdesk

# 3. 验证：用新密码登录 /agent/，旧密码应失效
```

也可以登录后在 `/agent/` 右上角「修改密码」自助修改；`ADMIN_PASSWORD` 只在首次启动
建库时用于创建管理员，库建好后以数据库里的密码为准。

**`CREDENTIALS_KEY` 怎么备份？**

它用于加密求助者提交的设备密码，**丢了就无法解密历史记录**，所以要在交付时单独保存：

```bash
sudo grep '^CREDENTIALS_KEY=' /opt/helpdesk/.env
# 把输出保存到公司的密码管理器（不要放进 git、不要写进交付文档）
```

它不能随意更换：换 key 后旧记录全部解不开（新记录正常）。确实要换，只能
「换 key 并接受历史记录不可读」，或先导出/清理旧请求。

**客服页面队列不动？**
反向代理必须关闭缓冲（本项目模板已处理）；同时确认 `TRUST_PROXY=1`。

**远程画面连不上？**
先看客服端「高级连接设置」里的信令地址是否与 CrossDesk 服务端一致（默认官方地址通常无需改）、`wss://` 证书是否
受信任；再确认 TURN（3478/UDP）可达。详细排查见 README「接入真实 CrossDesk」。

**能用一个实例服务多家客户吗？**
不建议。队列、客服账号、审计都是单实例语义；多客户请各部署一套。

**没有公网域名，又要从外网访问？**
可以临时用 `deploy/tunnel/` 里的 localhost.run 隧道方案，但域名会轮换、带宽只够
信令，仅适合演示，不适合正式交付。

## 10. 后期维护与升级

维护模式在交付时和客户约定，常见三种：

| 模式 | 谁维护 | 适合 |
| --- | --- | --- |
| 客户自维护 | 客户 IT 按本文档第 6 节升级 | 有 IT 团队、希望数据完全自主 |
| 交付方托管维护 | 交付方远程升级，客户只验收 | 无 IT 团队的中小公司（建议签维护期） |
| 混合 | 客户日常运维，重大版本由交付方协助 | 大多数公司 |

版本与节奏：

- 语义化版本 `主.次.修订`，`package.json` 的 `version` 即 `/healthz` 返回值；
- 建议每季度一个维护版本，安全修复随时发；
- 每次发布记录变更（当前从 `1.0.0` 起），交付方保留源码仓库打 tag 的习惯。

升级纪律：

- 先 `--check` 看版本 / 服务状态 / 数据库大小，再升级；
- 选无排队时段（队列为空，客服端会短暂断线重连）；
- 每次升级前确认备份存在，升级后跑第 7 节验收清单前 3 项；
- 跨大版本（如 1.x → 2.x）先在一台测试实例验证，再动生产。

需要交付方介入时，请提供：实例域名、`--check` 输出、`journalctl -u helpdesk -n 200` 日志、复现步骤。
