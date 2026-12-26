// Tokens to electricity and emissions. Factors: factors/ai-energy.json (see docs/method-ai.md).
import { num, toolOf } from "./calls.mjs";
import { classify } from "./classes.mjs";
import { zero } from "../util/range.mjs";

export { classify };
export const SCENARIOS = /** @type {const} */ (["low", "central", "high"]);
export const PARTS = /** @type {const} */ (["electricity", "hardware", "construction", "training"]);
const SUMMED = ["input", "cache_write", "cache_read", "output", "web_search", "web_fetch"];

/**
 * The estimate for one request. Effective tokens are the output tokens that would use the same
 * accelerator energy as this request's mix of token types:
 *   (output + 0.30 x (input + cache write) + W x cache read) / 1.339
 * W is the weight of a cache-read token. It increases with the length of the reply, because the
 * model reads the whole cached history again for each token that it writes:
 *   W = cache_read + cache_read_per_output_token x output, with output counted up to max_reply_tokens
 * A class can have its own two values.
 * Electricity, server manufacture and data center construction are charged on effective tokens;
 * model training is charged on all tokens. `parts` splits the central kg CO2e.
 */
export function callEstimate(call, factors) {
  const placed = classify(call.model, factors);
  const c = factors.classes[placed.class];
  const w = factors.token_weights;
  const g = Number(factors.grid.kg_co2e_per_kwh);
  const billed = num(call.input) + num(call.cache_write) + num(call.cache_read) + num(call.output);
  const fixed = num(call.output) * w.output + num(call.input) * w.input + num(call.cache_write) * w.cache_write;
  // A session total covers many replies, so its output is not the length of one reply.
  const reply = call.unlogged ? (w.session_total_reply_tokens ?? 0) : Math.min(num(call.output), w.max_reply_tokens ?? 0);
  const weights = c.cache_read ? c : w;
  const training = (billed / 1e6) * c.training_kg_co2e_per_million_billed_tokens;
  const out = { class: placed.class, placed: placed.placed, effective_tokens: {}, kwh: {}, kg_co2e: {}, parts: {} };
  for (const s of SCENARIOS) {
    const cacheRead = weights.cache_read[s] + (weights.cache_read_per_output_token?.[s] ?? 0) * reply;
    const eff = (fixed + num(call.cache_read) * cacheRead) / w.divisor;
    const kwh = (eff / 1e6) * c.kwh_per_million_effective_tokens[s];
    const hardware = (eff / 1e6) * c.embodied_kg_co2e_per_million_effective_tokens[s];
    const construction = (eff / 1e6) * c.construction_kg_co2e_per_million_effective_tokens[s];
    out.effective_tokens[s] = eff;
    out.kwh[s] = kwh;
    out.kg_co2e[s] = kwh * g + hardware + construction + training;
    if (s === "central") out.parts = { electricity: kwh * g, hardware, construction, training };
  }
  return out;
}

const blank = () => ({
  calls: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, web_search: 0, web_fetch: 0,
  kwh: zero(), kg_co2e: zero(), parts: { electricity: 0, hardware: 0, construction: 0, training: 0 },
});

function add(row, call, e) {
  row.calls += 1;
  for (const k of SUMMED) row[k] += num(call[k]);
  for (const s of SCENARIOS) {
    row.kwh[s] += e.kwh[s];
    row.kg_co2e[s] += e.kg_co2e[s];
  }
  for (const p of PARTS) row.parts[p] += e.parts[p];
}

const finish = (row) => ({
  calls: row.calls, input: row.input, cache_write: row.cache_write, cache_read: row.cache_read, output: row.output,
  web_search: row.web_search, web_fetch: row.web_fetch,
  tokens: row.input + row.cache_write + row.cache_read + row.output,
  kwh: row.kwh,
  kg_co2e: row.kg_co2e,
  kg_co2e_parts: row.parts,
});

/**
 * Totals overall and by UTC day, month, hour, model, model class and tool. Calls without a
 * timestamp are grouped under "unknown". Hourly totals reveal working hours: keep them out of
 * public pages. `unplaced_models` lists the model names that no pattern matched; they take the
 * highest class.
 * @param {Iterable<any>} calls @param {any} factors
 */
export function summarize(calls, factors) {
  const total = blank();
  // Groups have no prototype, so a model or tool named "__proto__" or "constructor" is an ordinary key.
  const groups = Object.fromEntries(["by_day", "by_month", "by_hour", "by_model", "by_class", "by_tool"].map((g) => [g, Object.create(null)]));
  const unplaced = new Set();
  let first = null;
  let last = null;
  let unlogged = 0;
  for (const c of calls) {
    const e = callEstimate(c, factors);
    add(total, c, e);
    const ts = typeof c.ts === "string" ? c.ts : "";
    add((groups.by_day[ts ? ts.slice(0, 10) : "unknown"] ??= blank()), c, e);
    add((groups.by_month[ts ? ts.slice(0, 7) : "unknown"] ??= blank()), c, e);
    add((groups.by_hour[ts ? ts.slice(0, 13) : "unknown"] ??= blank()), c, e);
    add((groups.by_model[c.model] ??= blank()), c, e);
    add((groups.by_class[e.class] ??= blank()), c, e);
    add((groups.by_tool[toolOf(c)] ??= blank()), c, e);
    if (!e.placed) unplaced.add(String(c.model));
    if (c.unlogged) unlogged++;
    if (ts) {
      if (!first || ts < first) first = ts;
      if (!last || ts > last) last = ts;
    }
  }
  const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, finish(o[k])]));
  return {
    factors_version: String(factors.version),
    grid_id: String(factors.grid.id),
    grid_kg_co2e_per_kwh: Number(factors.grid.kg_co2e_per_kwh),
    first_call: first,
    last_call: last,
    shortfall_records: unlogged,
    unplaced_models: [...unplaced].sort(),
    total: finish(total),
    by_day: sorted(groups.by_day),
    by_month: sorted(groups.by_month),
    by_hour: sorted(groups.by_hour),
    by_model: sorted(groups.by_model),
    by_class: sorted(groups.by_class),
    by_tool: sorted(groups.by_tool),
  };
}
