# Verify a package change

Work at the root of the copy under review. Check the branch and local edits
with `git status --short --branch`. Include pending changes in the run. Review
changes to the commands and expected results before you run them.

Use Bash 3.2 or later, Node.js 20 or later, npm, and `timeout` or `gtimeout`
with `-s KILL` support. The tests need a local loopback socket. No package
dependencies, display, login, personal skill or service are necessary. Use only the
sample data and test fixtures. Do not collect real agent records, send data
to a live service, or publish the package.

## Run the checks

From the root, run `scripts/check.sh` once for this revision. It runs
`npm test` once (90 seconds), then runs the CLI and reads the saved report
(10 seconds per process). GitHub allows five minutes per job. The script
starts each command with a clean environment and sets the home, agent
settings, tracker settings and temporary files under a new directory.
It removes that directory on exit. A timeout or missing tool is a failure.

Check the output against the following results. The script must exit 0.

1. The tests pass. The text report begins with `Up to 2026-12-13` and
   includes `Car travel: 202 kg CO2e`. The three trips in
   `examples/data/car.csv` cover 180 + 240 + 95 = 515 miles. The central
   factor in `examples/data/emissions-tracker.json` is 0.393 kg CO2e per
   mile. The product is 202.395 kg CO2e, which rounds to 202 kg CO2e.
2. With `--json`, the CLI exits 0. A separate process opens the requested
   file and reads `name`, `as_of`, `unit` and `totals.car.shown`.
3. With an explicit missing `--config`, the CLI exits 1 and writes
   `Cannot read the project settings file` to standard error. Check that
   the second output path is absent. Omitting `--config` can select defaults.

## Check the changed behavior

Run the affected user command with test inputs. Check its effect from
outside the process. Try an invalid input and check for unwanted writes.
For report changes, or to inspect the sample independently, run this block
in Bash. It prints both exit codes for success and the code for refusal.
Compare the values and the files with the results above.

```bash
(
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
  tmp=$(mktemp -d /tmp/emissions-manual.XXXXXXXX)
  trap 'rm -r "$tmp"' EXIT
  report() {
    env -i PATH="$PATH" HOME="$tmp" TMPDIR="$tmp" \
      EMISSIONS_TRACKER_HOME="$tmp/tracker" CLAUDE_CONFIG_DIR="$tmp/claude" \
      CODEX_HOME="$tmp/codex" "$timer" -s KILL 10 \
      node bin/emissions-tracker.mjs report --today 2026-12-13 "$@"
  }
  config=examples/data/emissions-tracker.json
  report --config "$config"
  echo "Text exit $?"
  report --config "$config" --json "$tmp/report.json"
  echo "JSON exit $?"
  env -i PATH="$PATH" HOME="$tmp" "$timer" -s KILL 10 node -e '
    const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    console.log(r.name, r.as_of, r.unit, r.totals.car.shown)
  ' "$tmp/report.json"
  code=0
  report --config "$tmp/missing.json" --json "$tmp/refused.json" 2>"$tmp/error" || code=$?
  echo "Missing config exit $code"
  cat "$tmp/error"
  ls -A "$tmp"
  test "$code" = 1
  grep -Fq 'Cannot read the project settings file' "$tmp/error"
  test ! -e "$tmp/refused.json"
)
```

Check `git status --short --branch` again. Report the revision, commands,
inputs, expected and observed results, exit codes, file effects and any
limits or skipped checks. Remove personal paths and account details.
For example, a successful sample run can include these observations.

```text
scripts/check.sh exited 0. Tests passed.
Text exited 0. Up to 2026-12-13. Car travel: 202 kg CO2e.
JSON exited 0. Read report.json: Example Lab 2026-12-13 kg CO2e 202.
Missing config exited 1. Stderr: Cannot read the project settings file <tmp>/missing.json
No refused.json. Temporary files removed. Worktree unchanged.
```
