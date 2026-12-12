# 服务器部署说明（腾讯云 111.230.146.51）

## 当前生产拓扑

- 云主机：腾讯云 Ubuntu 24.04.4 LTS，4 核 4GB，IPv4 `111.230.146.51`
- 由于备案未通过、暂时没有可用域名，主站直接以 `http://111.230.146.51/` 对外（无 HTTPS）

| 组件 | 说明 |
| --- | --- |
| `helpdesk.service` | Node 24（`/opt/node/bin/node src/server.js`），`WorkingDirectory=/home/ubuntu/helpdesk`，监听 `127.0.0.1:8788`，读取 `/home/ubuntu/helpdesk/.env`，`Restart=always` |
| nginx `:80` | `deploy/nginx-helpdesk.conf`（`/etc/nginx/sites-enabled/helpdesk.conf`）反代到 `http://127.0.0.1:8788`，`server_name 111-230-146-51.sslip.io` |
| nginx `127.0.0.1:9098` | 反代到 `https://127.0.0.1:9099`，作为 CrossDesk 信令的本地 TLS 入口 |
| `helpdesk-tunnel.service` | localhost.run 免费隧道：`ssh -R 80:127.0.0.1:9098 nokey@localhost.run`，只为浏览器提供 `wss://` **信令**入口（画面媒体不走隧道） |
| `helpdesk-signal-sync.timer` | 每 60s 把 `.env` 的 `CROSSDESK_SIGNALING_URL` 同步为隧道最新域名，域名变化时自动重启 helpdesk（见 `deploy/helpdesk-signal-sync.*`） |
| `crossdesk.service` | oneshot 单元，`WorkingDirectory=/home/ubuntu/crossdesk`，`docker compose up -d` 托管整套 CrossDesk 栈；栈本身是容器 `crossdesk_server`（9099，healthy）与 `crossdesk_coturn`（3478 + UDP 50000-60000），`restart: unless-stopped`，另有 `docker.service` 开机自启兜底 |

- 数据与备份：`/home/ubuntu/helpdesk/data/helpdesk.db`（含 `-wal`/`-shm`），备份目录 `/home/ubuntu/backups/`
- 关键环境变量（`.env`，600 权限，不入库）：`NODE_ENV=production`、`HOST=127.0.0.1`、`PORT=8788`、`BASE_URL=http://111.230.146.51`、`TRUST_PROXY=1`、`COOKIE_SECURE=0`、`MOCK_REMOTE=0`、`CROSSDESK_SIGNALING_URL=wss://<当前隧道域名>`

## 更新代码流程（2026-12-13 实测通过）

1. 本地打包已提交代码（只含运行必需文件）：

   ```bash
   git archive --format=tar.gz -o helpdesk-deploy.tar.gz master -- src public scripts package.json README.md .env.example
   ```

2. 上传到服务器 `/tmp/helpdesk-update.tar.gz`（scp/sftp 均可）。

3. 服务器上带备份部署（`ubuntu` 用户已配置 `sudo -n` 免密）：

   ```bash
   sudo systemctl stop helpdesk.service
   tar czf /home/ubuntu/backups/helpdesk-before-$(date +%Y%m%d-%H%M%S).tar.gz -C /home/ubuntu helpdesk
   tar xzf /tmp/helpdesk-update.tar.gz -C /home/ubuntu/helpdesk
   sudo systemctl start helpdesk.service
   curl -fsS http://127.0.0.1:8788/healthz
   ```

   仓库的 `src/`、`public/`、`scripts/` 即可整体覆盖，`.env` 与 `data/` 不在包内，不会被覆盖。

4. 校验清单：

   - `curl -s http://111.230.146.51/healthz`
   - 数据库行数前后一致（`requests` / `request_events` 等）
   - `/help/`、`/agent/` 公网可访问
   - 登录客服端后 `GET /remote/runtime-config.js` 里的 `signalingUrl` 是当前隧道域名

## 已知限制 / 后续改进

- **信令域名轮换**：localhost.run 免费档每次重连、以及定期都会换域名，免费档带宽呈 burst 限制（约 60–80 秒）。`helpdesk-signal-sync.timer` 会自动跟随；隧道只承载**信令**（几 KB），远程画面是 WebRTC 媒体，走 `crossdesk_coturn`（UDP 3478 / 50000-60000，已实测外网 STUN 可达），因此画面质量不取决于隧道带宽。风险在于隧道重连期间**新会话**无法建立信令。长期方案：备案通过后用自有域名 + HTTPS，或开放 443 后用 `sslip.io` 域名 + Let's Encrypt 证书自建 wss。
- 443 端口当前未在安全组开放，因此无法直接上 HTTPS。
- 服务器目录不是 git 仓库：如需 `git pull` 式更新，需先把 `deploy/.ssh/helpdesk_deploy.pub` 加入 GitHub 仓库 Deploy keys（无需写权限），再在该目录 `git init` 并指向仓库。当前暂定继续用“本地打包 + sftp”方式，等开发稳定后再切。
- CrossDesk 栈已由 `crossdesk.service` 托管（`docker compose up -d`，`RemainAfterExit=yes`），`crossdesk_server` / `crossdesk_coturn` 均 `restart: unless-stopped`；`docker.service` 开机自启，机器重启后 compose 栈自动拉起。容器数据在 `/home/ubuntu/crossdesk/{data,logs}`，9099 的 TLS 证书由 `CrossDesk Root CA` 签发（`CN=111.230.146.51`，有效期至 2029-03-13）。
- 2026-12-13 清理：已删除 `/home/ubuntu/{deploy-linux,setup-tunnel,update-base,clean-test}.sh`、`/home/ubuntu/helpdesk/src/customer-auth.js`、`/tmp` 下部署包与临时脚本；原件归档在 `/home/ubuntu/backups/cleanup-20261213.tar.gz`。
