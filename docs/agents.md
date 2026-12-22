# Coding agents and their usage records

| Agent | Route to the collector | Local files read by `collect` | Setting changed by `setup` |
|---|---|---|---|
| Claude Code, terminal and desktop app | Telemetry, one event per model request | `~/.claude/projects` | `env` block of `~/.claude/settings.json` |
| Gemini CLI | Telemetry, one event per model request | `~/.gemini/tmp` | `telemetry` block of `~/.gemini/settings.json` |
| Codex, CLI and IDE extension | After each turn its notify hook runs `emissions-tracker push` | `~/.codex/sessions`, `~/.codex/archived_sessions` | `notify` in `~/.codex/config.toml` |
| Antigravity CLI (`agy`) | Its status line runs `emissions-tracker statusline`, which records each response; the next push sends it. Telemetry that you turn on by hand also works (below) | `~/.emissions-tracker/antigravity.jsonl` | `statusLine` in `~/.gemini/antigravity-cli/settings.json` |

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

## Codex Telemetry and Antigravity Telemetry

- **Codex** can export telemetry, but it accepts the setting only from `~/.codex/config.toml` and cannot tag events from a repository, so every event from every project would reach the collector. Its session files contain a per-response record with the response ID and token counts, which the push command reads instead. The collector still parses Codex telemetry (`codex.sse_event`) if you turn it on.
- **Antigravity** (`agy` 1.6.1) can export OpenTelemetry logs, with one `antigravity.gen_ai.usage` record for each model request. Setup does not turn this on. `agy` has no settings key for environment variables, so the variables would go in a shell profile. A shell profile puts the token in the environment of every program that the shell starts, and a profile is often kept in a synced or public repository. The record also has no project folder, so a machine-wide setting gives every project the same tag. The collector reads the records when you turn them on (next section). Its status line stays as the route that needs no manual step. The status line command receives the latest response's token counts on standard input. The recorder appends them when they change, then prints the status line you had before (or a short default). The recorder writes the project folder path with each response. `collect` and `push` count a response only when that folder matches `--match` (or the `match` in the project's `emissions-tracker.json`). Lines recorded before this change have no folder. `collect` and `push` count them for every project, because the status line recorded them only for folders that the machine's pattern matched. `agy -p` (headless) runs no status line, so only telemetry counts those requests. The Antigravity desktop app and editor are not covered.

## Antigravity Telemetry, Set by Hand

Google does not document these variable names. They come from the `agy` 1.6.1 program and from captured payloads, so a later release can change them. If `agy` ignores them, it sends nothing and the status line keeps counting. If it sends a usage record with other attribute names, the collector leaves the record out and counts it under "left out" in its log line.

Set the variables for one project, for example in a `.envrc` that is not committed (direnv) or in a shell function, before you start `agy`:

```sh
export ANTIGRAVITY_OTEL_ENABLED=true
export ANTIGRAVITY_OTEL_LOGS_EXPORTER=otlp
export ANTIGRAVITY_OTEL_TRACES_EXPORTER=none
export ANTIGRAVITY_OTEL_EXPORTER_OTLP_ENDPOINT=https://example.org/ai-use
export ANTIGRAVITY_OTEL_EXPORTER_OTLP_PROTOCOL=http/json
export ANTIGRAVITY_OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"
export ANTIGRAVITY_OTEL_RESOURCE_ATTRIBUTES=project=my-project
```

- The collector keeps a record only when it has the project tag. Set the tag for each project folder, because the variables apply to every `agy` session that starts from that shell.
- The shared CLI server (`agy server`, "Shared Server" setting) keeps the environment of the session that started it, so a tag set in another terminal does not apply. Use standalone sessions.
- `setup --remove` cannot remove these variables. Delete them yourself when you remove setup, and change the token in them when you change the token. A request with an old token gets the answer 401 on `/v1/logs`.
- The collector keeps only the counts, model, response ID, conversation ID and time of each `antigravity.gen_ai.usage` record. It leaves out a record that lacks the response ID, model, conversation ID, a valid time or any of the five token counts (input, output, cache read, cache creation, thinking), so an incomplete record never hides a status line row. It ignores the other `agy` events.
- `agy` also reads the tag from `OTEL_RESOURCE_ATTRIBUTES`, but that variable also tags other programs that read it from the shell. `emissions-tracker tag` does not tag agy: agy does not read `.gemini/.env`.
- These values were checked with agy 1.6.1 on 2026-12-20 (see Tested Agent Versions).

## Counting Conventions

Every row uses one convention: `input` is fresh input (no cache reads or writes) and `output` includes thinking tokens.

- Gemini reports prompt tokens including cached ones, and output without thinking tokens. The readers convert.
- Codex reports input including cached tokens, and output including reasoning tokens. The readers convert.
- Antigravity telemetry (agy 1.6.1) reports input without cache reads, and output including thinking tokens. This is the package convention, so the collector keeps the counts as sent. It is not the OpenTelemetry GenAI convention, which includes cache reads in input. Whether input includes cache writes is not checked, because no live run had a cache write.

## Removal of Duplicate Requests

- A row's key is its request or response ID where the agent gives one (Claude Code `requestId`, Codex `response_id`). The report counts rows with the same key as one request.
- Gemini CLI and Codex include cache hits in the input total. For each request, the readers keep the original counts in `raw`. The tracker takes the largest value of each original count across copies, then subtracts the cached tokens once. For example, if one copy reports 20,000 input tokens and another says 15,000 of those were cached, the result is 5,000 fresh and 15,000 cached tokens.
- Older rows without `raw` use the largest stored count per field. The tracker combines these rows with the result from the new copies. It cannot recover a missing cache breakdown from older counts alone. Claude Code and Antigravity already report fresh input separately and keep their existing rules.
- Gemini CLI and Codex telemetry have no request ID, so the key is the session, time, model and token total. The total separates two requests that finish in the same millisecond. If a client sent one request twice with different totals, the report would count it twice. No tested version does this.
- Claude Code sends the total of its cache writes with the 5-minute and 1-hour parts. If one copy of a request had only the 5-minute part and another had only the 1-hour part, both without the total, the report would count the larger part instead of the sum. No tested version does this.
- Claude Code logs one response as several lines that repeat the same usage; they merge by message ID.
- Gemini telemetry has no request ID. Antigravity telemetry has one (the response ID), but its status line has none, so the two routes cannot be matched by key. Rows read from Gemini and Codex files and from the Antigravity status line are marked `keyless`. Antigravity telemetry rows merge by response ID, so a batch sent twice, or a collector restart, counts each request once. The status line `conversation_id` equals `gen_ai.conversation.id` (checked with agy 1.6.1), so the rule can match the two routes. In a session that also has telemetry, keyless rows from the first telemetry event to the last (allowing one minute of difference at each end) are dropped. A session where telemetry was switched on or off halfway is counted once: rows before the first and after the last telemetry event are kept. A gap inside that time (telemetry off, then on again) is still dropped. Status line rows that were pushed before keyless marking existed have no flag, so they can count twice when the conversation started before the upgrade and telemetry was turned on by hand part way through.
- Claude Code shortfall rows (requests in Claude Code's session total but missing from its logs) are dropped when telemetry covers the whole session.

## Tested Agent Versions

Checked with real clients against a local collector and a stand-in model API, December 2026. The captured payloads are in `test/fixtures/ai/`, with account fields removed.

- **Claude Code 2.1.339**: event and attribute names match the captured payload. The telemetry `request_id` equals the log `requestId`, with equal token counts. Telemetry includes requests the logs miss: in a session with one web search, telemetry and Claude Code's own total both gave 3 requests; the log gave 2.
- **Gemini CLI 0.73.0**: it posted JSON to `/v1/logs` with the token and the tag from `.gemini/.env`. Its telemetry and its session recording give the same counts and merge to one record.
- **Codex 0.175.0**: the notify line written by setup ran the push after a turn. Its telemetry, read separately, gave the same counts.
- **Antigravity 1.6.1** (2026-12-20, real client, local collector at a path prefix): one prompt with the variables above stored one row with the counts that agy's own JSON output gave. In a cached turn, input_tokens excluded the cache reads. With `--effort high`, output 195 included thinking 192. In an interactive session with the status line set by `--settings`, the status line conversation ID equaled the telemetry conversation ID, and the report counted 4 requests for 4 telemetry rows. `OTEL_RESOURCE_ATTRIBUTES` alone gave the tag; `.gemini/.env` did not. With `ANTIGRAVITY_OTEL_TRACES_EXPORTER=none`, agy sent nothing to `/v1/traces`. No prompt text or token reached the store or the log. The fixture `otlp-antigravity-1.6.1.json` comes from a captured payload; its IDs and its second usage record are made up.

Not yet verified:

- Antigravity: whether telemetry input includes cache writes, and whether the status line `current_usage.input_tokens` leaves out cache reads (the recorder assumes it does).
- Claude and Codex desktop apps. They read the same settings files, so they should report the same way.

## Known Gaps

- Only the four coding agents are counted. Chat applications, meeting transcription, image generation and the Antigravity desktop app and editor are not. Enter their use in the other-entries file if you have a figure for it.
- Claude Code logs miss some requests. `collect` recovers them only up to the last session total that Claude Code wrote; telemetry records them all.
- Agents change their formats. When a new version stops being counted, a captured payload or session file is the fastest way to fix it (see CONTRIBUTING.md).
