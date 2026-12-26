# emissions-tracker

[![Tests](https://github.com/Ecosystem-Science-Lab/emissions-tracker/actions/workflows/test.yml/badge.svg)](https://github.com/Ecosystem-Science-Lab/emissions-tracker/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 20 or later](https://img.shields.io/badge/node-20%20or%20later-brightgreen.svg)](package.json)

Estimate the emissions from a week of AI coding on your computer. A climate tech startup, research lab or other team can report AI use, flights, office electricity and other activities together in a shared report.

It reads token counts from four coding agents (Claude Code, Codex, Gemini CLI and the Antigravity CLI), flights from a travel file, and any other activity from a file of quantities and factors. It reports kg CO₂e by source, year and month, each with a low to high range. The output is a terminal summary, JSON, or one HTML page that you can host anywhere.

Gemini CLI now works only with a paid Gemini API key: since June 18, 2026 it no longer serves Google AI Pro, Ultra and free accounts. Google offers the Antigravity CLI for those accounts.

## Estimate Your AI Emissions

With Node.js 20 or later, run this command in any folder.

```bash
npx emissions-tracker estimate
```

If the project already has `emissions-tracker` installed, `npx` uses that version. Otherwise it downloads the package into the npm cache. To try the latest release, run `npx emissions-tracker@latest estimate`.

The command estimates emissions and electricity use for the past seven days. It shows the range, the number of model requests and the total for each coding agent. It reads local records for all projects on this computer. It ignores project settings, writes no usage files and sends no data.

Use `--days 30` for the past 30 days, `--match my-project` to select project folders, or `--tools claude,codex` to select agents. Only requests with a time in the period count. Deleted records and usage known only from a session total are missing. Antigravity needs prior [status line setup](docs/agents.md). The [method](docs/method-ai.md) uses token counts and estimates for each model class.

To report on a team, [collect records from each computer](#manual-setup). See the [SelvaFlux emissions page](https://selvaflux.com/emissions) for a working example.

## Sample Page

![Report page with totals by source and by year](https://raw.githubusercontent.com/Ecosystem-Science-Lab/emissions-tracker/main/.github/readme/report.png)

*This report uses the [sample data](examples/data/) for 3 trips, 48 model requests and 4 other activities.*

## Features

- **AI use from each agent's own counts.** The package reads the token counts of each model request from telemetry or from local session files. It stores no prompts, responses or file names.
- **Peer-reviewed method for AI emissions.** The package calculates emissions from token counts with the method and open dataset of Llopis-Garcia (2026), by token type and model class. The figure includes data center electricity, server manufacture, data center construction and model training.
- **Flights by distance and cabin class.** Each flight is its great circle distance times the UK DESNZ 2026 factor for its cabin class.
- **Other activities with your own factors.** Car miles, electricity, hotel nights and shipping are a quantity times a factor per unit.
- **Range for each figure.** Each total has a low and a high value, from the low and high factors of its source.
- **Rounding that keeps travel details private.** Published years and months add up to the published totals, and a monthly figure does not give the length of a flight.
- **One person or a team.** One person can run one command each month. A team can run a collector that receives counts from each machine and from cloud coding sessions.
- **Your own modules.** You can add sources, AI tools and model classes without a change to the package.
- **No dependencies.** The package needs only Node.js 20 or later.

## Install

```bash
npm install -g emissions-tracker
emissions-tracker help
```

This installs the latest [npm release](https://www.npmjs.com/package/emissions-tracker). To try the current `main` branch without a global install, run `npx github:Ecosystem-Science-Lab/emissions-tracker estimate`.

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
  AI use: 0.11 kg CO2e (0.05 to 0.44)
  Air travel: 5,415 kg CO2e (3,491 to 5,415)
  Hotel nights: 250 kg CO2e
  Shipping: 41.3 kg CO2e (30.0 to 55.0)
  Car travel: 202 kg CO2e (155 to 232)
  Office electricity: 399 kg CO2e
  Total: 6,307 kg CO2e (4,324 to 6,351)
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

**4. Record AI use from several people automatically.** Run a collector, then set up each person's agents to send their records to it:

```bash
emissions-tracker setup --endpoint https://collector.example.org/ai-use --match my-project
emissions-tracker tag --project my-project        # once, inside the repository; commit the two files
```

[docs/collector.md](docs/collector.md) compares the ways to run a collector: inside an existing web app, as a standalone service, or not at all.

**5. Record cloud sessions.** `emissions-tracker tag --cloud` adds a hook to the repository that records each cloud coding session, such as Claude Code on the web. See [docs/cloud.md](docs/cloud.md).

## Sources and Methods

| Source | Input | Method |
|---|---|---|
| AI use | Token counts of each model request, from each agent's telemetry or local session files | Token-based method of Llopis-Garcia (2026), with cached input from Sreenivasa (2026) and Krupp and others (2026): electricity, server manufacture, construction and training, by token type and model class. [docs/method-ai.md](docs/method-ai.md) |
| Air travel | Travel file with one entry for each trip and one leg for each flight | Great circle distance times the UK DESNZ 2026 factors by cabin class, with and without non-CO₂ effects. [docs/method-travel.md](docs/method-travel.md) |
| Activities such as car miles or kWh | CSV or JSON file of dates and quantities | Quantity times your factor per unit. [docs/configuration.md](docs/configuration.md#sources) |
| Other items | Entries with a quantity and a factor, or with a kg CO₂e figure | Your factor, by category. [docs/method-other.md](docs/method-other.md) |
| Your own records | Source module that you write | Calculation in your module. [docs/extending.md](docs/extending.md) |

Each line of the report comes from a source module that `emissions-tracker.json` lists. Built-in sources and your own sources load the same way. You can add an AI tool that is not built in as an agent module. See [docs/extending.md](docs/extending.md).

## Limits of the AI Estimate

No AI company publishes the measured energy or emissions of its models per token. The package uses the peer-reviewed method of Llopis-Garcia (2026). It takes the energy of cached input from newer measurements, in preprints that are not peer reviewed. In the method, a closed model such as Claude Opus or GPT-5 takes the factors of a class of open models whose energy was measured. Each AI figure is therefore an estimate for a class of models.

Example: 100 output tokens of a frontier model are 0.034 g CO₂e, 100 fresh input tokens are 0.011 g, and 100 cache-read tokens are 0.002 g when the reply has 400 tokens. Cached history costs more with a longer reply, because the model reads it again for each token that it writes. This increase stops at 2,000 tokens, the longest reply in the measurements, so the estimate can be too low for longer replies.

The low to high range uses the measured model with the lowest footprint in each class, the dataset's conservative high case, and the range of the measurements of cached input. Three uncertainties are outside the range: the server configuration of the provider (2.1 to 2.8 times the central factor in the paper's alternative case), the class of each closed model, and the absence of a comparison with metered energy.

The provider does not say where a request is served, so electricity is converted at the world average grid factor. The estimate leaves out model development other than the final training runs, network transfer, water use and the electricity of the user's own computer. [docs/method-ai.md](docs/method-ai.md) gives the calculation and the factors. [docs/sources.md](docs/sources.md) lists each source and the values taken from it.

## Privacy

For each model request, the package stores the time, model, tool, session ID, request ID and token counts. It stores no prompt, response, file name, account email or path.

The published report contains rounded totals by source, year and month, with no trip, airport, model name, session or hour. The travel file contains the dates and airports that you enter, so keep it in a private repository if they must stay private.

[docs/privacy.md](docs/privacy.md) lists the data that is read, sent, stored and published.

## Documentation

- [INTEGRATE.md](INTEGRATE.md): setup in another project, step by step, written for a coding agent
- [docs/collector.md](docs/collector.md): choosing and running a collector
- [docs/cloud.md](docs/cloud.md): recording cloud coding sessions (Claude Code on the web)
- [docs/agents.md](docs/agents.md): the data that each coding agent reports, the settings that `setup` changes, and the checks made with real clients
- [docs/configuration.md](docs/configuration.md): settings files and data file formats
- [docs/extending.md](docs/extending.md): your own sources, agents, AI models and telemetry events
- [docs/privacy.md](docs/privacy.md): the data that is read, sent, stored and published
- [docs/method-ai.md](docs/method-ai.md), [docs/method-travel.md](docs/method-travel.md), [docs/method-other.md](docs/method-other.md): methods and factors
- [docs/sources.md](docs/sources.md): every source of a factor, a data file or a method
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
factors/                    AI factors, model classes, grid factors, flight factors, airport table
examples/                   Next.js integration, server deployment, sample data files, custom source
                            and agent modules, GitHub Pages workflow
test/                       tests and captured payloads (npm test)
```

## Contributing

Agents change their log formats and telemetry often. The most useful contribution is a captured payload from a new agent version, with account fields removed. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

emissions-tracker was written for the [SelvaFlux emissions page](https://selvaflux.com/emissions). The [Ecosystem Science and Innovation Lab](https://ecosci.nau.edu) at Northern Arizona University maintains it.

The AI factors, model classes and grid factors are those of the dataset [AI Inference Emission and Resource Factors for Corporate GHG Inventories, v3.2.0](https://doi.org/10.5281/zenodo.24460344) by Guillermo Llopis-Garcia, which has the licence CC BY 4.0. `scripts/update-ai-factors.mjs` converts its tables to JSON, and `factors/ai-energy.json` contains copies of its class values.

The airport table is built from [OurAirports](https://ourairports.com/data/), which is in the public domain. The flight factors are the UK government's [greenhouse gas conversion factors for 2026](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026), which contain public sector information licensed under the Open Government Licence v3.0.

[docs/sources.md](docs/sources.md) lists every source.

## License

MIT. See [LICENSE](LICENSE).
