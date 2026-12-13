// Source: AI use, from the AI use files and, optionally, a collector store.
//
// Options: dir (default "data/ai-use"; rows are read from <dir>/requests/*.jsonl),
//          liveStore (a collector store directory), factors (a copy of factors/ai-energy.json),
//          modelClasses (extra model classes, checked before the factor file's), label, key.
import { join } from "node:path";
import { dedupeCalls } from "../ai/calls.mjs";
import { summarize } from "../ai/energy.mjs";
import { loadAiFactors } from "../ai/factors.mjs";
import { roundTo } from "../report/series.mjs";
import { readJsonl, readJsonlDir } from "../util/files.mjs";

/** Every AI use row: the AI use files, plus the collector's store when one is given. */
export async function readAiRows({ dir, liveStore }) {
  const rows = dir ? await readJsonlDir(join(dir, "requests")) : [];
  const live = liveStore ? await readJsonl(join(liveStore, "events.jsonl")) : [];
  return { rows: [...rows, ...live], live: live.length };
}

export default {
  name: "ai-use",
  options: ["dir", "liveStore", "factors", "modelClasses"],
  async load({ options, resolve }) {
    const factors = await loadAiFactors(resolve(options.factors), options.modelClasses);
    const { rows, live } = await readAiRows({ dir: resolve(options.dir ?? "data/ai-use"), liveStore: resolve(options.liveStore) });
    const s = summarize(dedupeCalls(rows), factors);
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
        },
        factors: { ai_energy: s.factors_version },
        details: { summary: s, live_records: live },
      },
    ];
  },
};
