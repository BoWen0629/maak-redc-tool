# 试用实例 / AI 自动化部署

> 如果要把「部署 → 自检 → 输出测试账号密码」整件事直接交给 AI 代理，请给它单文件版手册：[docs/AI-TRIAL-HANDBOOK.md](AI-TRIAL-HANDBOOK.md)。本文是技术细节与参数说明。

给客户开一套试用环境的目的是：对方不需要自备服务器，先在你这台机器上跑一套独立实例，用真实 CrossDesk 远程协助验证。这个文件说明怎么用一条命令创建、怎么让 AI 代理自动调用，以及这台服务器上的网络限制。

脚本：`scripts/trial-instance.mjs`（不依赖第三方包，Node 24 即可运行；需要 root + nginx + systemd）。

## 1. 一条命令

```bash
sudo node scripts/trial-instance.mjs --name acme --json
```

默认行为（无域名时）：

- 实例目录 `/opt/helpdesk-acme`（独立代码副本、独立 `data/helpdesk.db`、独立 `.env`）
- 端口从 `8790` 起自动挑空闲端口
- 独立 systemd 服务 `helpdesk-acme.service`、独立 nginx 站点
- 随机 `CREDENTIALS_KEY`、随机管理员密码，`NODE_ENV=production`、`MOCK_REMOTE=0`
- 对外地址 `http://<本机公网IP>/t/acme/`（**子路径模式**，见第 3 节）
- 输出 JSON：

```json
{
  "ok": true,
  "action": "create",
  "name": "acme",
  "url": "http://111.230.146.51/t/acme",
  "healthz": "http://111.230.146.51/t/acme/healthz",
  "admin": { "username": "admin", "password": "……" },
  "port": 8790,
  "pathPrefix": "/t/acme",
  "service": "helpdesk-acme",
  "commands": { "logs": "journalctl -u helpdesk-acme -f", "destroy": "…" }
}
```

把 `url` 和 `admin` 发给客户即可开始试用。

## 2. 常用参数

| 参数 | 说明 |
| --- | --- |
| `--name <a-z0-9->` | 实例名，同时用于目录/服务名/子路径（必填） |
| `--path /t/acme` | 显式指定子路径前缀；不给则自动 `/t/<name>` |
| `--domain trial.example.com` | 改用**域名模式**（需要域名已备案并解析到本机，见第 3 节） |
| `--host 203.0.113.10` | 对外主机名/IP；云服务器探测不到公网 IP 时用它（结果里 `url` 会用这个地址） |
| `--port 8790` | 指定端口（默认自动挑） |
| `--admin-user` / `--admin-password` | 管理员账号/密码（默认 `admin` + 随机） |
| `--signaling wss://…` | CrossDesk 信令地址，默认官方公共地址 |
| `--tls` | 域名模式下用 certbot 申请证书（失败自动保留 HTTP） |
| `--force` | 同名实例已存在时重建（**会删除该实例的数据**） |
| `--destroy` | 删除实例：停服务、删站点、删目录 |
| `--json` | 机器可读输出（AI 调用时始终加） |
| `--print` | 只打印将要生成的文件，不执行（可在任意系统上预览） |

`--print` 示例（本地预览，不需要 root）：

```bash
node scripts/trial-instance.mjs --name acme --print
```

## 3. 网络限制（重要）

这台服务器（腾讯云、未备案域名）实测：

- `http://<IP>:8790` 从外网访问返回 `502 错误的网关` —— **只有 80 端口对外可达**；
- 用 `*.sslip.io` 之类的未备案域名访问返回 `566 Waf Forbid` —— 80 端口对 Host 有校验，未备案域名被拦截；
- `http://<IP>/...`（Host 为 IP）正常。

因此：

1. **默认用子路径模式**：`http://111.230.146.51/t/acme/`，Host 是 IP，不触发 WAF。应用已经支持 `BASE_PATH`：nginx 用 `location /t/acme/ { proxy_pass http://127.0.0.1:8790/; }` 去掉前缀，应用按前缀生成链接、重定向和 Cookie。
2. 域名模式（`--domain` + `--tls`）要等域名备案通过后才有意义；备案后把 DNS 指向本机，`--domain` 模式会生成 80/443 站点并可选 certbot。
3. 如果给客户正式交付，建议对方用自己的服务器 + 自己的域名（见 `docs/DELIVERY.md`），而不是长期挂在这台试用机上。

## 4. 给 AI 代理的调用约定

```text
约束：
1. 只允许执行 `sudo node scripts/trial-instance.mjs ...`，不要手动改 nginx/systemd。
2. 每次都加 --json，按返回的 ok 判断成败；失败时把 error 原文回给用户。
3. 命名只用小写字母/数字/连字符，2-24 位。
4. 不要对别人的实例用 --force；--destroy 只用于清理自己刚建的实例。
5. 实例建好后必须验证 healthz 返回 {"ok":true}，再把 url 与 admin 交给用户。
```

典型对话：

- “给 acme 公司开一个试用环境” → `sudo node scripts/trial-instance.mjs --name acme --json`
- “把 acme 的试用环境删掉” → `sudo node scripts/trial-instance.mjs --name acme --destroy --json`
- “acme 的实例打不开了” → `journalctl -u helpdesk-acme -n 50 --no-pager`，再检查 `curl -fsS http://127.0.0.1:8790/healthz`

## 5. 隔离与安全

- 每个实例独立数据库、独立 `CREDENTIALS_KEY`（旧请求的凭据互不可解）、独立管理员密码；
- 实例以 `--run-user`（默认 `ubuntu`）运行，systemd 单元带 `ProtectSystem=strict`、`ProtectHome=true`，只有 `data/` 可写；
- 不要在试用实例上放真实客户数据；`--force` 重建和 `--destroy` 都会删数据；
- 试用结束后用 `--destroy` 清理，避免残留服务与端口。

## 6. 失败排查

| 现象 | 处理 |
| --- | --- |
| `需要 root 权限` | 用 `sudo` 运行 |
| `端口 8790 已被占用` | 不传 `--port` 让脚本自动挑，或先查 `ss -ltnp` |
| `服务启动失败，健康检查未通过` | 看输出里的最近日志；常见是 `.env` 路径/权限或 Node 版本 |
| 外网 404/502 | 确认走的是 `http://<IP>/t/<name>/`，而不是带端口的地址 |
| 页面样式/接口 404 | 说明 `BASE_PATH` 与 nginx 前缀不一致，检查 `.env` 的 `BASE_URL` 与站点 `location` |
