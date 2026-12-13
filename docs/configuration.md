**Settings files and ledger formats**

# Project Settings: emissions-tracker.json

The file is optional. It goes in the folder you run `emissions-tracker` from, or you can name it with `--config`. It holds no secrets; commit it with the ledgers. Paths are relative to the file.

```json
{
  "name": "Example Lab",
  "match": "example-lab",
  "aiLedgerDir": "data/ai-use",
  "aiLiveStore": null,
  "travelLedger": "data/travel.json",
  "otherLedger": "data/other.json",
  "aiFactors": null,
  "flightFactors": null,
  "airports": null,
  "equivalents": true
}
```

| Key | Default | Meaning |
|---|---|---|
| `name` | none | Shown in the report heading |
| `match` | the machine's `match` | Regular expression for the project folders whose AI use counts |
| `aiLedgerDir` | `data/ai-use` | `collect` writes `<dir>/requests/<label>.jsonl`; `report` reads every file there |
| `aiLiveStore` | none | A collector store directory to read as well (`report --live` sets it for one run) |
| `travelLedger` | `data/travel.json` | Flights |
| `otherLedger` | `data/other.json` | Other entries |
| `aiFactors`, `flightFactors`, `airports` | the package's files | Your own copies of the factor files |
| `equivalents` | `true` | `false` leaves the equivalents sentence out |

A missing ledger file counts as empty.

# Machine Settings: ~/.emissions-tracker/config.json

`emissions-tracker setup` writes this file. Only the owner can read it, because it holds the collector token.

```json
{ "endpoint": "https://example.org/ai-use", "token": "…", "match": "my-project", "project": "my-project" }
```

`push` and `statusline` read it. Environment variables override it: `EMISSIONS_TRACKER_ENDPOINT`, `EMISSIONS_TRACKER_TOKEN`. `EMISSIONS_TRACKER_HOME` moves the folder. The folder also holds `pushed.json` (what this machine has sent) and, for Antigravity, `antigravity.jsonl` and `antigravity-state.json`.

# Collector Settings

`emissions-tracker serve` and the handler in your own app read:

| Variable | Meaning |
|---|---|
| `EMISSIONS_TRACKER_TOKEN` | Shared secret; agents send `Authorization: Bearer <token>` |
| `EMISSIONS_TRACKER_STORE` | Store directory (`serve --store` overrides) |
| `EMISSIONS_TRACKER_PROJECT` | Tag a telemetry session must carry; comma-separated for several; `*` for all |

# AI Use Ledger: data/ai-use/requests/*.jsonl

One JSON object per line, one line per model request. `collect` writes these; you do not edit them.

```json
{"id":"msg_…","request_id":"req_…","ts":"2026-12-07T16:38:19.747Z","model":"claude-opus-5-5","session":"…","agent":null,"tool":"claude-code","source":"claude-code","input":2,"cache_write":29214,"cache_write_1h":29214,"cache_read":56094,"output":437,"thinking":170,"web_search":0,"web_fetch":0,"geo":"global"}
```

Token fields follow one convention for every tool: `input` is fresh input, and `output` includes thinking tokens (`thinking` repeats that part). Optional flags: `unlogged` (a Claude Code shortfall row), `keyless` (a row from a tool whose telemetry has no request ID).

# Travel Ledger: data/travel.json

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

- One entry per trip, added once the trip is taken. One leg per flight, with its own date.
- `from` and `to` are IATA codes from `factors/airports.json` or from `airports` in this file. A leg can give `distance_km` instead.
- `cabin` is `economy` (default), `premium_economy`, `business` or `first`.
- `travellers` multiplies every leg of the trip.
- Other fields (`purpose`, `flight`, `left_out`) are for your records. The public report never shows them.

# Other Entries: data/other.json

```json
{
  "entries": [
    { "date": "2026-07-28", "category": "Hotel nights", "quantity": 24, "unit": "room-night", "kg_co2e_per_unit": 10.4, "factor_source": "…" },
    { "date": "2026-03-01", "category": "Shipping", "kg_co2e": { "low": 30, "central": 41.3, "high": 55 }, "factor_source": "…" }
  ]
}
```

See [method-other.md](method-other.md).
