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
// Notes (kept private, printed by `report`): missing_file (the settings give dir and <dir>/requests is not a folder), undated_requests, records_without_model and unplaced_models.
import { join } from "node:path";
import { dedupeCalls } from "../ai/calls.mjs";
import { summarize } from "../ai/energy.mjs";
import { loadAiFactors } from "../ai/factors.mjs";
import { roundTo, roundToSum } from "../report/series.mjs";
import { digitsFor } from "../report/text.mjs";
import { dayOf } from "../util/dates.mjs";
import { isFolder, readJsonl, readJsonlDir } from "../util/files.mjs";
import { missingFolderNote } from "./file-notes.mjs";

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

/** The note for models that no class pattern matches, or null when every model has a class. */
export function unplacedModelsNote(summary) {
  const models = summary?.unplaced_models ?? [];
  if (!models.length) return null;
  return { code: "unplaced_models", count: models.length, text: `No model class matches: ${models.join(", ")}. The report uses the frontier class for these models. To give a model another class, add modelClasses to the ai-use source (docs/extending.md).` };
}

/** The notes of the AI use line: what the report leaves out, and the models that have no class. */
function aiNotes({ missing, undated, modelless, summary }) {
  const notes = missing ? [missing] : [];
  if (undated > 0) notes.push({ code: "undated_requests", count: undated, text: `The report leaves out ${undated} AI ${undated === 1 ? "request that has" : "requests that have"} no valid time.` });
  if (modelless > 0) notes.push({ code: "records_without_model", count: modelless, text: `The report leaves out ${modelless} AI ${modelless === 1 ? "record that has" : "records that have"} no model name.` });
  const unplaced = unplacedModelsNote(summary);
  if (unplaced) notes.push(unplaced);
  return notes;
}

/** A time is valid when it is text that starts with a real calendar day YYYY-MM-DD and that Date.parse reads. */
const hasTime = (c) => dayOf(c.ts) !== null && !Number.isNaN(Date.parse(c.ts));

/** A value as an error line shows it: true, 5, a list or an object. */
const shown = (v) => (Array.isArray(v) ? "a list" : v !== null && typeof v === "object" ? "an object" : String(v));

/** A path option that is true, a number, a list or an object stops with a line that names the option. False, 0, empty text and null pass. */
function checkPath(options, name, what, source) {
  const v = options[name];
  if (v && typeof v !== "string") throw new Error(`${source} has "${name}": ${shown(v)}. "${name}" must be the path of a ${what}, as text.`);
}

/**
 * The folder of AI use files that an ai-use source reads, or null when its dir is false, 0 or empty.
 * A dir of another type stops with a line that starts with `source`.
 */
export function aiUseDir(options, resolve, source = 'An "ai-use" source') {
  checkPath(options, "dir", "folder", source);
  return resolve(options.dir ?? "data/ai-use");
}

export default {
  name: "ai-use",
  options: ["dir", "liveStore", "factors", "modelClasses", "region"],
  async load({ options, resolve, today, config }) {
    const source = config?.file ? `An "ai-use" source in ${config.file}` : 'An "ai-use" source';
    const dir = aiUseDir(options, resolve, source);
    checkPath(options, "factors", "file", source);
    checkPath(options, "liveStore", "folder", source);
    const factors = await loadAiFactors(resolve(options.factors), options.modelClasses, options.region);
    const { rows, live } = await readAiRows({ dir, liveStore: resolve(options.liveStore) });
    // Only a dir that the settings give can be a typing error. The default folder gives no note.
    const missing = options.dir && dir && !(await isFolder(join(dir, "requests"))) ? missingFolderNote(join(options.dir, "requests"), join(dir, "requests")) : null;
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
          kwh: Object.fromEntries(Object.entries(s.total.kwh).map(([k, v]) => [k, roundTo(v, digitsFor(s.total.kwh.central, "kwh"))])),
          kg_co2e_parts: Object.fromEntries(Object.entries(s.total.kg_co2e_parts).map(([k, v]) => [k, roundTo(v, 3)])),
          kg_co2e_share_percent: sharePercent(s.total.kg_co2e_parts),
          grid: { id: factors.grid.id, name: factors.grid.name ?? null, g_co2e_per_kwh: roundTo(factors.grid.kg_co2e_per_kwh * 1000, 1), year: factors.grid.year ?? null },
          undated_model_requests: unique.length - dated.length,
          records_without_model: modelless,
          unplaced_model_requests: s.unplaced_models.reduce((n, m) => n + s.by_model[m].calls, 0),
        },
        factors: { ai_energy: s.factors_version },
        details: { summary: s, live_records: live },
        notes: aiNotes({ missing, undated: unique.length - dated.length, modelless, summary: s }),
      },
    ];
  },
};
