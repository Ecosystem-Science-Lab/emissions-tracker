// Source: AI use, from the AI use files and, optionally, a collector store.
//
// Options: dir (default "data/ai-use"; rows are read from <dir>/requests/*.jsonl),
//          liveStore (a collector store directory), factors (a copy of factors/ai-energy.json),
//          modelClasses (extra model classes, checked before the factor file's),
//          region (the grid of the data center, when the provider guarantees one), label, key.
// A request dated after the report date (the context's `today`) is left out. So is a request with no valid
// time (it is in no month); info.undated_model_requests counts those. A row with no model is left out too;
// info.records_without_model counts those.
// Public figures (info): requests, tokens, kWh, the four parts in kg CO2e and as whole percents
// (kg_co2e_share_percent, from the unrounded parts), the grid with its year, and the number of
// requests whose model no pattern matches, the undated_model_requests count, and the records_without_model count.
import { join } from "node:path";
import { dedupeCalls } from "../ai/calls.mjs";
import { summarize } from "../ai/energy.mjs";
import { loadAiFactors } from "../ai/factors.mjs";
import { roundTo, roundToSum } from "../report/series.mjs";
import { dayOf } from "../util/dates.mjs";
import { readJsonl, readJsonlDir } from "../util/files.mjs";

/** Every AI use row: the AI use files, plus the collector's store when one is given. */
export async function readAiRows({ dir, liveStore }) {
  const rows = dir ? await readJsonlDir(join(dir, "requests")) : [];
  const live = liveStore ? await readJsonl(join(liveStore, "events.jsonl")) : [];
  return { rows: [...rows, ...live], live: live.length };
}

/** Each part of the AI figure as a whole percent of the total; the percents add up to 100. Parts of 0 are left out. */
function sharePercent(parts) {
  const keys = Object.keys(parts).filter((k) => parts[k] > 0);
  const total = keys.reduce((n, k) => n + parts[k], 0);
  if (!(total > 0)) return undefined;
  const shares = roundToSum(keys.map((k) => (parts[k] / total) * 100), 0, 100);
  return Object.fromEntries(keys.map((k, i) => [k, shares[i]]));
}

/** A time is valid when it is text that starts with a real calendar day YYYY-MM-DD and that Date.parse reads. */
const hasTime = (c) => dayOf(c.ts) !== null && !Number.isNaN(Date.parse(c.ts));

export default {
  name: "ai-use",
  options: ["dir", "liveStore", "factors", "modelClasses", "region"],
  async load({ options, resolve, today }) {
    const factors = await loadAiFactors(resolve(options.factors), options.modelClasses, options.region);
    const { rows, live } = await readAiRows({ dir: resolve(options.dir ?? "data/ai-use"), liveStore: resolve(options.liveStore) });
    // A request with no valid time is in no month, so the report leaves it out and counts it. A request dated after
    // the report date is left out, like a flight or an entry dated after it. The date is the first 10 characters of the time.
    const modelless = rows.filter((r) => !r || !r.model).length;
    const unique = dedupeCalls(rows);
    const dated = unique.filter(hasTime);
    const counted = dated.filter((c) => !(c.ts.slice(0, 10) > today));
    const s = summarize(counted, factors);
    const months = Object.fromEntries(Object.entries(s.by_month).filter(([m]) => m !== "unknown").map(([m, r]) => [m, r.kg_co2e]));
    return [
      {
        key: options.key ?? "ai_use",
        label: options.label ?? "AI use",
        months,
        info: {
          model_requests: s.total.calls,
          tokens: s.total.tokens,
          kwh: Object.fromEntries(Object.entries(s.total.kwh).map(([k, v]) => [k, roundTo(v, 3)])),
          kg_co2e_parts: Object.fromEntries(Object.entries(s.total.kg_co2e_parts).map(([k, v]) => [k, roundTo(v, 3)])),
          kg_co2e_share_percent: sharePercent(s.total.kg_co2e_parts),
          grid: { id: factors.grid.id, name: factors.grid.name ?? null, g_co2e_per_kwh: roundTo(factors.grid.kg_co2e_per_kwh * 1000, 1), year: factors.grid.year ?? null },
          undated_model_requests: unique.length - dated.length,
          records_without_model: modelless,
          unplaced_model_requests: s.unplaced_models.reduce((n, m) => n + s.by_model[m].calls, 0),
        },
        factors: { ai_energy: s.factors_version },
        details: { summary: s, live_records: live },
      },
    ];
  },
};
