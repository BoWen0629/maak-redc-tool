# 无公网域名时的临时隧道（可选）

正常交付时应该给客户配置**自己的域名 + HTTPS**，并把
`CROSSDESK_SIGNALING_URL` 指向客户自建 CrossDesk 的稳定 `wss://` 地址。

只有当客户暂时没有域名、又需要从外网访问时，才考虑用 localhost.run 免费隧道：

```bash
# 1) 隧道（把 80 换成 nginx 实际监听端口）
sed 's/{{REMOTE_PORT}}/80/' helpdesk-tunnel.service.tmpl > /etc/systemd/system/helpdesk-tunnel.service
systemctl daemon-reload && systemctl enable --now helpdesk-tunnel

# 2) 自动跟随隧道域名（可选）
install -m 755 helpdesk-signal-sync.sh /usr/local/bin/
install -m 644 helpdesk-signal-sync.service helpdesk-signal-sync.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now helpdesk-signal-sync.timer
```

注意：

- 免费档域名会轮换、带宽是 burst 限制，只够信令；远程画面走 WebRTC（coturn/UDP），不经隧道。
- 用自己的 systemd 路径时，通过 `HELPDESK_ENV_FILE` / `HELPDESK_TUNNEL_UNIT` /
  `HELPDESK_SERVICE` / `HELPDESK_HEALTH_URL` 覆盖脚本默认值。
