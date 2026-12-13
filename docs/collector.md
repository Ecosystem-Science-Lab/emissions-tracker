**Choosing and running a collector**

A collector is a web address that receives AI use from several machines and keeps it in one store. You need one only if more than one person or machine records AI use, or if you want counts to arrive as they happen. Travel and other entries never go through a collector: they live in ledger files you edit.

# The Four Setups

| Setup | What you run | Suits |
|---|---|---|
| A. No collector | `emissions-tracker collect` on each machine, then commit the ledger file | One person, or a few people who commit to the same repository |
| B. Inside your web app | Add the request handler to an app you already run (Next.js example included) | Teams with a website on a server they control |
| C. Standalone service | `emissions-tracker serve` behind a TLS proxy | Teams without a web app, or who want the collector apart from it |
| D. Your own OpenTelemetry Collector | Export to files with the OpenTelemetry Collector, then read them | Organizations that already run OpenTelemetry |

SelvaFlux uses setup B: the handler runs inside its Next.js site, and the public emissions page reads the store and the committed ledgers.

# A. No Collector

```bash
emissions-tracker collect --match my-project --label my-laptop
git add data/ai-use && git commit -m "Update AI use ledger"
```

Each machine writes its own file, `data/ai-use/requests/<label>.jsonl`, so two people never edit the same file. A request already in any file is not added again. Run it at least monthly: Claude Code and Gemini CLI delete session files after 30 days by default (Codex keeps them).

What this misses: Claude Code does not log every request (for example the small-model requests behind a web search). The collector recovers them from Claude Code's own session totals, but only up to the last total it wrote. Telemetry (setups B to D) records every request.

# B. Inside Your Web App

The handler takes a standard `Request` and returns a standard `Response`, so it runs in any JavaScript server that uses them: Next.js route handlers, Remix, SvelteKit, Hono, Deno, Bun.

```js
import { createCollector, fileStore } from "emissions-tracker/collector";

const collector = createCollector({
  token: process.env.EMISSIONS_TRACKER_TOKEN,     // shared secret
  store: fileStore("/var/lib/emissions-tracker"), // outside the deployed checkout
  project: "my-project",                         // the tag a telemetry session must carry
});

// Route every POST under your base path to it:
export const POST = (req) => collector.handle(req);
```

`collector.handle` routes by the end of the path (`/v1/logs`, `/v1/calls`, `/v1/metrics`, `/v1/traces`), so the collector can sit under any prefix. The base URL you give to `emissions-tracker setup` is that prefix, for example `https://example.org/api/ai-use`.

A full Next.js example is in [examples/nextjs/](../examples/nextjs/). Two things to set up on the server:

- **A store that survives deploys.** Keep the directory outside the checkout that a deploy replaces, and include it in backups.
- **A 4 MB request limit** on the collector path in any proxy in front of the app. A Claude Code batch can reach about 1 MB.

To keep the calls somewhere other than a file (a database, object storage), pass any object with `append(calls)` and `read()` as the store; see `src/collector/store.mjs`. Serverless platforms without a persistent disk need such a store.

# C. Standalone Service

```bash
export EMISSIONS_TRACKER_TOKEN="$(openssl rand -hex 32)"
emissions-tracker serve --store /var/lib/emissions-tracker --project my-project --port 4318
```

It listens on 127.0.0.1 by default. Put it behind a proxy with TLS: agents send the token in a header, so never expose the collector over plain HTTP. [examples/deploy/](../examples/deploy/) has a systemd unit, an nginx block, and `setup-server.sh`, which installs both, creates the token and checks that the collector answers.

With `--report` and a project settings file in the working directory, it also serves `GET /report` (HTML) and `GET /report.json` (the public figures) from the store and the ledgers.

# D. Your Own OpenTelemetry Collector

Claude Code, Gemini CLI and Codex speak standard OTLP over HTTP. If you already run the OpenTelemetry Collector, add a `file` exporter for logs in the JSON format and point the agents at it. Then convert the files with the library:

```js
import { otlpToCalls } from "emissions-tracker";
const { calls } = otlpToCalls(JSON.parse(line), { project: "my-project" });
```

Write the calls to a ledger directory as JSONL, and the report reads them like any other ledger. Keep the agents on `http/json`: the parser does not read protobuf. Codex and Antigravity still need `emissions-tracker push` or `collect`, because their telemetry carries no stable request ID (see [agents.md](agents.md)).

# Connecting Machines

Once a collector answers, each person runs, once per machine:

```bash
emissions-tracker setup --endpoint https://example.org/ai-use --match my-project
```

It checks the token against the collector before it changes anything, sets up each agent it finds, backs up every file first, and keeps the token in `~/.emissions-tracker/config.json` (readable by the owner only). `--tools claude,gemini` limits it; `--remove` takes everything out again. [agents.md](agents.md) lists every setting it writes.

Then, in each repository to be counted, once:

```bash
emissions-tracker tag --project my-project
git add .claude/settings.json .gemini/.env && git commit -m "Tag AI use for emissions-tracker"
```

**Why both steps are needed.** Claude Code and Codex accept the telemetry switch, exporter and endpoint only from user-level settings, so a repository cannot turn telemetry on by itself. Claude Code and Gemini CLI can take a tag from the repository. Together, every Claude Code and Gemini CLI session on a set-up machine sends its events to the collector, and the collector keeps only model-request events that carry the tag. Events from other projects are dropped on arrival and never written to disk. Codex and Antigravity send nothing from other projects: their commands filter by path on the machine.

To keep every session from a machine instead (for a collector that serves one person or one organization), start the collector with `--project "*"`.

**Check it.** Start a new session in a tagged repository and send one prompt. The collector logs `[emissions-tracker] telemetry: stored 1, left out 0`. `left out` counts model requests without the tag.

# Cloud Sessions

Cloud coding sessions start from a fresh container without your user settings, so `setup` does not reach them, and their session files disappear when the session ends. Two ways to count them:

- Before the session ends, run `emissions-tracker collect --label cloud-<date>` in it and commit the ledger file, or run `emissions-tracker push --match <pattern>` with `EMISSIONS_TRACKER_ENDPOINT` and `EMISSIONS_TRACKER_TOKEN` set.
- Set the telemetry variables of [agents.md](agents.md) as environment variables of the cloud environment, with the token stored as a secret if the platform offers one.

# Collector Reference

| Route | Body | Answer |
|---|---|---|
| `POST <base>/v1/logs` | OTLP/HTTP JSON logs | `{"partialSuccess":{}}` |
| `POST <base>/v1/calls` | `{"calls": [ledger rows]}`, at most 5,000 | `{"received", "accepted", "stored"}` |
| `POST <base>/v1/metrics`, `/v1/traces` | anything | `{"partialSuccess":{}}`, nothing kept |

Every POST needs `Authorization: Bearer <token>` and a JSON content type. Status codes: 401 wrong token, 413 body over 4 MB, 415 not JSON (set the exporter protocol to `http/json`), 503 no token or store configured.
