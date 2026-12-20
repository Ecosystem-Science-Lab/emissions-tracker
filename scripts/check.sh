#!/bin/bash
# Run from the package root. Keep the tests and each report in a timed process group.
set -eu

timer=
for candidate in timeout gtimeout; do
  if env -i PATH="$PATH" "$candidate" -s KILL 1 true 2>/dev/null; then
    timer=$candidate
    break
  fi
done
if [[ -z "$timer" ]]; then
  echo "The checks need timeout or gtimeout with -s KILL support." >&2
  exit 1
fi
work=$(mktemp -d /tmp/emissions-check.XXXXXXXX)
trap 'rm -r "$work"' EXIT
mkdir "$work/home" "$work/tmp"

run() {
  local seconds=$1
  shift
  env -i PATH="$PATH" HOME="$work/home" TMPDIR="$work/tmp" npm_config_offline=true npm_config_update_notifier=false \
    EMISSIONS_TRACKER_HOME="$work/home/.emissions-tracker" \
    CLAUDE_CONFIG_DIR="$work/home/.claude" CODEX_HOME="$work/home/.codex" \
    "$timer" -s KILL "$seconds" "$@"
}

failed=0
fail() {
  echo "FAIL: $*" >&2
  failed=1
}

run 90 npm test || fail "npm test exited $?"

report=(node bin/emissions-tracker.mjs report --today 2026-12-13 --config)
config=examples/data/emissions-tracker.json
# car.csv has 180 + 240 + 95 miles. At 0.393 kg CO2e/mile, 202.395 displays as 202.
if run 10 "${report[@]}" "$config" >"$work/text"; then
  cat "$work/text"
  grep -Fxq 'Up to 2026-12-13' "$work/text" || fail "wrong report date"
  grep -Eq '^  Car travel: 202 kg CO2e( |$)' "$work/text" || fail "expected Car travel: 202 kg CO2e"
else
  fail "text report exited $?"
fi

if run 10 "${report[@]}" "$config" --json "$work/report.json"; then
  run 10 node - "$work/report.json" <<'NODE' || fail "invalid saved report"
const { readFileSync } = require("node:fs");
const r = JSON.parse(readFileSync(process.argv[2], "utf8"));
const car = r.totals.car.shown;
console.log("Saved report:", r.name, r.as_of, "Car travel:", car, r.unit);
if (r.name !== "Example Lab" || r.as_of !== "2026-12-13" || r.unit !== "kg CO2e" || car !== 202) {
  process.exitCode = 1;
}
NODE
else
  fail "JSON report exited $?"
fi

code=0
run 10 "${report[@]}" "$work/missing.json" --json "$work/refused.json" 2>"$work/error" || code=$?
cat "$work/error" >&2
[[ $code == 1 ]] || fail "missing config exited $code, expected 1"
grep -Fq 'Cannot read the project settings file' "$work/error" || fail "missing settings error on stderr"
if [[ -e "$work/refused.json" || -L "$work/refused.json" ]]; then
  fail "missing config created refused.json"
else
  echo "Missing config: exit $code, no refused.json"
fi

exit "$failed"
