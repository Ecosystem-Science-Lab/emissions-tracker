**emissions-tracker**

Record an organization's AI use, business travel and other activities, convert them to greenhouse gas emissions, and publish the totals.

emissions-tracker reads the token counts of coding agents (Claude Code, Codex, Gemini CLI and the Antigravity CLI), takes flights from a travel ledger, and takes anything else from a ledger of entries with their own factors. It reports kg CO₂e by source, year and month, with a low to high range, as a terminal summary, JSON, or a self-contained HTML page. The figures it publishes are rounded so that they add up and so that a monthly figure does not reveal the length of a single flight.

To add it to a project with a coding agent, point the agent at [INTEGRATE.md](INTEGRATE.md), which gives the setup steps and the checks for each.

It was written for the public emissions page of [SelvaFlux](https://selvaflux.com/emissions) and is maintained by the [Ecosystem Science and Innovation Lab](https://ecosci.nau.edu) at Northern Arizona University.

# What It Counts

| Source | Input | Method |
|---|---|---|
| AI use | Token counts per model request, from each agent's telemetry or local session files | Tokens to watt-hours by token type and model class, then the grid factor. [docs/method-ai.md](docs/method-ai.md) |
| Air travel | One entry per trip, one leg per flight | Great circle distance times the UK DESNZ 2026 factors by cabin class, with and without non-CO₂ effects. [docs/method-travel.md](docs/method-travel.md) |
| Activities such as car miles or kWh | A CSV or JSON ledger of dates and quantities | Quantity times your factor per unit. [docs/configuration.md](docs/configuration.md#sources) |
| Anything else | Entries with a quantity and a factor, or a kg CO₂e figure | Your factor, by category. [docs/method-other.md](docs/method-other.md) |
| Your own records | A source module you write | Whatever your module computes. [docs/extending.md](docs/extending.md) |

Each line of the report comes from a source module listed in `emissions-tracker.json`. Built-in sources and your own sources load the same way. AI tools that are not built in can be added as agent modules. See [docs/extending.md](docs/extending.md).

The AI factors are third-party estimates. No model provider publishes measured energy per token. The method page lists what the estimate leaves out.

# Requirements

Node.js 20 or later. The package has no dependencies.

```bash
npm install -g github:Ecosystem-Science-Lab/emissions-tracker
emissions-tracker help
```

Or clone the repository and run `node bin/emissions-tracker.mjs`. Codex and Antigravity run the command after every turn, so install it globally or run it from a clone. An `npx` copy does not stay at a fixed path.

# Quick Start

**1. Record AI use on one machine, with no server.** The collector command reads the agents' local files and writes a ledger file you commit.

```bash
cd my-project
emissions-tracker collect --match my-project      # writes data/ai-use/requests/<computer>.jsonl
emissions-tracker report
```

`--match` is a regular expression for the project folders to count, so work in other folders is left out. Agents delete their session files after about 30 days, so run it at least monthly.

**2. Add travel and other activities.** Create `data/travel.json` and `data/other.json`, and list any other activity, such as car miles, in `emissions-tracker.json` (formats in [docs/configuration.md](docs/configuration.md), examples in [examples/data/](examples/data/)). Then run `emissions-tracker report` again.

**3. Publish.** `emissions-tracker report --html report.html` writes a page you can host anywhere. [examples/github-pages/report.yml](examples/github-pages/report.yml) rebuilds it on GitHub Pages whenever the ledgers change.

**4. Record AI use from several people automatically.** Run a collector, then point each person's agents at it:

```bash
emissions-tracker setup --endpoint https://collector.example.org/ai-use --match my-project
emissions-tracker tag --project my-project        # once, inside the repository; commit the two files
```

[docs/collector.md](docs/collector.md) compares the ways to run a collector: inside an existing web app, as a standalone service, or not at all.

**5. Record cloud sessions.** `emissions-tracker tag --cloud` adds a hook to the repository that records each cloud coding session, such as Claude Code on the web. See [docs/cloud.md](docs/cloud.md).

# Documentation

- [INTEGRATE.md](INTEGRATE.md): step-by-step setup in another project, written for a coding agent
- [docs/collector.md](docs/collector.md): choosing and running a collector
- [docs/cloud.md](docs/cloud.md): recording cloud coding sessions (Claude Code on the web)
- [docs/agents.md](docs/agents.md): what each coding agent reports, the settings `setup` changes, and what has been verified
- [docs/configuration.md](docs/configuration.md): settings files and ledger formats
- [docs/extending.md](docs/extending.md): your own sources, agents, AI models and telemetry events
- [docs/privacy.md](docs/privacy.md): what is read, sent, stored and published
- [docs/method-ai.md](docs/method-ai.md), [docs/method-travel.md](docs/method-travel.md), [docs/method-other.md](docs/method-other.md): methods and sources
- [docs/library.md](docs/library.md): using the package from your own code

# Layout

```text
bin/emissions-tracker.mjs   command line
src/sources/               source modules: ai-use, air-travel, entries, activity
src/ai/                    call records, telemetry parsing, energy, agent modules, collection, machine setup
src/ai/readers/            one reader per agent's local files
src/travel/                flight emissions
src/other.mjs              entries with their own factors
src/report/                monthly series, rounding, equivalents, report data, HTML page
src/collector/             collector request handler, stores, standalone server
factors/                   AI energy factors, flight factors, airport table
examples/                  Next.js integration, server deployment, sample ledgers, custom source and
                           agent modules, GitHub Pages workflow
test/                      tests and captured payloads (npm test)
```

# Contributing

Agents change their log formats and telemetry often. A captured payload from a new version, with account fields removed, is the most useful contribution; see [CONTRIBUTING.md](CONTRIBUTING.md).

# License

MIT. See [LICENSE](LICENSE). The airport table is built from [OurAirports](https://ourairports.com/data/), which is in the public domain.
