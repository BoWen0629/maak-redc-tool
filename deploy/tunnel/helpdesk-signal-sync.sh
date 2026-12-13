#!/usr/bin/env bash
# Optional helper for deployments WITHOUT a public domain.
#
# localhost.run rotates the public hostname whenever the tunnel reconnects and
# periodically even while connected. The browser-side CrossDesk client receives
# the signaling URL from the server, so a stale value makes remote control fail
# silently. This script reads the current hostname from the tunnel unit's log
# and updates CROSSDESK_SIGNALING_URL, then restarts the helpdesk service.
#
# With a real domain point CROSSDESK_SIGNALING_URL at your stable wss:// endpoint
# and do not install this helper.
#
# Environment overrides:
#   HELPDESK_ENV_FILE      env file of the app         (default /opt/helpdesk/.env)
#   HELPDESK_TUNNEL_UNIT   systemd unit of the tunnel  (default helpdesk-tunnel.service)
#   HELPDESK_SERVICE       systemd unit of the app     (default helpdesk.service)
#   HELPDESK_HEALTH_URL    local health endpoint       (default http://127.0.0.1:8787/healthz)
set -uo pipefail

ENV_FILE="${HELPDESK_ENV_FILE:-/opt/helpdesk/.env}"
TUNNEL_UNIT="${HELPDESK_TUNNEL_UNIT:-helpdesk-tunnel.service}"
APP_SERVICE="${HELPDESK_SERVICE:-helpdesk.service}"
HEALTH_URL="${HELPDESK_HEALTH_URL:-http://127.0.0.1:8787/healthz}"

if [ ! -f "$ENV_FILE" ]; then
  echo "env file not found: $ENV_FILE" >&2
  exit 1
fi

DOMAIN=$(journalctl -u "$TUNNEL_UNIT" --no-pager -o cat 2>/dev/null \
  | grep -oE 'https://[a-z0-9]+\.app\.lhr\.life' | tail -1 || true)
if [ -z "$DOMAIN" ]; then
  echo "no tunnel domain found in $TUNNEL_UNIT; nothing to do"
  exit 0
fi

NEW="wss://${DOMAIN#https://}"
CUR=$(sed -n 's/^CROSSDESK_SIGNALING_URL=//p' "$ENV_FILE" | tail -1)
if [ "$CUR" = "$NEW" ]; then
  exit 0
fi

echo "signaling url changed: $CUR -> $NEW"
sed -i "s|^CROSSDESK_SIGNALING_URL=.*|CROSSDESK_SIGNALING_URL=$NEW|" "$ENV_FILE"
systemctl restart "$APP_SERVICE"
sleep 2
curl -fsS "$HEALTH_URL" >/dev/null && echo "helpdesk restarted ok"
