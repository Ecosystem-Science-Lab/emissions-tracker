# Adding emissions-tracker to a project: steps for a coding agent

A person has asked you, a coding agent, to add emissions tracking to their project (the target repository). Do the steps in order. Each step ends with a **Done when** line. Go to the next step only when that line is true. A person can follow the same steps.

## Linked Pages

Links in this file are relative to the emissions-tracker repository. Read a linked page when a step refers to it:

- before step 3, at `https://raw.githubusercontent.com/Ecosystem-Science-Lab/emissions-tracker/main/<path>`
- after step 3, in the installed package at `node_modules/emissions-tracker/<path>`, or at `$(npm root -g)/emissions-tracker/<path>` for a global install

## Limits for Every Step

- **The person keeps the collector token.** The person creates the token and types it into `emissions-tracker setup` or into the server's settings. Keep it out of the chat, the repository and all output.
- **The person changes their own home-directory settings.** Change only files in the target repository. Give the person the `emissions-tracker setup` command to run.
- **Records come from the person.** Add a trip, an entry or personal data only when the person gives it to you. Leave a data file empty until then.
- **Each factor names its source.** A factor that you add states the published table and the version it comes from, and the person confirms it.
- **Keep the package's factor files unchanged.** To change a factor, copy the file into the project and set the source's options to use the copy.

## Step 1: Read the Target Repository

Find these five facts:

1. **Language and framework.** emissions-tracker is a Node.js 20+ package with no dependencies. A project in any language can use the command line and the data files. Only setup B needs a JavaScript web server.
2. **Web server.** Does the project run a web server that it controls (Next.js, Express, Remix, SvelteKit, Hono, Deno, Bun)? Is it deployed to a server with a persistent disk, to a serverless platform, or to static hosting?
3. **AI coding agents in use.** Look for `.claude/`, `CLAUDE.md`, `AGENTS.md`, `.codex/`, `.gemini/`, `GEMINI.md`.
4. **Place for a page.** If the project has a site, where would a page with the figures go?
5. **Agent instruction file.** Which of `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` exists? Step 7 adds to it.

**Done when** you can state all five facts.

## Step 2: Ask the Person

Ask only the questions that step 1 did not answer. Ask one question at a time and offer a default for each.

1. **Items to count.** AI use, flights, and other items such as car travel, train travel, hotel nights, shipping or office electricity. For each other item, ask where its records are (a spreadsheet, an expense export, utility bills) and which emission factor to use.
2. **Cloud coding sessions.** Do people work on this project in cloud sessions (Claude Code on the web or in the Claude app)?
3. **Setup for AI use.** Offer the setup from this table that fits the answers so far:

   | Setup | Fits |
   |---|---|
   | A. No collector: each person runs `emissions-tracker collect` and commits a file | One person on one machine, or a few people who commit to the same repository |
   | B. Collector inside the project's web app | Several people, and a JavaScript web server that the project controls |
   | C. Collector as a standalone service | Several people, and no suitable web app |
   | D. Organization's own OpenTelemetry Collector | Organization that already runs one |

4. **Publication.** Page in the existing site, standalone HTML file, or no page.
5. **Months or years.** A month with a flight shows that a flight happened in that month ([docs/privacy.md](docs/privacy.md)). Publish monthly figures, or years only?
6. **Project tag.** Short name such as `my-project`. It also sets the default `match` pattern, which is the regular expression for the folders whose AI use counts. The repository's name usually works for both.

**Done when** you have an answer or an accepted default for each question, and you have told the person which setup (A, B, C or D) you will use.

## Step 3: Install

In a JavaScript project, add the package as a dependency:

```bash
npm install github:Ecosystem-Science-Lab/emissions-tracker
```

The package is not on the npm registry, so always install it from GitHub as shown.

Each person who records AI use also needs the command installed globally, because Codex and Antigravity run it after every turn from a fixed path. Give the person this command, or run it on this machine if the person agrees:

```bash
npm install -g github:Ecosystem-Science-Lab/emissions-tracker
```

A project that is not JavaScript needs only the global install.

**Done when** `emissions-tracker help` prints the command list. In a JavaScript project without a global install, use `npx --no emissions-tracker help`. In later steps, put `npx --no` before `emissions-tracker` when the project has no global install.

## Step 4: Settings and Data Files

Create `emissions-tracker.json` at the repository root. Start from this file and remove the sources that the person does not want:

```json
{
  "name": "Example Lab",
  "match": "my-project",
  "sources": [
    { "module": "ai-use", "dir": "data/emissions/ai-use" },
    { "module": "air-travel", "file": "data/emissions/travel.json" },
    { "module": "entries", "file": "data/emissions/other.json" }
  ]
}
```

- Paths in the file are relative to it. Choose a folder that fits the repository's layout.
- Create each data file that the sources name. The formats are in [docs/configuration.md](docs/configuration.md), and samples are in [examples/data/](examples/data/).
- Start `travel.json` as `{ "trips": [] }` and `other.json` as `{ "entries": [] }`. Add records only when the person gives them to you.

For each other item from step 2, use the first row of this table that fits its records:

| Records | Use |
|---|---|
| Date and quantity on each line (miles, km, kWh, litres) | `activity` source with a CSV or JSON file and a factor per unit |
| Small number of items, each with its own factor or kg CO₂e figure | Entries in `other.json` |
| Records that need parsing or arithmetic (bills that cover parts of two months, an API) | Write a source module in the target repository, for example `emissions/sources/<name>.mjs`. List its relative path in `sources`. [docs/extending.md](docs/extending.md) has the contract and an example. Add a test with a small fixture if the project has tests. |

Example of an `activity` source for car travel:

```json
{ "module": "activity", "key": "car", "label": "Car travel", "file": "data/emissions/car.csv",
  "unit": "mile", "kg_co2e_per_unit": 0.393, "factor_name": "car_per_mile", "factor_version": "EPA 2026" }
```

The package includes factors for AI use and flights only. For any other item, get the factor from the person, or propose one from a published table and name the table: the UK [DESNZ conversion factors](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026) or the [US EPA emission factors hub](https://www.epa.gov/climateleadership/ghg-emission-factors-hub). Record the factor's source in the data file or in `factor_name` and `factor_version`.

**Done when** `emissions-tracker report` (or `npx --no emissions-tracker report`) runs with no error. With empty data files it prints `No emissions recorded up to <date>.`

## Step 5: AI Use

Do the one setup that the person chose in step 2, then the parts below it that apply. [docs/collector.md](docs/collector.md) has the detail for each setup.

### Setup A: No Collector

Each person runs this command in the repository at least once a month and then commits the AI use file. Agents delete their session files after about 30 days.

```bash
emissions-tracker collect --label <computer-name>
```

If the project has a `package.json`, add an npm script for it, for example `"emissions:collect": "emissions-tracker collect"`.

**Done when** `emissions-tracker collect --label setup-check` prints one line for each agent, with its counts of records and files. Before you run it, make sure that `requests/setup-check.jsonl` does not exist, and use another label if it does. Afterwards, delete the file that the command wrote, unless the person wants to keep it.

### Setup B: Collector Inside the Project's Web App

Add a route that passes every POST under one path to the handler. For Next.js, copy [examples/nextjs/app/api/ai-use/](examples/nextjs/app/api/ai-use/) and adapt it. Then:

- Store calls in a directory outside the deployed checkout, set by the `EMISSIONS_TRACKER_STORE` environment variable. A serverless platform needs a store object in place of `fileStore` ([docs/library.md](docs/library.md)).
- Read the token from the `EMISSIONS_TRACKER_TOKEN` environment variable.
- Allow 4 MB request bodies on that path in any proxy in front of the app.
- If the project has analytics or middleware that inspects request bodies or requires a login, exclude the collector path.

**Done when** a POST to `<base>/v1/logs` without a token returns 401. If you cannot deploy, give the person this check to run after the deploy.

### Setup C: Standalone Service

Use [examples/deploy/](examples/deploy/). The person runs `setup-server.sh` on their server, because it needs root and creates the token.

**Done when** the person reports that the script printed the token and that a POST to `<base>/v1/logs` without a token returns 401.

### Setup D: OpenTelemetry Collector

Add a `file` exporter for logs in JSON, then a script that converts the files with `otlpToCalls` and writes them to the `requests` folder of the AI use directory.

Claude Code and Gemini CLI send their records to the Collector. Codex and Antigravity records cannot reach the Collector, because `push` sends to `/v1/calls`, which only the emissions-tracker collector has. Each person who uses Codex or Antigravity runs this command in the repository at least once a month, and then commits the AI use file, as in setup A:

```bash
emissions-tracker collect --tools codex,antigravity --label <computer-name>
```

`--tools codex,antigravity` leaves out Claude Code and Gemini CLI, because the Collector already has their records. If the project has a `package.json`, add an npm script for it, for example `"emissions:collect": "emissions-tracker collect --tools codex,antigravity"`.

**Done when** the Collector writes a file for a test log record, and the script converts that file with no error. The check with a real request is at the end of [Each Person's Machine](#each-persons-machine-setups-b-c-and-d), because it needs the machine setup and the project tag.

### Project Tag (Setups B, C and D)

Tag the repository, so that the collector keeps this project's sessions and drops the others. Then commit the two files that the command writes:

```bash
emissions-tracker tag --project my-project
```

If `.claude/settings.json` or `.gemini/.env` exist, `tag` adds to them and keeps their contents.

**Done when** `.claude/settings.json` and `.gemini/.env` contain `project=<tag>` and are committed.

### Cloud Sessions (If the Person Uses Them)

Add the Stop hook and commit `.claude/settings.json`:

```bash
emissions-tracker tag --cloud
```

- **With a collector:** add `"collector": { "endpoint": "<base URL>" }` to `emissions-tracker.json`. Tell the person to save the collector token as a network secret of their cloud environment, for the collector's host, as an `Authorization` header with the `Bearer` prefix.
- **Without a collector (also setup D):** the hook writes `cloud-<session>.jsonl` AI use files, and the agent commits them in each session. In setup D, leave `collector` out of `emissions-tracker.json`: a send to `/v1/calls` gets a 404.
- **If the project has its own Stop hook that records AI use:** use `--hook-command` to run that hook.

[docs/cloud.md](docs/cloud.md) has the detail.

**Done when** the output of `emissions-tracker hook --always < /dev/null` has a line that starts with `Sent`, `Wrote`, `No records`, `All` or `The record` (for example "All 4 records are already in other files"), and no line that starts with `emissions-tracker hook:`. If the output has a `Wrote` line for a file that did not exist before, delete that file. Keep each other `cloud*.jsonl` file: those files are the records of earlier sessions. A `Sent 0` line or a `No records` line shows that the hook runs. It does not show that the collector accepts records, because the hook sends no request when it has no new record.

### Each Person's Machine (Setups B, C and D)

This command changes files in the person's home directory, so give it to each person to run:

```bash
emissions-tracker setup --endpoint https://<their-host>/<collector-path> --match my-project
```

In setup D, add `--tools` with only the agents that the person uses from `claude`, `gemini` and `antigravity`, for example `--tools claude,antigravity`. Leave out `codex`: its hook runs `push`, which the OpenTelemetry Collector cannot receive. If `codex` is selected anyway, `setup` skips Codex, because the Collector answers 404 on `/v1/calls`, and prints the reason. A person who uses only Codex does not run `setup`. Antigravity needs `setup`, because its status line writes the records that `collect` reads.

**Done when** the person reports that the command passed its token check (in setup D, a person who uses only Codex skips this part), and that the request of one prompt in a new session in the tagged repository was recorded:

- **Setups B and C:** the collector's log shows `stored` with a number of 1 or more.
- **Setup D, Claude Code or Gemini CLI:** the exported file contains the request, and `emissions-tracker report` counts it after the script converts the file.
- **Setup D, Codex or Antigravity:** the output of `emissions-tracker collect --tools codex,antigravity --label <computer-name>` has a `codex:` or `antigravity:` line with 1 or more records and a line `New records: <n>` with n of 1 or more. Run `collect` once before the test prompt and once after it: the first run takes in the old records. The run after the prompt must show `New records:` 1 or more. `emissions-tracker report` then counts the request.

### Other AI Tools and Models

Do this part only if step 2 named an AI tool or a model that is not built in. [docs/extending.md](docs/extending.md) has the contracts and examples.

- **AI tool that writes usage records on the machine:** write an agent module, list it under `agents`, and start the collector with `--tools <tool>` (or `createCollector({ tools })`).
- **AI model that no class pattern matches:** `emissions-tracker report` names each such model. Add `modelClasses` to the `ai-use` source, with the class `small`, `mid` or `frontier`.
- **Models through a cloud provider in one region** (Amazon Bedrock, Google Vertex AI, Azure): set `region` on the `ai-use` source, for example `"region": "aws:us-east-1"`. Leave `region` out for an AI company's own service.

**Done when** `emissions-tracker collect` lists the new tool, or `emissions-tracker report` prints no line that starts with `No model class matches`.

## Step 6: Publish

Skip this step if the person chose no page. Build the page from `publicReport` output only. It contains rounded totals and no trip, model, session or hour. `buildReport` output also includes `details`, with trip lines and hourly AI use, so keep it on the server.

- **Page in the existing site.** Copy [examples/nextjs/app/emissions/page.tsx](examples/nextjs/app/emissions/page.tsx) and restyle it with the site's own components. Read the report on the server, at request time or at build time.
- **Standalone page.** Run `emissions-tracker report --html public/emissions.html`. [examples/github-pages/report.yml](examples/github-pages/report.yml) rebuilds it on GitHub Pages when a data file changes.
- **Years only.** If the person chose years only in step 2, build the page from `years` and `totals` and leave out `months`.
- **AI figures.** On a page that you write, state that the AI figure is an estimate and name its method. [docs/method-ai.md](docs/method-ai.md#wording-for-a-public-statement) has a sentence to adapt. The standalone page already states this.

**Done when** the page builds, and the output of `emissions-tracker report --json -` shows no trip, airport, model name, session ID or path.

## Step 7: Upkeep Instructions

Add a short section to the agent instruction file from step 1, so that later sessions keep the data files current. Adapt this text and keep only the lines that apply to the chosen setup:

```markdown
## Emissions tracking

This project records its emissions with emissions-tracker (settings in `emissions-tracker.json`).
- Add each trip to `data/emissions/travel.json` once it has been taken, one leg per flight.
- Add other activities to their files as they happen (see `sources` in `emissions-tracker.json`).
- Leave the AI use files to `emissions-tracker collect`, which writes them.
- In a cloud session, commit and push the files in `data/emissions/ai-use/requests/` before the session ends (when the project has no collector).
- Keep `.claude/settings.json` and `.gemini/.env`: they tag sessions in this repository for the collector.
```

**Done when** the instruction file has the section and each of its lines is true for this project.

## Step 8: Final Check and Report

1. Run the project's own lint, tests and build. They must pass as they did before your changes.
2. Run `emissions-tracker report` and confirm that it lists the sources that the person asked for.
3. Tell the person:
   - files that you added or changed;
   - commands that they must run themselves (the global install, `setup-server.sh`, `emissions-tracker setup`), in order;
   - each **Done when** check that you could not run, and how they can run it.

**Done when** the person has that report.
