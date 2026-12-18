#!/usr/bin/env bash
# One-time setup of a standalone collector on a Linux server with systemd and Node 20 or later.
# Safe to run again: an existing token is kept.
#
#   sudo PROJECT=my-project bash setup-server.sh
#
# Prints the token at the end. Give it to each person who runs `emissions-tracker setup`.
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to the project tag to keep, e.g. PROJECT=my-project}"
STORE_DIR="${STORE_DIR:-/var/lib/emissions-tracker}"
ENV_FILE="${ENV_FILE:-/etc/emissions-tracker/collector.env}"
PORT="${PORT:-4318}"
HERE="$(cd "$(dirname "$0")" && pwd)"

command -v emissions-tracker >/dev/null || npm install -g github:Ecosystem-Science-Lab/emissions-tracker
id emissions-tracker >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin emissions-tracker

mkdir -p "$STORE_DIR" "$(dirname "$ENV_FILE")"
chown emissions-tracker:emissions-tracker "$STORE_DIR"
chmod 750 "$STORE_DIR"

if grep -q '^EMISSIONS_TRACKER_TOKEN=.\+' "$ENV_FILE" 2>/dev/null; then
  echo "Keeping the existing token."
else
  printf 'EMISSIONS_TRACKER_TOKEN=%s\n' "$(openssl rand -hex 32)" > "$ENV_FILE"
fi
sed -i '/^EMISSIONS_TRACKER_STORE=/d; /^EMISSIONS_TRACKER_PROJECT=/d' "$ENV_FILE"
printf 'EMISSIONS_TRACKER_STORE=%s\nEMISSIONS_TRACKER_PROJECT=%s\n' "$STORE_DIR" "$PROJECT" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"
TOKEN="$(sed -n 's/^EMISSIONS_TRACKER_TOKEN=//p' "$ENV_FILE" | head -n 1)"

install -m 644 "$HERE/emissions-tracker.service" /etc/systemd/system/emissions-tracker.service
systemctl daemon-reload
systemctl enable --now emissions-tracker
systemctl restart emissions-tracker

code=000
for _ in $(seq 1 20); do
  rc=0
  code="$(printf 'header = "authorization: Bearer %s"\n' "$TOKEN" | curl -s -o /dev/null -w '%{http_code}' --max-time 15 --config - \
    -X POST -H 'content-type: application/json' --data '{"resourceLogs":[]}' "http://127.0.0.1:$PORT/v1/logs")" || rc=$?
  [ "$rc" = 28 ] && { echo "The collector did not answer within 15 seconds. See: journalctl -u emissions-tracker -e"; exit 1; }
  [ "$rc" != 0 ] && [ "$rc" != 7 ] && { echo "The collector check failed with curl exit code $rc. See: journalctl -u emissions-tracker -e"; exit 1; }
  [ "$code" != "000" ] && break
  sleep 1
done
[ "$code" = "000" ] && { echo "The collector did not answer after 20 tries. See: journalctl -u emissions-tracker -e"; exit 1; }
[ "$code" = "200" ] || { echo "The collector answered $code. See: journalctl -u emissions-tracker -e"; exit 1; }

cat <<MSG
The collector is running on 127.0.0.1:$PORT. Put it behind TLS (see nginx.conf), then on each machine run:

  emissions-tracker setup --endpoint https://<your host>/ai-use --match <project folder pattern>

and give this token when asked:

  $TOKEN

Stored events: $STORE_DIR/events.jsonl. Log lines: journalctl -u emissions-tracker | grep emissions-tracker
MSG
