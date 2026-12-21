# Choosing and running a collector

A collector is a web service that receives AI use records from several machines and keeps them in one store. You need one only if more than one person or machine records AI use, or if you want counts to arrive as they happen. Travel and other entries never go through a collector: they are in data files that you edit.

## Four Setups

| Setup | Program that you run | Suits |
|---|---|---|
| A. No collector | `emissions-tracker collect` on each machine, then commit the AI use file | One person, or a few people who commit to the same repository |
| B. Inside your web app | Add the request handler to an app you already run (Next.js example included) | Teams with a website on a server they control |
| C. Standalone service | `emissions-tracker serve` behind a TLS proxy | Teams without a web app, or who want the collector apart from it |
| D. Your own OpenTelemetry Collector | Export to files with the OpenTelemetry Collector, then read them | Organizations that already run OpenTelemetry |

SelvaFlux uses setup B: the handler runs inside its Next.js site, and the public emissions page reads the store and the committed data files.

## A. No Collector

```bash
emissions-tracker collect --match my-project --label my-laptop
git add data/ai-use && git commit -m "Update AI use records"
```

Each machine writes its own file, `data/ai-use/requests/<label>.jsonl`, so two people never edit the same file. A request already in any file is not added again. Run it at least monthly: Claude Code and Gemini CLI delete session files after 30 days by default (Codex keeps them).

Requests that this setup can miss: Claude Code does not log every request (for example the small-model requests behind a web search). The collector recovers them from Claude Code's own session totals, but only up to the last total it wrote. Telemetry (setups B to D) records every request.

## B. Inside Your Web App

The handler takes a standard `Request` and returns a standard `Response`, so it runs in any JavaScript server that uses them: Next.js route handlers, Remix, SvelteKit, Hono, Deno, Bun.

```js
import { createCollector, fileStore } from "emissions-tracker/collector";

const collector = createCollector({
  token: process.env.EMISSIONS_TRACKER_TOKEN,     // shared secret
  store: fileStore("/var/lib/emissions-tracker"), // outside the deployed checkout
  project: "my-project",                         // tag that a telemetry session must have
});

// Route every POST under your base path to it:
export const POST = (req) => collector.handle(req);
```

`createCollector` removes spaces and line breaks around `token`. It throws when the token still has a line break, a tab, another control character, or a character above U+00FF (a request header can hold only Latin-1 characters, so a euro sign or an emoji cannot be sent). `pushCalls` refuses such a token too, and its errors never show the token. Give `pushCalls` a `signal` (for example `AbortSignal.timeout(60_000)`) to stop a send that has no answer.

`collector.handle` routes by the end of the path (`/v1/logs`, `/v1/calls`, `/v1/metrics`, `/v1/traces`), so the collector can use any URL prefix. The base URL you give to `emissions-tracker setup` is that prefix, for example `https://example.org/api/ai-use`. `setup` accepts a base URL, or an address that ends in one `/v1/logs` or `/v1/calls`, and saves the base: `https://example.org/api/ai-use/v1/logs/` and `https://example.org/api/ai-use//` both become `https://example.org/api/ai-use`. `setup` refuses a slash before the suffix (`https://example.org/api/ai-use//v1/logs`) with the message "Not a collector URL. Remove the slash before /v1/logs or /v1/calls, or give the base URL, for example https://example.org/ai-use." `push` and the hook still send such an address to `//v1/calls` as written (final slashes and one `/v1/logs` or `/v1/calls` suffix are removed first). The spelling of the base is kept (host case, port, path case, slashes inside the path). `setup` refuses, with exit code 1 and no change to any file, an address with a query or fragment, an address with a user name or password (any spelling that the URL parser reads as user info counts, for example `https:\\user:pw@host`; the message is "Not a collector URL. A collector URL has no user name or password. Give the address without them, and give the collector token to setup with --token or in EMISSIONS_TRACKER_TOKEN."; `push` and the hook refuse it too), an address with more than one `/v1/logs` or `/v1/calls` suffix (such as `/v1/logs/v1/logs`), and an address that is not a valid HTTP or HTTPS URL (such as `http://[bad` or one with a bad port). `--no-check` and `--force` do not skip this check. A collector whose own base ends in `/v1/logs` or `/v1/calls` is not supported. The error messages do not repeat the address, because it can hold a credential.

A full Next.js example is in [examples/nextjs/](../examples/nextjs/). Set up a store and a request size limit on the server:

- **Store that keeps its records through a deploy.** Keep the directory outside the checkout that a deploy replaces, and include it in backups.
- **4 MB request limit** on the collector path in any proxy in front of the app. A Claude Code batch can reach about 1 MB.

To keep the calls somewhere other than a file (a database, object storage), pass any object with `append(calls)` and `read()` as the store; see `src/collector/store.mjs`. Serverless platforms without a persistent disk need such a store.

## C. Standalone Service

```bash
export EMISSIONS_TRACKER_TOKEN="$(openssl rand -hex 32)"
emissions-tracker serve --store /var/lib/emissions-tracker --project my-project --port 4318
```

`serve` removes spaces and line breaks around the token, and refuses a token that still has a line break, a tab, another control character or a character above U+00FF. It listens on 127.0.0.1 by default. Put it behind a proxy with TLS: agents send the token in a header, so never expose the collector over plain HTTP. [examples/deploy/](../examples/deploy/) has a systemd unit, an nginx block, and `setup-server.sh`, which installs both, creates the token and checks that the collector answers. Each check request has a time limit of 15 seconds.

With `--report` and a project settings file in the working directory, it also serves `GET /report` (HTML) and `GET /report.json` (the public figures) from the store and the data files.

## D. Your Own OpenTelemetry Collector

Claude Code and Gemini CLI send telemetry with standard OTLP over HTTP. If you already run the OpenTelemetry Collector, add a `file` exporter for logs in the JSON format and set up these two agents to send telemetry to it. Then convert the files with the library:

```js
import { otlpToCalls } from "emissions-tracker";
const { calls } = otlpToCalls(JSON.parse(line), { project: "my-project" });
```

Write the calls as JSONL to the `requests` folder of the AI use directory, and the report reads them with the other AI use files. Keep the agents on `http/json`: the parser does not read protobuf. Codex and Antigravity records do not reach the OpenTelemetry Collector by setup: Antigravity telemetry is off until you turn it on by hand, and then it takes its project tag from the `ANTIGRAVITY_OTEL_RESOURCE_ATTRIBUTES` or `OTEL_RESOURCE_ATTRIBUTES` variable and not from a repository, Codex telemetry cannot take the project tag from a repository ([agents.md](agents.md)), and `emissions-tracker push` sends to `/v1/calls`, which only the emissions-tracker collector has. Each person who uses them runs `emissions-tracker collect --tools codex,antigravity` and commits the AI use file, as in setup A. Leave `codex` out of `--tools` when you run `setup` against the OpenTelemetry Collector, because its hook runs `push`.

## Connecting Machines

In setup D, leave `codex` out of `--tools` and use the check in setup D of [INTEGRATE.md](../INTEGRATE.md). If `codex` is selected or found anyway, `setup` sends an empty POST (`{"calls":[]}`) to `<base>/v1/calls` after the token check. When the collector does not answer with `accepted` 0 (an OpenTelemetry Collector answers 404), `setup` skips Codex, prints the reason, leaves `config.toml` unchanged, and still sets up the other agents. Run `emissions-tracker collect --tools codex` in the repository and commit the AI use file, as in setup A. With `--no-check`, setup sends neither request and writes the Codex hook, unless the Codex file already has another notify command.

Once a collector answers, each person runs, once per machine:

```bash
emissions-tracker setup --endpoint https://example.org/ai-use --match my-project
```

It checks the token against the collector before it changes anything. `setup` refuses a token that has a space, a line break, another control character or a character above U+00FF, before it sends anything or changes any file. Each check waits 15 seconds for an answer, and `--send-timeout <seconds>` (1 to 80) changes this. At the prompt, some Node versions end the answer at U+2028 or U+2029 as at a line break, and `setup` then uses only the text before it. Other Node versions keep the character in the answer, and `setup` refuses the token. In both cases the terminal does not show the token. A collector token cannot contain these characters, so check the text that you paste. When `setup` asks for the token in a terminal, it does not show the characters that you type. With piped input it reads the token as before. If you paste the address and the token together at the address prompt, or if standard output and standard error both go to files, the terminal shows the token. It sets up each agent it finds, backs up each agent settings file first, and keeps the token in `~/.emissions-tracker/config.json` (readable by the owner only). `--tools claude,gemini` limits it; `--remove` takes everything out again. With `--tools`, it takes out only those agents and keeps the saved token and address for the others. `--remove` also matches the address as earlier versions wrote it: the `--endpoint` you give, and every saved address exactly as saved. An `--endpoint` that names a saved address means that address as saved, and its `/v1/logs` is not removed first. An earlier version could save `https://example.org/ai-use/` next to `https://example.org/ai-use//v1/logs` in the Claude Code settings, and `--remove` removes both. `setup` itself never rewrites a setting of an earlier version. When the saved address is in a form that `setup` no longer writes (for example `https://example.org/ai-use/` or one that ends in `/v1/logs`), `setup` stops, changes nothing, and tells you to run `emissions-tracker setup --remove` first and then `setup` again. `setup` matches agent settings only against the saved `endpoint`. When no address is saved, the command that `--remove` prints for a Claude Code or Gemini CLI setting removes exactly the value it names. A saved address with a query or fragment is still refused, and `--remove` then changes no file. A full removal deletes the saved token only when no Claude Code or Gemini CLI settings file still sends to a saved address. It reads the files in the folders of this run and each file that `setup` recorded in `agent_files`. When a file still sends, it leaves config.json as it is, exits with code 0, and names the file and the command that removes its settings. Otherwise it moves the saved address to `removed_endpoint`, so a second `--remove` still finds the settings. `--remove` does not remove settings at a `removed_endpoint` with a query or fragment. A full removal deletes such a `removed_endpoint` when no settings file still sends to it. `setup` keeps an earlier address in `removed_endpoint` while a settings file in the folders of the run, or one in `agent_files`, still sends to it or cannot be read, and says so. One address names one collector. `--remove` therefore takes a value at a saved address as its own, also a value that another program wrote there with another token. The check compares addresses only: when you change the address in an agent file by hand and keep the token, a full removal deletes the saved token. `agent_files` keeps each path as setup used it, so after a symbolic link in that path is moved to another folder, a removal reads the new folder. An address with a dot segment after `/v1/logs` (for example `https://example.org/ai/v1/logs/.`) can be missed by `--remove --endpoint`. The next `setup` deletes a `removed_endpoint` with a user name or password that an earlier version kept, so remove the settings that still send to it by hand. If `--remove` cannot change a settings file (for example a file with comments), it changes the others, keeps the saved token and address, names that file, and exits with code 1. Without a saved address, `--remove` leaves a Claude Code or Gemini CLI setting alone and prints the address it sends to, without its user name, password, query and fragment. For an address with a query or fragment it prints no command. For an address with a user name or password it prints no command either: edit the telemetry settings in that file. `setup --remove --endpoint` with the full address of such a setting from an earlier version still removes it. A full removal never keeps an address with a user name or password as `removed_endpoint`, and it deletes one that an earlier version kept. Otherwise, run the complete command that it prints to take it out (copy the whole line: the address in it can differ from the address that it names, it is quoted for a POSIX shell, and `--tools` names the one tool whose setting it removes). Backup copies of the Claude Code and Gemini CLI settings are written with the value of the token header (`OTEL_EXPORTER_OTLP_HEADERS`, `telemetry.otlpHeaders`) replaced by `<removed>`, whatever address the file names, and a telemetry address that has a user name, password, query or fragment is written in the copy as its scheme, host, port and path only. When `--force` replaces such an address, `setup` prints a line that says so. When `--endpoint` is given to `--remove` and the saved address (or `removed_endpoint`) has a user name or password, `--remove` leaves config.json as it is and says so, because removal finds the settings from the saved address. Run `--remove` with no `--endpoint` then. In a backup copy, a value that is not text under `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` or `telemetry.otlpEndpoint` is written as `<removed>`. `setup` does not write other keys (such as `OTEL_EXPORTER_OTLP_ENDPOINT`), so a backup copy shows them as you wrote them. The copy has mode 600, like the file it copies. When `--force` replaces the header of another service, `setup` prints a line, because the earlier value is then in no file. A backup copy from an earlier version of this package (a file name ending in `.bak-<time>`) can contain the token or a password that was in the collector address, so delete those files after a token change or a removal. `setup` and `--remove` treat two addresses as the same collector when they differ only in the case of the scheme or host, a default port, a final slash, or surrounding spaces. Any other spelling that the URL standard reads as the same URL also counts, for example a dot segment or a backslash. These still make two collectors: another path case, a query, another scheme, another host, another port, and a different `/v1/logs` suffix. [agents.md](agents.md) lists every setting it writes.

Then, in each repository to be counted, once:

```bash
emissions-tracker tag --project my-project
git add .claude/settings.json .gemini/.env && git commit -m "Tag AI use for emissions-tracker"
```

**Purpose of each step.** Claude Code and Codex accept the telemetry switch, exporter and endpoint only from user-level settings, so a repository cannot turn telemetry on by itself. Claude Code and Gemini CLI can take a tag from the repository. Together, every Claude Code and Gemini CLI session on a set-up machine sends its events to the collector, and the collector keeps only model-request events that include the tag. Events from other projects are dropped on arrival and never written to disk. Codex and Antigravity send nothing from other projects: their commands filter by path on the machine.

To keep every session from a machine instead (for a collector that serves one person or one organization), start the collector with `--project "*"`.

**Check it.** Start a new session in a tagged repository and send one prompt. The collector logs `[emissions-tracker] telemetry: stored 1, left out 0`. `left out` counts model requests without the tag.

## Cloud Sessions

Cloud coding sessions start from a fresh container without the settings `setup` writes. A Stop hook committed in the repository records them instead, by sending to the collector or by writing an AI use file. See [cloud.md](cloud.md).

## Collector Reference

| Route | Body | Answer |
|---|---|---|
| `POST <base>/v1/logs` | OTLP/HTTP JSON logs | `{"partialSuccess":{}}` |
| `POST <base>/v1/calls` | `{"calls": [AI use rows]}`, at most 5,000 | `{"received", "accepted", "stored", "refused"}` |
| `POST <base>/v1/metrics`, `/v1/traces` | OTLP/HTTP metrics or traces | `{"partialSuccess":{}}`, nothing kept |

Each of `/v1/logs`, `/v1/calls`, `/v1/metrics` and `/v1/traces` needs `Authorization: Bearer <token>`. `/v1/logs` and `/v1/calls` also need a JSON content type. `/v1/metrics` and `/v1/traces` keep nothing: with the correct token they answer `{"partialSuccess":{}}`. An agent that sends logs, metrics and traces must send the token with each of them. Status codes on these four routes: 401 wrong or missing token, 503 no token or store configured. Status codes on `/v1/logs` and `/v1/calls`: 413 body over 4 MB, 415 not JSON (set the exporter protocol to `http/json`). `serve` also answers 413 to a body over 4 MB on `/v1/metrics` and `/v1/traces`, before it checks the token.

On `/v1/calls`, `accepted` is lower than `received` when the collector refuses rows, for example rows of a tool that is not built in and was not named with `--tools`. `refused` lists the positions in `calls` of the refused rows. `push` records the accepted rows as sent, prints how many rows the collector refused, and sends the refused rows again on its next run. A reply with no `accepted` number (a login page, for example) is an error, and `push` records nothing from that batch. A reply with `accepted` but no `refused` list (an earlier collector version) leads `push` to record no row of that batch. A redirect is also an error: `push` and `setup` do not follow redirects, because that would send the token again. Give the final address.
