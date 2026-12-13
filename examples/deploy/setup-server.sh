#!/usr/bin/env bash
# One-time setup of a standalone collector on a Linux server with systemd and Node 20 or later.
# Safe to run again: an existing token is kept.
#
#   sudo PROJECT=my-project bash setup-server.sh
#
# Prints the token at the end. Give it to each person who runs `emissions-ledger setup`.
set -euo pipefail

PROJECT="${PROJECT:?Set PROJECT to the project tag to keep, e.g. PROJECT=my-project}"
STORE_DIR="${STORE_DIR:-/var/lib/emissions-ledger}"
ENV_FILE="${ENV_FILE:-/etc/emissions-ledger/collector.env}"
PORT="${PORT:-4318}"
HERE="$(cd "$(dirname "$0")" && pwd)"

command -v emissions-ledger >/dev/null || npm install -g github:Ecosystem-Science-Lab/emissions-ledger
id emissions-ledger >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin emissions-ledger

mkdir -p "$STORE_DIR" "$(dirname "$ENV_FILE")"
chown emissions-ledger:emissions-ledger "$STORE_DIR"
chmod 750 "$STORE_DIR"

if grep -q '^EMISSIONS_LEDGER_TOKEN=.\+' "$ENV_FILE" 2>/dev/null; then
  echo "Keeping the existing token."
else
  printf 'EMISSIONS_LEDGER_TOKEN=%s\n' "$(openssl rand -hex 32)" > "$ENV_FILE"
fi
sed -i '/^EMISSIONS_LEDGER_STORE=/d; /^EMISSIONS_LEDGER_PROJECT=/d' "$ENV_FILE"
printf 'EMISSIONS_LEDGER_STORE=%s\nEMISSIONS_LEDGER_PROJECT=%s\n' "$STORE_DIR" "$PROJECT" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"
TOKEN="$(sed -n 's/^EMISSIONS_LEDGER_TOKEN=//p' "$ENV_FILE" | head -n 1)"

install -m 644 "$HERE/emissions-ledger.service" /etc/systemd/system/emissions-ledger.service
systemctl daemon-reload
systemctl enable --now emissions-ledger
systemctl restart emissions-ledger

code=000
for _ in $(seq 1 20); do
  code="$(printf 'header = "authorization: Bearer %s"\n' "$TOKEN" | curl -s -o /dev/null -w '%{http_code}' --config - \
    -X POST -H 'content-type: application/json' --data '{"resourceLogs":[]}' "http://127.0.0.1:$PORT/v1/logs" || true)"
  [ "$code" != "000" ] && break
  sleep 1
done
[ "$code" = "200" ] || { echo "The collector answered $code. See: journalctl -u emissions-ledger -e"; exit 1; }

cat <<MSG
The collector is running on 127.0.0.1:$PORT. Put it behind TLS (see nginx.conf), then on each machine run:

  emissions-ledger setup --endpoint https://<your host>/ai-use --match <project folder pattern>

and give this token when asked:

  $TOKEN

Stored events: $STORE_DIR/events.jsonl. Log lines: journalctl -u emissions-ledger | grep emissions-ledger
MSG
