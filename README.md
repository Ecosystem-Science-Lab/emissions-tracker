# emissions-tracker

[![Tests](https://github.com/Ecosystem-Science-Lab/emissions-tracker/actions/workflows/test.yml/badge.svg)](https://github.com/Ecosystem-Science-Lab/emissions-tracker/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 20 or later](https://img.shields.io/badge/node-20%20or%20later-brightgreen.svg)](package.json)

emissions-tracker records an organization's AI use, flights and other activities, converts them to greenhouse gas emissions, and publishes the totals.

It reads token counts from four coding agents (Claude Code, Codex, Gemini CLI and the Antigravity CLI), flights from a travel file, and any other activity from a file of quantities and factors. It reports kg CO₂e by source, year and month, each with a low to high range. The output is a terminal summary, JSON, or one HTML page that you can host anywhere.

![Report page with totals by source and by year](.github/readme/report.png)

*Report page built from the sample data in [examples/data](examples/data/): 3 trips, 48 model requests and 4 other activities. The package was written for the [SelvaFlux emissions page](https://selvaflux.com/emissions), which reports figures from real records.*

## Features

- **AI use from each agent's own counts.** The package reads the token counts of each model request from telemetry or from local session files. It stores no prompts, responses or file names.
- **Flights by distance and cabin class.** Each flight is its great circle distance times the UK DESNZ 2026 factor for its cabin class.
- **Other activities with your own factors.** Car miles, electricity, hotel nights and shipping are a quantity times a factor per unit.
- **Range for each figure.** Each total has a low and a high value, from the low and high factors of its source.
- **Rounding that keeps travel details private.** Published years and months add up to the published totals, and a monthly figure does not give the length of a flight.
- **One person or a team.** One person can run one command each month. A team can run a collector that receives counts from each machine and from cloud coding sessions.
- **Your own modules.** You can add sources, AI tools and model classes without a change to the package.
- **No dependencies.** The package needs only Node.js 20 or later.

## Install

```bash
npm install -g github:Ecosystem-Science-Lab/emissions-tracker
emissions-tracker help
```

emissions-tracker is not published on the npm registry. Install it from GitHub, as shown above.

You can also clone the repository and run `node bin/emissions-tracker.mjs`. Codex and Antigravity run the command after every turn, so they need a global install or a clone. An `npx` copy does not stay at a fixed path.

## Sample Report

The repository includes sample data. To build a report from it:

```bash
git clone https://github.com/Ecosystem-Science-Lab/emissions-tracker
cd emissions-tracker
node bin/emissions-tracker.mjs report --config examples/data/emissions-tracker.json
```

```text
Up to 2026-12-13
  AI use: 0.08 kg CO2e (0.04 to 0.13)
  Air travel: 5,415 kg CO2e (3,491 to 5,415)
  Hotel nights: 250 kg CO2e
  Shipping: 41.3 kg CO2e (30.0 to 55.0)
  Car travel: 202 kg CO2e (155 to 232)
  Office electricity: 399 kg CO2e
  Total: 6,307 kg CO2e (4,324 to 6,350)
```

Add `--html report.html` to write the page in the picture above.

## Setup With a Coding Agent

[INTEGRATE.md](INTEGRATE.md) gives a coding agent the steps to add emissions-tracker to another project, with a check for each step. Open your project in Claude Code, Codex, Gemini CLI or a similar agent and give it this prompt:

```text
Add emissions tracking to this project. Follow the steps in
https://raw.githubusercontent.com/Ecosystem-Science-Lab/emissions-tracker/main/INTEGRATE.md
```

## Manual Setup

**1. Record AI use on one machine, with no server.** The `collect` command reads the agents' local files and writes a file of AI use records that you commit.

```bash
cd my-project
emissions-tracker collect --match my-project      # writes data/ai-use/requests/<computer>.jsonl
emissions-tracker report
```

`--match` is a regular expression for the project folders to count, so work in other folders is left out. Agents delete their session files after about 30 days, so run the command at least monthly.

**2. Add travel and other activities.** Create `data/travel.json` and `data/other.json`, and list any other activity, such as car miles, in `emissions-tracker.json`. The formats are in [docs/configuration.md](docs/configuration.md) and samples are in [examples/data/](examples/data/). Then run `emissions-tracker report` again.

**3. Publish.** `emissions-tracker report --html report.html` writes a page that you can host anywhere. [examples/github-pages/report.yml](examples/github-pages/report.yml) rebuilds it on GitHub Pages whenever the data files change.

**4. Record AI use from several people automatically.** Run a collector, then point each person's agents at it:

```bash
emissions-tracker setup --endpoint https://collector.example.org/ai-use --match my-project
emissions-tracker tag --project my-project        # once, inside the repository; commit the two files
```

[docs/collector.md](docs/collector.md) compares the ways to run a collector: inside an existing web app, as a standalone service, or not at all.

**5. Record cloud sessions.** `emissions-tracker tag --cloud` adds a hook to the repository that records each cloud coding session, such as Claude Code on the web. See [docs/cloud.md](docs/cloud.md).

## Sources and Methods

| Source | Input | Method |
|---|---|---|
| AI use | Token counts of each model request, from each agent's telemetry or local session files | Tokens to watt-hours by token type and model class, then the grid factor. [docs/method-ai.md](docs/method-ai.md) |
| Air travel | Travel file with one entry for each trip and one leg for each flight | Great circle distance times the UK DESNZ 2026 factors by cabin class, with and without non-CO₂ effects. [docs/method-travel.md](docs/method-travel.md) |
| Activities such as car miles or kWh | CSV or JSON file of dates and quantities | Quantity times your factor per unit. [docs/configuration.md](docs/configuration.md#sources) |
| Other items | Entries with a quantity and a factor, or with a kg CO₂e figure | Your factor, by category. [docs/method-other.md](docs/method-other.md) |
| Your own records | Source module that you write | The calculation in your module. [docs/extending.md](docs/extending.md) |

Each line of the report comes from a source module that `emissions-tracker.json` lists. Built-in sources and your own sources load the same way. You can add an AI tool that is not built in as an agent module. See [docs/extending.md](docs/extending.md).

## Limits of the AI Estimate

No model provider publishes the measured energy of its models per token. The AI factors are third-party estimates (Couch 2026 and Hausfather 2026), scaled to other models by their list prices.

The low to high range for AI use covers one assumption only: the energy of a cache read, at 1%, 10% and 25% of the energy of a fresh input token. Hausfather gives the uncertainty of an estimate of this kind as about a factor of 2 in each direction.

The estimate leaves out model training, hardware manufacture, network transfer and the electricity of the user's own computer. [docs/method-ai.md](docs/method-ai.md) gives the factors and their sources.

## Privacy

For each model request, the package stores the time, model, tool, session ID, request ID and token counts. It stores no prompt, response, file name, account email or path.

The published report contains rounded totals by source, year and month, with no trip, airport, model name, session or hour. The travel file holds the dates and airports that you enter, so keep it in a private repository if they must stay private.

[docs/privacy.md](docs/privacy.md) lists the data that is read, sent, stored and published.

## Documentation

- [INTEGRATE.md](INTEGRATE.md): setup in another project, step by step, written for a coding agent
- [docs/collector.md](docs/collector.md): choosing and running a collector
- [docs/cloud.md](docs/cloud.md): recording cloud coding sessions (Claude Code on the web)
- [docs/agents.md](docs/agents.md): the data that each coding agent reports, the settings that `setup` changes, and the checks made with real clients
- [docs/configuration.md](docs/configuration.md): settings files and data file formats
- [docs/extending.md](docs/extending.md): your own sources, agents, AI models and telemetry events
- [docs/privacy.md](docs/privacy.md): the data that is read, sent, stored and published
- [docs/method-ai.md](docs/method-ai.md), [docs/method-travel.md](docs/method-travel.md), [docs/method-other.md](docs/method-other.md): methods and sources
- [docs/library.md](docs/library.md): using the package from your own code

## Repository Layout

```text
bin/emissions-tracker.mjs   command line
src/sources/                source modules: ai-use, air-travel, entries, activity
src/ai/                     call records, telemetry parsing, energy, agent modules, collection, machine setup
src/ai/readers/             one reader for each agent's local files
src/travel/                 flight emissions
src/other.mjs               entries with their own factors
src/report/                 monthly series, rounding, equivalents, report data, HTML page
src/collector/              collector request handler, stores, standalone server
factors/                    AI energy factors, flight factors, airport table
examples/                   Next.js integration, server deployment, sample data files, custom source
                            and agent modules, GitHub Pages workflow
test/                       tests and captured payloads (npm test)
```

## Contributing

Agents change their log formats and telemetry often. The most useful contribution is a captured payload from a new agent version, with account fields removed. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

emissions-tracker was written for the [SelvaFlux emissions page](https://selvaflux.com/emissions). The [Ecosystem Science and Innovation Lab](https://ecosci.nau.edu) at Northern Arizona University maintains it.

The airport table is built from [OurAirports](https://ourairports.com/data/), which is in the public domain. The flight factors are the UK government's [greenhouse gas conversion factors for 2026](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026), which contain public sector information licensed under the Open Government Licence v3.0.

## License

MIT. See [LICENSE](LICENSE).
