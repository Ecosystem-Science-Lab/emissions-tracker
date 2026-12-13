**Adding emissions-tracker to a project: instructions for a coding agent**

These instructions are written for a coding agent (Claude Code, Codex, Gemini CLI or similar) that a person has asked to add emissions tracking to their project. A person can follow them too. Work through the steps in order. Each step says what to look at, what to ask, what to change, and how to check it.

Links in this file are relative to the emissions-tracker repository: <https://github.com/Ecosystem-Science-Lab/emissions-tracker>. Read a linked page when a step needs its detail.

# Step 1: Read the Target Repository

Read the target repository and note:

- **The language and framework.** emissions-tracker is a Node.js 20+ package with no dependencies. A project in any language can use the command line and the ledger files. Only setup B below needs a JavaScript web server.
- **Whether the project runs a web server it controls** (Next.js, Express, Remix, SvelteKit, Hono, Deno, Bun), and how it is deployed: a server with a persistent disk, a serverless platform, or static hosting.
- **Which AI coding agents are in use.** Look for `.claude/`, `CLAUDE.md`, `AGENTS.md`, `.codex/`, `.gemini/`, `GEMINI.md`.
- **Whether a page should show the figures**, and where it would go.
- **Instruction files for agents** (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), which step 8 adds to.

# Step 2: Ask the Person

Ask only what reading the repository did not settle. Ask one question at a time and suggest a default for each.

1. **What should be counted?** AI use, flights, and anything else, such as car travel, train travel, hotel nights, shipping or office electricity. For each extra item, ask where its records are (a spreadsheet, an expense export, utility bills) and which emission factor to use.
2. **Do people work on this project in cloud coding sessions** (Claude Code on the web or in the Claude app)? If so, step 5 adds a hook for them.
3. **How many people or machines use AI agents on this work?** One person on one machine suits setup A. Several people, or counts that arrive as they happen, need a collector (setups B to D).
4. **Where should a collector run, if one is needed?** Inside the existing web app (B), as a small separate service (C), or in an OpenTelemetry Collector they already run (D). See the table in [docs/collector.md](docs/collector.md).
5. **Should the figures be published?** As a page in the existing site, as a standalone HTML file, or not at all.
6. **Should monthly figures be public, or years only?** A month with a flight shows that a flight happened that month ([docs/privacy.md](docs/privacy.md)).
7. **What is the project tag?** A short name such as `my-project`. It also sets the default `match` pattern, the regular expression for the folders whose AI use counts. The repository's name usually works for both.

Do not ask for the collector token in chat. The person creates it and gives it to `emissions-tracker setup` themselves.

# Step 3: Install

In a JavaScript project, add it as a dependency:

```bash
npm install github:Ecosystem-Science-Lab/emissions-tracker
```

Each person who records AI use also installs the command globally, because Codex and Antigravity run it after every turn and need a fixed path:

```bash
npm install -g github:Ecosystem-Science-Lab/emissions-tracker
```

In other projects, the global install is enough.

# Step 4: Settings and Ledgers

Create `emissions-tracker.json` at the repository root. Start from this and remove what the person does not want counted:

```json
{
  "name": "Example Lab",
  "match": "my-project",
  "sources": [
    { "module": "ai-use", "ledgerDir": "data/emissions/ai-use" },
    { "module": "air-travel", "ledger": "data/emissions/travel.json" },
    { "module": "entries", "ledger": "data/emissions/other.json" }
  ]
}
```

- Create each ledger file the sources name. Formats are in [docs/configuration.md](docs/configuration.md), and samples are in [examples/data/](examples/data/).
- Leave `travel.json` as `{ "trips": [] }` and `other.json` as `{ "entries": [] }` unless the person gives you records. Do not invent trips or entries.
- Paths in the file are relative to it. Choose a folder that fits the repository's layout.

**For each extra item from step 2, choose the simplest way that works:**

| The records are | Use |
|---|---|
| A date and a quantity per line (miles, km, kWh, litres) | An `activity` source with a CSV or JSON ledger and a factor per unit |
| A few items, each with its own factor or kg CO₂e figure | Entries in `other.json` |
| Anything that needs parsing or arithmetic (bills that span months, an API) | A source module ([docs/extending.md](docs/extending.md)) |

An `activity` source for car travel:

```json
{ "module": "activity", "key": "car", "label": "Car travel", "ledger": "data/emissions/car.csv",
  "unit": "mile", "kg_co2e_per_unit": 0.393, "factor_name": "car_per_mile", "factor_version": "EPA 2026" }
```

The package ships factors for AI use and flights only. For any other item, get the factor from the person, or propose one from a published table and say which (the UK [DESNZ conversion factors](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026) or the [US EPA emission factors hub](https://www.epa.gov/climateleadership/ghg-emission-factors-hub)), and let the person confirm it. Record the factor's source in the ledger or in `factor_name` and `factor_version`.

**Check:** `npx emissions-tracker report` (or `emissions-tracker report`) prints the totals with no error.

# Step 5: AI Use

Follow the setup the person chose in step 2. [docs/collector.md](docs/collector.md) has the detail for each.

**A. No collector.** Each person runs this in the repository at least once a month and then commits the ledger file. Agents delete their session files after about 30 days.

```bash
emissions-tracker collect --label <computer-name>
```

Add an npm script for it if the project has a `package.json`, for example `"emissions:collect": "emissions-tracker collect"`.

**B. Inside the project's web app.** Add a route that passes every POST under one path to the handler. For Next.js, copy [examples/nextjs/app/api/ai-use/](examples/nextjs/app/api/ai-use/) and adapt it. Then:

- Store calls in a directory outside the deployed checkout, set by the `EMISSIONS_TRACKER_STORE` environment variable. A serverless platform needs a store object instead of `fileStore` ([docs/library.md](docs/library.md)).
- Read the token from `EMISSIONS_TRACKER_TOKEN`. Never commit it, and never write it into a file in the repository.
- Allow 4 MB request bodies on that path in any proxy in front of the app.
- If the project already has analytics or middleware that inspects request bodies or requires a login, exclude the collector path.

**C. Standalone service.** Use [examples/deploy/](examples/deploy/). The person runs `setup-server.sh` on their server, since it needs root and creates the token.

**D. OpenTelemetry Collector.** Add a `file` exporter for logs in JSON, then a script that converts the files with `otlpToCalls` and writes them to the AI ledger directory.

**For B, C and D, tag the repository** so the collector keeps this project's sessions and drops the rest, then commit the two files it writes:

```bash
emissions-tracker tag --project my-project
```

If `.claude/settings.json` or `.gemini/.env` already exist, `tag` adds to them and keeps what is there.

**For cloud sessions**, add the Stop hook and commit `.claude/settings.json`:

```bash
emissions-tracker tag --cloud
```

With a collector, also add `"collector": { "endpoint": "<base URL>" }` to `emissions-tracker.json`, and tell the person to save the collector token as a network secret of their cloud environment, for the collector's host, as an `Authorization` header with the `Bearer` prefix. Without a collector, the hook writes `cloud-<session>.jsonl` ledger files that each session commits. [docs/cloud.md](docs/cloud.md) has the detail. If the project already has a Stop hook that records AI use, use `--hook-command` to run that instead.

**Each person then connects their own machine.** This changes files in their home directory, so leave it to them and give them the command:

```bash
emissions-tracker setup --endpoint https://<their-host>/<collector-path> --match my-project
```

# Step 6: Publish

Use `publicReport` output only. It holds rounded totals and nothing that identifies a trip, model, session or hour. Never send `buildReport` output to a browser: its `details` hold trip lines and hourly AI use.

- **A page in the existing site.** Copy [examples/nextjs/app/emissions/page.tsx](examples/nextjs/app/emissions/page.tsx) and restyle it with the site's own components. Read the report on the server, at request time or at build time.
- **A standalone page.** `emissions-tracker report --html public/emissions.html`. [examples/github-pages/report.yml](examples/github-pages/report.yml) rebuilds it on GitHub Pages when a ledger changes.
- **Years only.** If the person chose this in step 2, build the page from `years` and `totals` and leave out `months`.

# Step 7: Custom Modules

Write a module only when step 4 or step 5 needs one. [docs/extending.md](docs/extending.md) has the contracts and examples.

- **Source module:** for records that need code to turn into monthly kg CO₂e. Put it in the target repository (for example `emissions/sources/<name>.mjs`) and list it in `sources` by relative path. Add a test with a small fixture if the project has tests.
- **Agent module:** for an AI tool that writes usage records on the machine and is not built in. List it under `agents`, and start the collector with `--tools <tool>` (or `createCollector({ tools })`).
- **Another AI model:** add `modelClasses` to the `ai-use` source instead of editing the factor file.

# Step 8: Leave Upkeep Instructions

Add a short section to the repository's agent instruction file (`AGENTS.md`, `CLAUDE.md` or `GEMINI.md`, whichever exists), so later sessions keep the ledgers current. Adapt this text:

```markdown
## Emissions tracking

This project records its emissions with emissions-tracker (settings in `emissions-tracker.json`).
- Add each trip to `data/emissions/travel.json` once it has been taken, one leg per flight.
- Add other activities to their ledgers as they happen (see `sources` in `emissions-tracker.json`).
- Do not edit the AI use ledger by hand; `emissions-tracker collect` writes it.
- In a cloud session, commit and push the files in `data/emissions/ai-use/requests/` before the session ends (when the project has no collector).
- Keep `.claude/settings.json` and `.gemini/.env`: they tag sessions in this repository for the collector.
```

Leave out the lines that do not apply to the setup chosen.

# Step 9: Verify

Run each check that applies and report the result to the person:

- `emissions-tracker report` prints the expected sources with no error.
- `emissions-tracker report --json -` shows no trip, airport, model name, session ID or path.
- **Setup A:** `emissions-tracker collect --label test` reports the files it read. Delete the test ledger file afterwards unless the person wants to keep it.
- **Cloud hook:** `emissions-tracker hook --always < /dev/null` in the repository runs without error. Without a collector it writes a `cloud-*.jsonl` ledger file; delete that file afterwards.
- **Setups B and C:** an unauthenticated POST to `<base>/v1/logs` returns 401, and `emissions-tracker setup --endpoint <base>` passes its token check. After one prompt in a new tagged session, the collector logs `stored 1`.
- The project's own lint, tests and build still pass.

# Rules

- Never commit a token, and never print one in output the person might paste elsewhere.
- Never add personal data to the repository beyond what the person gives you for the ledgers.
- Never change a person's home-directory settings for them. Each person runs `emissions-tracker setup` themselves.
- Keep factors traceable: every factor you add names its published source and version.
- Do not edit the package's factor files in place. Copy one into the project and point the source's options at the copy.
