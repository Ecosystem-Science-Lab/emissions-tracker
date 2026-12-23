# Adding your own sources, agents and models

emissions-tracker is built from modules. A **source module** calculates monthly emissions from records of an activity for the report. An **agent module** reads one AI tool's local files for `collect` and `push`. The built-in ones are written the same way as yours, in `src/sources/` and `src/ai/agents.mjs`.

| You want to count | Do this |
|---|---|
| Something with a quantity and a factor (car miles, train km, fuel, kWh) | Add an `activity` source in `emissions-tracker.json`; this needs no code. |
| Small number of single items with their own factors | Add entries to the `entries` file (`data/other.json`); this needs no code. |
| Records that need parsing or arithmetic (utility bills, an expense export, an API) | Write a source module |
| AI model that no class pattern matches | Add `modelClasses` to the `ai-use` source |
| AI tool that writes usage records on the machine | Write an agent module |
| AI tool that sends OpenTelemetry log events | Give the collector an `events` handler |

## Source Modules

A source module is an ES module whose default export has a `name` and a `load` function. `load` returns a list of report lines:

```js
// sources/commuting.mjs
export default {
  name: "commuting",
  async load({ options, resolve, today, config }) {
    // options: this source's entry in emissions-tracker.json, without "module"
    // resolve(path): gives the absolute path for a path relative to emissions-tracker.json
    // today: "YYYY-MM-DD"; leave out anything dated after it
    return [
      {
        key: options.key ?? "commuting",        // letters, digits, _ and -; unique in the report
        label: options.label ?? "Commuting",    // heading shown in the report
        months: {                               // kg CO2e per month
          "2026-01": { low: 40, central: 52, high: 70 },
          "2026-02": { low: 38, central: 49, high: 66 },
        },
        info: { staff_counted: 6 },             // optional; published
        factors: { commute_survey: "2026" },    // optional; published with the factor versions
        details: { by_mode: { bus: 31, car: 70 } }, // optional; kept out of the public report
        notes: [{ code: "missing_answers", count: 2, text: "The commuting survey for March 2026 has no answers from 2 of 6 staff, so the report counts 4 staff." }], // optional; printed by `report`, kept out of the public report
      },
    ];
  },
};
```

List it in `emissions-tracker.json`. The package passes every key other than `module` to `load` as `options`:

```json
{ "module": "./sources/commuting.mjs", "key": "commuting", "survey": "data/commute-survey.csv" }
```

`module` can also be an installed package name, so a source can be shared on npm.

Rules the loader checks:

- `key` must match `^[A-Za-z0-9_-]{1,60}$` and be unique across all sources. The key `all` is reserved for the grand total in `totals`. A line without `key` is allowed only as a notes-only line (see Notes).
- Each month is `YYYY-MM` and each value has numeric `low`, `central` and `high`. Use the same number three times when you have no range.
- A source can return several lines (the `entries` source returns one per category) or none.
- `notes`, when given, is a list of objects that each have a string `code` and a string `text`. The loader does not check `count` or `file`.
- A module can list the option names it accepts as `options: ["survey"]`. The loader then stops on any other option, which catches a misspelled name. The built-in sources do this.

**Notes.** The loader cannot check the wording of a note, so write each `text` as one full sentence that names the thing and states the number. `report` prints it. With `--json -` and with `--json` and no file name, notes go to standard error, so standard output holds only the JSON. `count` (a number) and `file` (a path) are optional. When two notes have the same `code`, `file` and `text`, `report` prints the first one only.

A module can also return a line with only `notes` (and a `label`), and no `key`, `months`, `info`, `factors` or `details`. Use it for a note that belongs to no report line, for example a file with no usable rows. Such a line never appears in the report.

**Published fields.** The public report contains `months` (rounded, see [method-other.md](method-other.md)), `label`, `info` and `factors`. `details` and `notes` stay in `buildReport` output for your own use, and `report` prints each note. Put nothing in `info` that you would not publish. The command line and the report page treat an `info` as AI use when it has `model_requests` above 0, a number `tokens`, and numbers `kwh.low`, `kwh.central` and `kwh.high`; an `info` of your own with `model_requests` and no `tokens` or `kwh` is not shown as AI use.

A worked example, which splits utility bills across the months they cover, is in [examples/sources/electricity-bills.mjs](../examples/sources/electricity-bills.mjs). The test fixture [test/fixtures/project/sources/fixed-monthly.mjs](../test/fixtures/project/sources/fixed-monthly.mjs) is the shortest possible source.

## Agent Modules

An agent module reads one AI tool's records on a machine. Its default export has an `id` (the name used with `--tools`), a `tool` (the value written in each row's `tool` field) and a `collect` function:

```js
export default {
  id: "my-tool",
  tool: "my-tool",
  async collect({ match, since, env, now, paths }) {
    // match: RegExp for the project folders to count
    // since: a time in ms; skip files or records older than it (0 means all)
    return { calls: [/* one object per model request */], files: 1 };
  },
};
```

Each call has these fields. Tokens follow one convention for every tool, so the energy factors apply the same way: `input` is fresh input only, `cache_read` is the count of cached input tokens, and `output` includes thinking tokens. Return one call for each model request. The energy of cached input depends on the length of the reply, so a call that adds up several requests gives a wrong estimate.

```js
{
  id: "my-tool:r1",          // stable and unique; the same request must always get the same id
  request_id: "r1",          // the tool's own request ID, or null
  ts: "2026-04-01T10:00:00.000Z",
  model: "some-model",
  session: null, agent: null,
  input: 400, cache_write: 0, cache_write_1h: 0, cache_read: 800,
  output: 300, thinking: 0, web_search: 0, web_fetch: 0, geo: null,
}
```

List it in `emissions-tracker.json` as `"agents": ["./agents/my-tool.mjs"]`. `collect` and `push` then run it after the built-in agents. To send its rows to a collector, start the collector with `--tools my-tool` (or `createCollector({ tools: ["my-tool"] })`); the collector refuses rows from tools that it is not set up to accept.

A worked example that reads a JSONL usage log is in [examples/agents/jsonl-agent.mjs](../examples/agents/jsonl-agent.mjs).

## Other AI Models

The package places a model in a class by its name: small, mid or frontier ([method-ai.md](method-ai.md#model-classes)). A model that no pattern matches takes the frontier class, and `collect` and `report` name it. To place a model, add classes to the `ai-use` source. The package checks them before every other pattern:

```json
{ "module": "ai-use", "modelClasses": [ { "class": "small", "match": "^my-local-model", "basis": "8 billion parameters" } ] }
```

`modelClasses` must be a list. `match` is a regular expression, and `basis` is a note for your own records. `class` is the only way to set the energy of a model: an entry with `multiplier` stops the report, because `class` replaces it. The published factor version then ends in `+project`, so a reader can tell the factors were changed. For an open model, choose the class by its parameter count; for a closed model, by its vendor's price tier.

## Telemetry Events

The collector turns OpenTelemetry log events into calls with one handler per event name (`OTEL_EVENTS` in `src/ai/otlp.mjs`). Handlers that you give in `events` add to the built-in handlers, and replace a built-in handler that has the same event name, so you do not need to import `OTEL_EVENTS`. To accept another tool's events, pass handlers to `createCollector`:

```js
import { blankCall } from "emissions-tracker";
import { createCollector } from "emissions-tracker/collector";

createCollector({
  token, store, project: "my-project",
  events: {
    "my_tool.api_response": (attrs, record) => ({
      ...blankCall(),                         // every token field set to 0
      id: `my-tool:${attrs.request_id}`,
      request_id: String(attrs.request_id),
      ts: new Date(Number(BigInt(record.timeUnixNano) / 1000000n)).toISOString(),
      model: attrs.model,
      tool: "my-tool",
      source: "my-tool-otel",
      input: Number(attrs.input_tokens),
      output: Number(attrs.output_tokens),
    }),
  },
});
```

`attrs` contains the event's attributes merged over its resource attributes. Return `null` to skip an event. The project tag is checked before the handler runs.

## Contributing a Module

A source or agent that others could use (a common utility bill format, another coding agent) is welcome as a pull request. Add it to `BUILTIN_SOURCES` in `src/sources/index.mjs` or `BUILTIN_AGENTS` in `src/ai/agents.mjs`, with a test, a fixture with no personal data, and a section in the docs. See [CONTRIBUTING.md](../CONTRIBUTING.md).
