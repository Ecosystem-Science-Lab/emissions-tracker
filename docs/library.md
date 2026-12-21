# Using the package from your own code

The functions below give the command line's collection, telemetry and report steps to your own code. The package is plain JavaScript modules with no dependencies, and it needs Node 20 or later. TypeScript declarations are in `types/`.

```js
import {
  // AI use
  gather, writeRecords, pushCalls,             // read agents' files; write an AI use file; send to a collector
  otlpToCalls, cleanPushedCall, dedupeCalls,  // telemetry parsing; pushed-row checks; count each request once
  callKey, blankCall,                         // the key of a call; an empty call to fill in
  runStatusline,                              // Antigravity status line, as `emissions-tracker statusline`
  summarize, callEstimate, classify,          // tokens to kWh and kg CO2e; model name to class
  // travel and other entries
  loadFlightFactors, legKg, travelByMonth, summarizeTravel, otherByMonth,
  // modules
  loadSources, resolveSource, BUILTIN_SOURCES, loadAgents, BUILTIN_AGENTS, loadAiFactors, resolveGrid,
  // reports
  monthlySeries, shownFigures, roundToSum, equivalents,
  EQUIVALENT_FACTORS,                          // the factors behind each equivalent
  loadProjectConfig, withSourceOptions, buildReport, publicReport, renderHtml,
} from "emissions-tracker";

import { createCollector, fileStore, memoryStore, startServer } from "emissions-tracker/collector";
```

These names, and the names in `emissions-tracker/collector`, are the package interface. Other modules in `src/` can change in any commit.

## Examples

**Report from your own data.** Sources are maps of month to `{ low, central, high }` in kg CO₂e. You can pass any number of them.

```js
import { monthlySeries, shownFigures } from "emissions-tracker";

const series = monthlySeries(
  {
    air_travel: { "2026-04": { low: 900, central: 1400, high: 1400 } },
    ai_use: { "2026-04": { low: 1.2, central: 1.6, high: 2.4 } },
    commuting: { "2026-04": { low: 50, central: 50, high: 50 } },
  },
  "2026-12",
);
const { totals, years, months } = shownFigures(series);
```

**Your own page from the public report.**

```js
import { buildReport, loadProjectConfig, publicReport } from "emissions-tracker";

const pub = publicReport(await buildReport(await loadProjectConfig()));
// pub.sources, pub.labels, pub.totals, pub.years, pub.months, pub.equivalents, pub.info, pub.factors
```

Pass only `publicReport` output to a browser. `buildReport` also returns each source's `notes` (a note can hold a file path; `source` is null for a note from a line with no key) and `details`, which contain the full AI summary (including hourly totals) and the trip lines.

`loadSources` returns the lines of every source. A notes-only line has `key: null`, empty `months` and only `notes`. Leave it out when you use the figures.

**Sources in code.** A source can be an object instead of a module path, which suits a report built inside an app:

```js
import { buildReport, loadProjectConfig, publicReport, withSourceOptions } from "emissions-tracker";

let cfg = await loadProjectConfig();
cfg = withSourceOptions(cfg, "ai-use", { liveStore: process.env.EMISSIONS_TRACKER_STORE });
cfg.sources = [
  ...cfg.sources,
  { name: "commuting", load: async ({ today }) => [{ key: "commuting", label: "Commuting", months: await commutingByMonth(today) }] },
];
const pub = publicReport(await buildReport(cfg));
```

`withSourceOptions` returns a copy of the settings with extra options for one module (here the collector store for `ai-use`), adding that source if the settings did not list it. `withSourceOptions` adds the option to every `ai-use` source. With two or more of them, add `liveStore` to one source only, because each source that reads the store counts its requests. The module contracts are in [extending.md](extending.md).

**Collector with another store.**

```js
import { createCollector } from "emissions-tracker/collector";

const store = {
  async append(calls) { /* insert, skipping a call already stored with the same content except collected_at; return the number written */ },
  async read() { /* return every stored call */ },
};
const collector = createCollector({ token: process.env.EMISSIONS_TRACKER_TOKEN, store, project: "my-project" });
export default { fetch: (req) => collector.handle(req) };
```

A call's key is its `request_id`, or its `id` when it has no request ID (see `callKey`). Keep changed copies so `dedupeCalls` can use the counts in each one.

**Original token counts.** Gemini CLI and Codex per-request records can include a `raw` object. It holds only the counts the agent supplied. A missing count differs from a reported zero.

- Both tools use `input` (including cached tokens), `cached` and `output`.
- Gemini CLI can also send `tool` and `thoughts`. The reader adds tool tokens to fresh input and thoughts to output.
- Codex can also send `written` and `reasoning`. The reader subtracts cache writes from input. Output already includes reasoning.

When you send `raw` to `/v1/calls`, use a nonempty object with only the fields for that tool. Each count must be an integer from 0 to 1,000,000,000. The converted counts must agree with the row. The collector refuses a row that fails these checks. Clients that already provide fresh input separately can omit `raw`. See [counting rules](agents.md).

## Factor Files

`factors/ai-energy.json`, `factors/flights-desnz-2026.json` and `factors/airports.json` are importable as `emissions-tracker/factors/<name>`. Each states its sources and a `version`. To change a factor, copy the file, edit it, raise `version`, and set the project settings to use the copy.
