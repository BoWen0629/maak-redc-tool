# 服务器部署说明（腾讯云 111.230.146.51）

## 当前生产拓扑

- 云主机：腾讯云 Ubuntu 24.04.4 LTS，4 核 4GB，IPv4 `111.230.146.51`
- 由于备案未通过、暂时没有可用域名，主站直接以 `http://111.230.146.51/` 对外（无 HTTPS）

| 组件 | 说明 |
| --- | --- |
| `helpdesk.service` | Node 24（`/opt/node/bin/node src/server.js`），`WorkingDirectory=/home/ubuntu/helpdesk`，监听 `127.0.0.1:8788`，读取 `/home/ubuntu/helpdesk/.env`，`Restart=always` |
| nginx `:80` | `deploy/nginx-helpdesk.conf`（`/etc/nginx/sites-enabled/helpdesk.conf`）反代到 `http://127.0.0.1:8788`，`server_name 111-230-146-51.sslip.io` |
| nginx `127.0.0.1:9098` | 反代到 `https://127.0.0.1:9099`，作为 CrossDesk 信令的本地 TLS 入口 |
| `helpdesk-tunnel.service` | localhost.run 免费隧道：`ssh -R 80:127.0.0.1:9098 nokey@localhost.run`，为浏览器提供 `wss://` 信令入口 |
| `helpdesk-signal-sync.timer` | 每 60s 把 `.env` 的 `CROSSDESK_SIGNALING_URL` 同步为隧道最新域名，域名变化时自动重启 helpdesk（见 `deploy/helpdesk-signal-sync.*`） |
| `crossdesk_server` `:9099` | root 手动启动的进程（`./crossdesk-server/crossdesk_server 9099`），**未纳入 systemd**；coturn 监听 `10.1.4.5:3478/5349` |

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

- **信令域名轮换**：localhost.run 免费档每次重连、以及定期都会换域名，且带宽呈 burst 限制（约 60–80 秒）。`helpdesk-signal-sync.timer` 会自动跟随，但隧道重连期间远程控制会短暂不可用。长期方案：备案通过后用自有域名 + HTTPS，或开放 443 后用 `sslip.io` 域名 + Let's Encrypt 证书自建 wss。
- 443 端口当前未在安全组开放，因此无法直接上 HTTPS。
- 服务器目录不是 git 仓库：如需 `git pull` 式更新，需先把 `deploy/.ssh/helpdesk_deploy.pub` 加入 GitHub 仓库 Deploy keys（无需写权限），再在该目录 `git init` 并指向仓库。
- 服务器上还有未纳入仓库的 `/home/ubuntu/{deploy-linux,setup-tunnel,update-base,clean-test}.sh`，以及未被引用的 `src/customer-auth.js`（146 行死代码），确认后可删除。
