// Public API. See README.md and docs/ for how the parts fit together.
export { blankCall, callKey, cleanPushedCall, dedupeCalls } from "./ai/calls.mjs";
export { otlpToCalls } from "./ai/otlp.mjs";
export { callEstimate, classify, summarize } from "./ai/energy.mjs";
export { gather, pushCalls, writeRecords } from "./ai/collect.mjs";
export { BUILTIN_AGENTS, loadAgents } from "./ai/agents.mjs";
export { loadAiFactors, resolveGrid } from "./ai/factors.mjs";
export { runStatusline } from "./ai/readers/antigravity.mjs";
export { legKg, loadFlightFactors, summarizeTravel, travelByMonth } from "./travel/flights.mjs";
export { otherByMonth } from "./other.mjs";
export { monthlySeries, roundToSum, shownFigures } from "./report/series.mjs";
export { FACTORS as EQUIVALENT_FACTORS, equivalents } from "./report/equivalents.mjs";
export { buildReport, publicReport } from "./report/build.mjs";
export { BUILTIN_SOURCES, loadSources, resolveSource } from "./sources/index.mjs";
export { renderHtml } from "./report/html.mjs";
export { loadProjectConfig, withSourceOptions } from "./config.mjs";
