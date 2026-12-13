# Contributing

Run `npm test` before you send a change. The package has no dependencies. Add one only when there is a strong reason.

## A New Agent Version

Agents change their session files and telemetry often. When a version stops being counted, or counts differently:

1. Capture one short session. For telemetry, point the agent at a local collector (`emissions-tracker serve --store /tmp/el --project test`) or any HTTP server that saves request bodies, with `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`. For files, copy the session file.
2. Remove anything that identifies a person or an organization: account emails and IDs, user and host names, paths, prompt and response text, and real request and session IDs (replace them with placeholders such as `req_fixture_0002`).
3. Add it under `test/fixtures/ai/` with a test that states the expected counts, and name the version and date in the test.

## A New Agent

Add a reader in `src/ai/readers/` that turns the agent's records into calls (see `src/ai/calls.mjs` for the fields and the token convention), add it to `gather` in `src/ai/collect.mjs` and to `KNOWN_TOOLS`, and document it in `docs/agents.md`. If the agent exports OpenTelemetry logs, add a handler to `OTEL_EVENTS` in `src/ai/otlp.mjs`.

## Factors

A change to a factor file raises its `version`, updates the method page in `docs/`, and updates the hand calculations in the tests. State the source, its date, and the page or table the value comes from. Add each new source to `docs/sources.md`.

`npm run ai-factors:update` rebuilds the model class and grid files from the dataset of Llopis-Garcia (2026). `npm run airports:update` rebuilds the airport table from OurAirports.

## Writing

Documentation and messages use plain, literal language: say what a thing does and stop. Write numbers with their units, and ranges as "10 to 40%".
