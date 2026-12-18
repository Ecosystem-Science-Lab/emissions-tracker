# Coding agents and their usage records

| Agent | Route to the collector | Local files read by `collect` | Setting changed by `setup` |
|---|---|---|---|
| Claude Code, terminal and desktop app | Telemetry, one event per model request | `~/.claude/projects` | `env` block of `~/.claude/settings.json` |
| Gemini CLI | Telemetry, one event per model request | `~/.gemini/tmp` | `telemetry` block of `~/.gemini/settings.json` |
| Codex, CLI and IDE extension | After each turn its notify hook runs `emissions-tracker push` | `~/.codex/sessions`, `~/.codex/archived_sessions` | `notify` in `~/.codex/config.toml` |
| Antigravity CLI (`agy`) | Its status line runs `emissions-tracker statusline`, which records each response; the next push sends it | `~/.emissions-tracker/antigravity.jsonl` | `statusLine` in `~/.gemini/antigravity-cli/settings.json` |

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` set the paths of the Claude Code and Codex folders as they do for the agents themselves. `EMISSIONS_TRACKER_HOME` sets a path to use in place of `~/.emissions-tracker`.

## Settings Written by Setup

**Claude Code**, in the `env` block of `~/.claude/settings.json` (the desktop app reads the same file):

```json
{
  "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
  "OTEL_LOGS_EXPORTER": "otlp",
  "OTEL_EXPORTER_OTLP_PROTOCOL": "http/json",
  "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT": "https://example.org/ai-use/v1/logs",
  "OTEL_EXPORTER_OTLP_HEADERS": "Authorization=Bearer <token>"
}
```

**Gemini CLI**, in `~/.gemini/settings.json`. Gemini adds `/v1/logs` itself, so it gets the base URL. Prompt logging is on by default in Gemini CLI; setup turns it off.

```json
"telemetry": {
  "enabled": true, "target": "local", "otlpEndpoint": "https://example.org/ai-use", "otlpProtocol": "http",
  "otlpHeaders": { "Authorization": "Bearer <token>" }, "logPrompts": false
}
```

**Codex**, at the top of `~/.codex/config.toml`:

```toml
notify = ["<node>", "<install path>/bin/emissions-tracker.mjs", "push", "--quiet", "--recent", "48"]
```

Codex allows one notify command. If one is already set, setup leaves it and tells you; add the push command to your own script.

Setup installs the Codex hook only when the collector answers an empty POST to `/v1/calls` with `accepted` 0. For any other answer (for example 404 from an OpenTelemetry Collector) it leaves Codex out, prints the reason, exits with code 0, and leaves `config.toml` unchanged. Use `--no-check` to install the hook without this check. If an earlier setup installed the hook, setup says that it left the hook unchanged. When the answer was 404, 405, a redirect or a 2xx reply that is not from a collector, so that `push` cannot send to this address, it also tells you to run `emissions-tracker setup --remove --tools codex`. For other answers, such as 401, 403, 503 or no response, the hook may still work, so setup gives no removal command.

**Antigravity**: its `statusLine` command is set to `emissions-tracker statusline`. A status line you had before is kept in `~/.emissions-tracker/config.json`, still shown, and restored by `setup --remove`.

Codex and Antigravity run the command from where emissions-tracker is installed. Run setup again if you move it.

**In each repository**, `emissions-tracker tag --project <name>` writes:

```text
.claude/settings.json   { "env": { "OTEL_RESOURCE_ATTRIBUTES": "project=<name>" } }
.gemini/.env            OTEL_RESOURCE_ATTRIBUTES=project=<name>
```

Gemini CLI reads `.gemini/.env` only in a trusted folder: answer the prompt on first start, or run `/permissions trust`. If `.gitignore` excludes `.env` files, add `!.gemini/.env`; the file contains no secret.

Setup changes only settings files that are plain JSON. If a settings file has comments, setup skips that agent and logs the reason with the line and column of the first comment. It sets up the other agents and saves the token. Make the change for the skipped agent manually. `setup --remove` also skips a file that it cannot read. It also skips an agent whose settings folder it cannot open, for example because of the folder's permissions. It removes the settings from the other agents, names each file that it could not change, keeps the token and collector address in `~/.emissions-tracker/config.json`, and exits with code 1. Correct the file, then run the same command again. A full `setup --remove` also keeps the token and address while a Claude Code or Gemini CLI file outside the settings folders of the run still sends to a saved address. It finds that file in `agent_files` in config.json, and it names the variable (`CLAUDE_CONFIG_DIR` or `HOME`) to set. Setup without `--remove` logs the same error for such an agent and sets up the others.

## Codex and Antigravity Without Telemetry

- **Codex** can export telemetry, but it accepts the setting only from `~/.codex/config.toml` and cannot tag events from a repository, so every event from every project would reach the collector. Its session files contain a per-response record with the response ID and token counts, which the push command reads instead. The collector still parses Codex telemetry (`codex.sse_event`) if you turn it on.
- **Antigravity** has no telemetry export and writes no token counts to disk. Its status line command receives the latest response's token counts on standard input. The recorder appends them when they change, then prints the status line you had before (or a short default). The recorder writes the project folder path with each response. `collect` and `push` count a response only when that folder matches `--match` (or the `match` in the project's `emissions-tracker.json`). Lines recorded before this change have no folder. `collect` and `push` count them for every project, because the status line recorded them only for folders that the machine's pattern matched. The Antigravity desktop app and editor are not covered.

## Counting Conventions

Every row uses one convention: `input` is fresh input (no cache reads or writes) and `output` includes thinking tokens.

- Gemini reports prompt tokens including cached ones, and output without thinking tokens. The readers convert.
- Codex reports input including cached tokens, and output including reasoning tokens. The readers convert.

## Removal of Duplicate Requests

- A row's key is its request or response ID where the agent gives one (Claude Code `requestId`, Codex `response_id`). The same request from telemetry, a push and an AI use file merges into one row, with the largest count per field.
- Claude Code logs one response as several lines that repeat the same usage; they merge by message ID.
- Gemini telemetry has no request ID, and Antigravity reports none. Rows read from Gemini and Codex files are marked `keyless`. In a session that also has telemetry, keyless rows from the first telemetry event onward (allowing one minute of difference) are dropped, so a session where telemetry was switched on halfway is counted once.
- Claude Code shortfall rows (requests in Claude Code's session total but missing from its logs) are dropped when telemetry covers the whole session.

## Tested Agent Versions

Checked with real clients against a local collector and a stand-in model API, December 2026. The captured payloads are in `test/fixtures/ai/`, with account fields removed.

- **Claude Code 2.1.339**: event and attribute names match the captured payload. The telemetry `request_id` equals the log `requestId`, with equal token counts. Telemetry includes requests the logs miss: in a session with one web search, telemetry and Claude Code's own total both gave 3 requests; the log gave 2.
- **Gemini CLI 0.73.0**: it posted JSON to `/v1/logs` with the token and the tag from `.gemini/.env`. Its telemetry and its session recording give the same counts and merge to one record.
- **Codex 0.175.0**: the notify line written by setup ran the push after a turn. Its telemetry, read separately, gave the same counts.
- **Antigravity**: the recorder was tested with sample status line input only.

Not yet verified:

- Antigravity with a real client, including whether `current_usage.input_tokens` leaves out cache reads (the recorder assumes it does, as Claude Code's status line does).
- Claude and Codex desktop apps. They read the same settings files, so they should report the same way.

## Known Gaps

- Only the four coding agents are counted. Chat applications, meeting transcription, image generation and the Antigravity desktop app and editor are not. Enter their use in the other-entries file if you have a figure for it.
- Claude Code logs miss some requests. `collect` recovers them only up to the last session total that Claude Code wrote; telemetry records them all.
- Agents change their formats. When a new version stops being counted, a captured payload or session file is the fastest way to fix it (see CONTRIBUTING.md).
