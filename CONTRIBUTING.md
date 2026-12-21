# Contributing

Run `npm test` before you send a change. The package has no dependencies. Add one only when there is a strong reason.

CI runs the tests on Node 20, 22 and 24, and your computer may have only one of them. Node's readline and URL parsing differ between these versions (for example, readline ended a line at U+2028 on Node 26 and kept the character on Node 20, 22 and 24 in CI). A test of such input must accept the result of each version, and still check that nothing is shown or saved that should not be.

Report a security problem in private, as [SECURITY.md](SECURITY.md) describes.

## New Export

A new name in `src/index.mjs` needs an entry in the `docs/library.md` import block, a declaration in `types/index.d.ts`, and a place in the list of names in `test/extend.test.mjs`.

## New Agent Version

Agents change their session files and telemetry often. When a version stops being counted, or counts differently:

1. Capture one short session. For telemetry, set up the agent to send telemetry to a local collector (`emissions-tracker serve --store /tmp/el --project test`) or any HTTP server that saves request bodies, with `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`. For files, copy the session file.
2. Remove anything that identifies a person or an organization: account emails and IDs, user and host names, paths, prompt and response text, and real request and session IDs (replace them with placeholders such as `req_fixture_0002`).
3. Add it under `test/fixtures/ai/` with a test that states the expected counts, and name the version and date in the test.

## New Agent

Add a reader in `src/ai/readers/` that converts the agent's records to calls. `src/ai/calls.mjs` gives the fields and the token convention. Add an entry for it to `BUILTIN_AGENTS` in `src/ai/agents.mjs`. The collector accepts the entry's `tool` name. If `setup` must change the agent's settings, add an entry to `AGENT_SETTINGS` in `src/ai/setup.mjs`. Document it in `docs/agents.md`. If the agent exports OpenTelemetry logs, add a handler to `OTEL_EVENTS` in `src/ai/otlp.mjs`.

## Factors

When you change a factor file, increase its `version`. Update the method page in `docs/` and the hand calculations in the tests. State the source, its date, and the page or table the value comes from. Add each new source to `docs/sources.md`.

`npm run ai-factors:update` rebuilds the model class and grid files from the dataset of Llopis-Garcia (2026). `npm run airports:update` rebuilds the airport table from OurAirports.

## Writing

Documentation and messages use plain, literal language: say what a thing does and stop. Write numbers with their units, and ranges as "10 to 40%".
