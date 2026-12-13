// Read every ledger of a project and build the report data.
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dedupeCalls } from "../ai/calls.mjs";
import { summarize } from "../ai/energy.mjs";
import { loadFlightFactors, travelByMonth } from "../travel/flights.mjs";
import { otherByMonth } from "../other.mjs";
import { monthlySeries, roundTo, shownFigures } from "./series.mjs";
import { equivalents } from "./equivalents.mjs";
import { readJson, readJsonl, readJsonlDir } from "../util/files.mjs";

export const AI = "ai_use";
export const AIR = "air_travel";
export const LABELS = { [AI]: "AI use", [AIR]: "Air travel" };

/** The AI energy factors, from the package or from `file`. */
export async function loadAiFactors(file = null) {
  return JSON.parse(await readFile(file ?? fileURLToPath(new URL("../../factors/ai-energy.json", import.meta.url)), "utf8"));
}

/** Every AI use row: the ledger files, plus the collector's live store when one is given. */
export async function readAiRows({ aiLedgerDir, aiLiveStore }) {
  const rows = aiLedgerDir ? await readJsonlDir(join(aiLedgerDir, "requests")) : [];
  const live = aiLiveStore ? await readJsonl(join(aiLiveStore, "events.jsonl")) : [];
  return { rows: [...rows, ...live], live: live.length };
}

/**
 * The report data for a project (settings from loadProjectConfig).
 * `today` ("YYYY-MM-DD") leaves out travel and other entries dated after it.
 */
export async function buildReport(cfg, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const aiFactors = await loadAiFactors(cfg.aiFactors);
  const { rows, live } = await readAiRows(cfg);
  const ai = summarize(dedupeCalls(rows), aiFactors);

  const travelLedger = cfg.travelLedger ? await readJson(cfg.travelLedger, { trips: [] }) : { trips: [] };
  const flightFactors = await loadFlightFactors(cfg);
  const air = travelByMonth(travelLedger, flightFactors, today);

  const otherLedger = cfg.otherLedger ? await readJson(cfg.otherLedger, { entries: [] }) : { entries: [] };
  const other = otherByMonth(otherLedger, today);

  const aiByMonth = Object.fromEntries(Object.entries(ai.by_month).filter(([m]) => m !== "unknown").map(([m, r]) => [m, r.kg_co2e]));
  // A source with nothing recorded is left out of the report.
  const recorded = (months) => Object.values(months).some((r) => r.central > 0);
  const sources = Object.fromEntries(Object.entries({ [AIR]: air, [AI]: aiByMonth, ...other }).filter(([, m]) => recorded(m)));
  const labels = { ...LABELS, ...Object.fromEntries(Object.keys(other).map((k) => [k, k])) };
  const series = monthlySeries(sources, today.slice(0, 7));
  const shown = shownFigures(series);
  return {
    name: cfg.name ?? null,
    today,
    labels,
    shown,
    equivalents: cfg.equivalents === false || !shown.totals.all ? null : equivalents(shown.totals.all.shown),
    ai: { summary: ai, live_records: live, factors: aiFactors },
    flight_factors: { version: flightFactors.version, source: flightFactors.source, url: flightFactors.url },
  };
}

/**
 * The part of a report that is safe to publish: shown (rounded) month and year totals per
 * source, the equivalents and the factor versions. No call, trip, leg, model or hour is in it.
 */
export function publicReport(r) {
  const s = r.ai.summary;
  return {
    name: r.name,
    as_of: r.today,
    unit: "kg CO2e",
    sources: r.shown.sources,
    labels: Object.fromEntries(r.shown.sources.map((k) => [k, r.labels[k]])),
    totals: r.shown.totals,
    years: r.shown.years,
    months: r.shown.months,
    equivalents: r.equivalents?.sentence ?? null,
    ai_use: {
      model_requests: s.total.calls,
      tokens: s.total.tokens,
      kwh: Object.fromEntries(Object.entries(s.total.kwh).map(([k, v]) => [k, roundTo(v, 3)])),
    },
    factors: { ai_energy: s.factors_version, flights: r.flight_factors.version },
  };
}
