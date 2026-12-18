# Settings files and data file formats

## Project Settings: emissions-tracker.json

The file is optional. It goes in the folder you run `emissions-tracker` from, or you can name it with `--config`. It contains no secrets; commit it with the data files. Paths in it are relative to the file.

```json
{
  "name": "Example Lab",
  "match": "example-lab",
  "equivalents": true,
  "sources": [
    { "module": "ai-use", "dir": "data/ai-use" },
    { "module": "air-travel", "file": "data/travel.json" },
    { "module": "entries", "file": "data/other.json" },
    { "module": "activity", "key": "car", "label": "Car travel", "file": "data/car.csv",
      "unit": "mile", "kg_co2e_per_unit": 0.393, "factor_name": "car_per_mile", "factor_version": "EPA 2026" },
    { "module": "./sources/electricity-bills.mjs", "key": "office_electricity", "bills": "data/electricity.csv", "kg_co2e_per_kwh": 0.3497 }
  ],
  "agents": ["./agents/my-tool.mjs"]
}
```

| Key | Default | Meaning |
|---|---|---|
| `name` | none | Shown in the report heading |
| `match` | machine's `match` | Regular expression for the project folders whose AI use counts |
| `equivalents` | `true` | `false` leaves the equivalents sentence out |
| `sources` | first three sources above | Sources that the report counts, in the order of the report. Each entry names a `module` and gives that module's options. When the list has no `ai-use` source, `report` reads no AI use files, `collect` without `--dir` and the cloud hook write no file, and `report --live` and `serve --report` read only the collector store |
| `agents` | none | Extra agent modules for `collect` and `push`, as paths or package names. The built-in agents always run |
| `collector` | none | `{ "endpoint": "https://example.org/ai-use" }`: where `push` and the cloud hook send calls. Never put the token here ([cloud.md](cloud.md)). The token that `setup` saved is sent only when this address is the saved endpoint |

A data file that does not exist counts as empty. When a source gives the file with `file`, `report` prints a note that names the file. A default path that does not exist gives no note. The same is true for the folder of an `ai-use` source: when the source gives `dir` and `<dir>/requests` is not a folder, `report` prints a note that names that folder. A file that exists and cannot be read (for example, because of its permissions) stops the command with the system error. A settings file or a data file that exists and is not valid JSON stops the command with an error that names the file and gives the line and column of the first error.

## Sources

Each entry in `sources` has a `module` and that module's options. `module` is a built-in name, a path starting with `.` (relative to this file), or an installed package name. [extending.md](extending.md) explains how to write your own. Every source except `entries` can take `key` and `label`, which set the report line's ID and heading. The `entries` source sets one key for each category, so it does not use `key` and `label`; it has `keyPrefix` instead. A built-in source stops with an error on an option it does not know, so a misspelled option is not ignored. When two or more report lines have the same label, each of them shows its key in parentheses, for example `Air travel (travel_home)`. This is true in the text, on the page and in the `labels` of the JSON. A line with an empty label shows its key. When a path option of a built-in source (`file`, `flightFactors`, `airports`, and the `dir`, `factors` and `liveStore` of `ai-use`) is true, a number other than 0, a list or an object, `report` stops with a line that names the settings file and the option. The `file` of `air-travel` and `entries` also stops `report` when it is false, 0 or empty text. Leave `file` out to use the default file.

**`ai-use`**: AI model requests.

| Option | Default | Meaning |
|---|---|---|
| `dir` | `data/ai-use` | `collect` writes `<dir>/requests/<label>.jsonl`; the report reads every file there. A relative path starts at the settings file, and an absolute path is used as it is. When the source gives `dir` and `<dir>/requests` is not a folder, `report` prints a note. The default folder gives no note. When `dir` is false, 0 or empty, the source reads no folder. If it is the first ai-use source, `collect` stops and asks for `--dir`. When `dir`, `factors` or `liveStore` is true, a number other than 0, a list or an object, `report` stops with a line that names the settings file and the option. `report --live` and `serve --report` stop in the same way for `dir` and `factors`, and use their own store in place of `liveStore`. `collect` without `--dir` gives the same kind of line for the `dir` of the first ai-use source. `collect` gives the same kind of line for the `factors` of the first ai-use source, before it reads sessions or writes a file. The cloud hook writes its file first and then prints that line, so it keeps the records of the session. |
| `liveStore` | none | A collector store directory to read as well (`report --live` and `serve --report` set it on the first ai-use source for one run. With two or more ai-use sources, they print a line that names that source. The other ai-use sources do not read the store, so each request of the store counts once. Another ai-use source that names the same folder in `liveStore` does not read it in that run) |
| `factors` | `factors/ai-energy.json` | Your own copy of the AI factor file |
| `modelClasses` | none | Extra model classes as a list, checked before every other pattern: `[{ "match": "^my-model", "class": "small" }]`. `class` is `small`, `mid` or `frontier`. An entry with `multiplier`, or a `match` that is not a regular expression, stops the report |
| `region` | world average | Grid of the data center, for a provider that guarantees a region: a grid ID of `factors/grid-intensity.json` (`EU27`, `USA`, `DEU`, `SRVC`) or a cloud region as `provider:region` (`aws:us-east-1`, `azure:swedencentral`, `gcp:europe-north1`). Leave it out for an AI company's own service, which does not say where a request is served. [method-ai.md](method-ai.md#grid-factor) |

You can list `ai-use` more than once, for example one source for each team. Give each one its own `key` and its own `dir`, because two sources that read the same folder count the same requests two times. Each one can have its own `region`. `report` then prints one AI use line for each source that has model requests in the report period, which starts with the source's `label`, or its key when the label is empty. When two of these sources have the same label, the line adds the key in parentheses, for example `AI use (ai_home)`. The report page has one paragraph for each of these sources. Each note of these sources that names no folder starts with the source's name, for example `AI use (ai_home): The report leaves out 2 AI requests that have no valid time.` With one `ai-use` source, the line and the paragraph start with "AI use", whatever its label.

**`air-travel`**: flights. Options: `file` (default `data/travel.json`), `flightFactors` and `airports` (your own copies of the factor files).

**`entries`**: entries that include their own factor, one report line per category. Options: `file` (default `data/other.json`), `keyPrefix` (put before each category's key). A category's key is its name in lower case, with `_` in place of spaces and punctuation: "Hotel nights" becomes `hotel_nights`. A category whose key would be `all` gets the key `all_category`, because `all` is the key of the grand total.

**`activity`**: one activity measured in a unit, times a factor per unit. Use it for car miles, train kilometres, fuel, electricity or anything else with a quantity and a factor. List it once per activity.

| Option | Meaning |
|---|---|
| `key`, `label` | Report line (`key` is required) |
| `file` | CSV file with the columns `date,quantity` (other columns are ignored), or a JSON file `{ "entries": [ { "date": "2026-03-02", "quantity": 120 } ] }` |
| `unit` | For your records, for example `mile` |
| `kg_co2e_per_unit` | Number or `{ "low", "central", "high" }`. A JSON entry can give its own |
| `factor_name`, `factor_version` | Published with the report's factor versions |

A date is a real calendar day `YYYY-MM-DD`. An entry can also give a month, `YYYY-MM`. The report leaves out an entry with any other date, for example `2026-02-30`. `report` prints a note with the number of entries that it leaves out in each file.

When `sources` is left out, the report uses `ai-use`, `air-travel` and `entries` with their default paths.

## Machine Settings: ~/.emissions-tracker/config.json

`emissions-tracker setup` writes this file. Only the owner can read it, because it contains the collector token.

```json
{ "endpoint": "https://example.org/ai-use", "token": "…", "match": "my-project", "project": "my-project" }
```

`push`, the cloud hook and `statusline` read it. Environment variables override it: `EMISSIONS_TRACKER_ENDPOINT`, `EMISSIONS_TRACKER_TOKEN`. `push` and the cloud hook take the collector address from the first of these that is set: `--endpoint`, `EMISSIONS_TRACKER_ENDPOINT`, `collector.endpoint` in `emissions-tracker.json`, the endpoint that `setup` saved. An empty or blank environment variable, project setting or saved setting counts as not set. An An empty `--endpoint ""` sends nothing. An `--endpoint` with no value after it stops the command. To stop `push` and the hook from sending, remove `collector.endpoint` from `emissions-tracker.json` (setting the variable to an empty value no longer does that). `setup` saves the collector base address: slashes at the end and one `/v1/logs` or `/v1/calls` suffix are removed, and the spelling is otherwise kept. It refuses a user name or password, a query, a fragment, a second suffix and an address that is not a valid HTTP or HTTPS URL (see [collector.md](collector.md)). `push` and the hook refuse an address with a user name or password too. If an earlier version saved one, run `setup --remove`, then `setup`. `push` and the hook remove final slashes and one `/v1/logs` or `/v1/calls` suffix from the address, keep every other slash, and add `/v1/calls`, so an explicit `--endpoint https://host/p//v1/calls` still sends to `/p//v1/calls`, and `pushed.json` keeps a separate list for each request address. The saved token goes only to the saved endpoint (the same address that a send requests, so a final slash or a capital letter in the scheme or host does not matter; an address with a query or fragment is refused). When `push` or the hook is told to send somewhere else, by `--endpoint`, `EMISSIONS_TRACKER_ENDPOINT` or the project settings, `push` stops with an error and the hook sends the placeholder token instead. A token in `EMISSIONS_TRACKER_TOKEN` is sent to whichever address is chosen. `push`, the hook, `setup` and `serve` remove spaces and line breaks around a token. They refuse a token that still has a line break, a tab, another control character or a character above U+00FF (a request header can hold only Latin-1 characters). The message names the variable or the file and does not show the token. `push` stops when the whole send takes longer than 60 seconds (`--send-timeout <seconds>`, 1 to 80), however many batches the collector has answered. The next `push` continues from the last answered batch. `push` records a batch as sent only when the collector's answer to that batch arrives. It sends the other records again, and the collector stores each record once. After a full `setup --remove` that finishes without errors, and that finds no Claude Code or Gemini CLI settings file that still sends to a saved address, the file has no `endpoint` or `token`, and `removed_endpoint` names the address that was saved, or a list of addresses (an address with a user name or password is never kept). `setup` also keeps an earlier address in `removed_endpoint` while a settings file still sends to it. The key `agent_files` lists the Claude Code and Gemini CLI settings files that `setup` wrote or found sending to a saved address, so a removal run with other folders still checks them. A full removal deletes it. An install made before `agent_files` existed has no record of files in other folders until the next `setup`. A `--remove` with `--endpoint` leaves the file as it is when the saved address or any address in `removed_endpoint` has a user name or password. `setup --remove` matches agent settings against `removed_endpoint`. The next `setup` keeps an address in it while a settings file in the folders of that run, or one in `agent_files`, still sends to it or cannot be read, and deletes the others. It never keeps an address with a user name or password. `report` and `serve --report` do not read this file. `EMISSIONS_TRACKER_HOME` moves the folder. The folder also holds `pushed.json` (what this machine has sent to each collector address, so a new address gets all records; after an update from an earlier version, the first `push` sends all records again, and the report counts each record once) and, for Antigravity, `antigravity.jsonl` and `antigravity-state.json`. `antigravity.jsonl` has one line per Antigravity response with its project folder path. It stays on the machine.

## Collector Settings

`emissions-tracker serve` and the handler in your own app read:

| Variable | Meaning |
|---|---|
| `EMISSIONS_TRACKER_TOKEN` | Shared secret; agents send `Authorization: Bearer <token>` |
| `EMISSIONS_TRACKER_STORE` | Store directory (`serve --store` overrides) |
| `EMISSIONS_TRACKER_PROJECT` | Tag that a telemetry session must have; comma-separated for several; `*` for all |

## AI Use Files: data/ai-use/requests/*.jsonl

One JSON object per line, one line per model request. `collect` writes these; you do not edit them.

```json
{"id":"msg_…","request_id":"req_…","ts":"2026-12-07T16:38:19.747Z","model":"claude-opus-5-5","session":"…","agent":null,"tool":"claude-code","source":"claude-code","input":2,"cache_write":29214,"cache_write_1h":29214,"cache_read":56094,"output":437,"thinking":170,"web_search":0,"web_fetch":0,"geo":"global"}
```

Token fields follow one convention for every tool: `input` is fresh input, and `output` includes thinking tokens (`thinking` repeats that part). Optional flags: `unlogged` (a row for requests that are in a Claude Code session total but missing from its log), `keyless` (a row from a tool whose telemetry has no request ID).

## Travel File: data/travel.json

```json
{
  "trips": [
    {
      "id": "2026-04-conference",
      "purpose": "Annual conference",
      "travellers": 1,
      "legs": [
        { "date": "2026-04-12", "from": "DEN", "to": "AMS", "cabin": "economy" },
        { "date": "2026-04-18", "from": "AMS", "to": "DEN", "cabin": "economy" }
      ],
      "left_out": "Airport shuttle"
    }
  ],
  "airports": {
    "XST": { "name": "Field station airstrip", "country": "CR", "lat": 10.43, "lon": -84.01 }
  }
}
```

- Add one entry per trip after the trip is taken. One leg per flight, with its own date.
- A date is a real calendar day `YYYY-MM-DD`. The report leaves out a leg with any other date, for example `2026-02-30`. `report` prints a note with the number of flight legs that it leaves out in each file.
- `from` and `to` are IATA codes from `factors/airports.json` or from `airports` in this file. A leg can give `distance_km` instead.
- `cabin` is `economy` (default), `premium_economy`, `business` or `first`.
- `travellers` multiplies every leg of the trip.
- Other fields (`purpose`, `flight`, `left_out`) are for your records. The public report never shows them.

## Other Entries: data/other.json

```json
{
  "entries": [
    { "date": "2026-07-28", "category": "Hotel nights", "quantity": 24, "unit": "room-night", "kg_co2e_per_unit": 10.4, "factor_source": "…" },
    { "date": "2026-03-01", "category": "Shipping", "kg_co2e": { "low": 30, "central": 41.3, "high": 55 }, "factor_source": "…" }
  ]
}
```

A date is a real calendar day `YYYY-MM-DD`. An entry can also give a month, `YYYY-MM`. The report leaves out an entry with any other date. `report` prints a note with the number of entries that it leaves out in each file.

See [method-other.md](method-other.md).
