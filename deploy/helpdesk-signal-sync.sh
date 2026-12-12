#!/bin/bash
# 把 helpdesk .env 中的 CROSSDESK_SIGNALING_URL 同步为 localhost.run 隧道当前域名。
#
# 背景：localhost.run 免费档在隧道重连/定期轮换时会更换公网域名，
# 若不更新 CROSSDESK_SIGNALING_URL，浏览器端远程控制信令会静默失败。
#
# 安装（Ubuntu，root）：
#   install -m 755 helpdesk-signal-sync.sh /usr/local/bin/helpdesk-signal-sync.sh
#   install -m 644 helpdesk-signal-sync.service /etc/systemd/system/
#   install -m 644 helpdesk-signal-sync.timer   /etc/systemd/system/
#   systemctl daemon-reload && systemctl enable --now helpdesk-signal-sync.timer
set -uo pipefail

ENV_FILE=/home/ubuntu/helpdesk/.env

DOMAIN=$(journalctl -u helpdesk-tunnel.service --no-pager -o cat 2>/dev/null \
  | grep -oE 'https://[a-z0-9]+\.app\.lhr\.life' | tail -1 || true)
if [ -z "$DOMAIN" ]; then
  echo "no tunnel domain found; nothing to do"
  exit 0
fi

NEW="wss://${DOMAIN#https://}"
CUR=$(sed -n 's/^CROSSDESK_SIGNALING_URL=//p' "$ENV_FILE" | tail -1)
if [ "$CUR" = "$NEW" ]; then
  exit 0
fi

echo "signaling url changed: $CUR -> $NEW"
sed -i "s|^CROSSDESK_SIGNALING_URL=.*|CROSSDESK_SIGNALING_URL=$NEW|" "$ENV_FILE"
systemctl restart helpdesk.service
sleep 2
curl -fsS http://127.0.0.1:8788/healthz >/dev/null && echo "helpdesk restarted ok"
