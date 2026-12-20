# Data that the package reads, sends, stores and publishes

## On Each Machine

`estimate` reads local session files for all projects unless you use `--match`. Those files can include prompts, responses and code. The command prints aggregate figures and sends no data. It loads no project modules, reads no collector settings and writes no files. If you run it with `npx`, npm can download and cache the package.

`collect`, `push` and `statusline` read the agents' session files, which contain prompts, responses and file contents. They take from them only the time, model, tool, session ID, request ID and token counts of each model request, for projects whose path matches the machine's `match` pattern. The working directory is used to apply the pattern and is not written to the AI use file or sent. The Antigravity status line writes each response's project folder path to `antigravity.jsonl` in the machine folder, so that `collect` can apply each project's pattern. That path is not written to the AI use file or sent.

## Sent to the Collector

- **Claude Code telemetry** includes the account email and account IDs, the session ID, and the model, token counts and request ID. Prompt text is sent as `<REDACTED>` unless `OTEL_LOG_USER_PROMPTS` is set.
- **Gemini CLI telemetry** includes the session ID, model, token counts and an install ID. Gemini also sends a `gen_ai.client.inference.operation.details` event that can include the system prompt, with local paths, even with prompt logging off.
- **Antigravity telemetry** (only when you turn it on by hand) includes the conversation ID, response ID, model, token counts and time of each model request. The collector keeps only these. It ignores the other `agy` events.
- **Pushed rows** (Codex, Antigravity, and anything sent with `push`) include only the fields that the AI use files store. The collector drops any other field.

The collector reads every event in memory, keeps the model-request events that include the project tag, and discards everything else without writing it. Send telemetry only to a collector you control, over HTTPS.

## Stored

The AI use files and the collector store contain these fields for each model request: time, model, tool, session ID, request or response ID, and token counts. They contain no prompt, response, file name, account email or path.

The travel file contains whatever you enter: dates, airports, purposes. Keep it in a private repository if where and when you travel should stay private. The report needs it to build the monthly figures, but publishes none of its details.

## Published

`publicReport` (and so `report --json`, `report --html`, and the collector's `/report`) contains only:

- totals per source, per year and per month, rounded as described in [method-other.md](method-other.md), with their ranges, and each source's label;
- equivalents sentence;
- each source's `info`: for AI use, the number of model requests, the token total, the electricity total, the four parts of the emissions (data center electricity, model training, manufacture of the servers, construction of the data centers) in kg CO₂e and as whole percents, the grid (its ID, name, factor and year), the number of requests whose model has no class pattern, the number of requests that the report left out because they have no valid time, and the number of records that the report left out because they have no model. With `region` set, the grid ID names the grid of the provider region that you chose (for example `SWE` for `azure:swedencentral`), so a reader learns the country or grid area of your data center;
- factor versions.

You decide what your own source module puts in its `info`, so check it before you publish. Anything in its `details` stays out ([extending.md](extending.md)).

The built-in sources' public output contains no trip, leg, airport, country, purpose, date within a month, model name, session, request ID or hour. The tests in `test/report.test.mjs` check this against fixture data.

Two limits remain, and you should decide whether they matter for you:

- **Months.** A month with air travel shows that a flight happened that month, and its rounded size. Rounded to whole kilograms, a month's figure no longer gives an exact distance, but a large monthly figure still shows that a long flight took place. If even the month should stay private, publish years only: build your page from `years` and leave out `months`.
- **Hourly totals.** `summarize` computes AI use by hour for your own analysis (for example of grid timing). Hourly totals show working hours, so keep them off public pages. `publicReport` leaves them out.

Enter trips after they are taken. A leg entered ahead of time appears on the day of the flight, which tells anyone who checks the page from day to day when you flew.
