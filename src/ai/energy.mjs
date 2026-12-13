// Tokens to electricity and emissions. Factors: factors/ai-energy.json (see docs/method-ai.md).
import { num, toolOf } from "./calls.mjs";

export const SCENARIOS = /** @type {const} */ (["low", "central", "high"]);
const SUMMED = ["input", "cache_write", "cache_read", "output", "web_search", "web_fetch"];

/** The model class whose `match` pattern fits the model name. The factor file ends with a catch-all. */
export function classify(model, factors) {
  for (const c of factors.model_classes) if (new RegExp(c.match, "i").test(model)) return c;
  throw new Error(`No model class matches "${model}"`);
}

/** Watt-hours for one call under the low, central and high cache-read assumptions. */
export function callWh(call, factors) {
  const f = factors.wh_per_million_tokens;
  const mult = classify(call.model, factors).multiplier;
  const fixed = (num(call.input) * f.input + num(call.cache_write) * f.cache_write + num(call.output) * f.output) / 1e6;
  const read = (num(call.cache_read) * f.input) / 1e6;
  const r = factors.cache_read_ratio_to_input;
  return { low: (fixed + read * r.low) * mult, central: (fixed + read * r.central) * mult, high: (fixed + read * r.high) * mult };
}

const blank = () => ({
  calls: 0, input: 0, cache_write: 0, cache_read: 0, output: 0, web_search: 0, web_fetch: 0,
  wh: { low: 0, central: 0, high: 0 },
});

function add(row, call, wh) {
  row.calls += 1;
  for (const k of SUMMED) row[k] += num(call[k]);
  for (const s of SCENARIOS) row.wh[s] += wh[s];
}

function finish(row, gridFactor) {
  const kwh = { low: row.wh.low / 1000, central: row.wh.central / 1000, high: row.wh.high / 1000 };
  return {
    calls: row.calls, input: row.input, cache_write: row.cache_write, cache_read: row.cache_read, output: row.output,
    web_search: row.web_search, web_fetch: row.web_fetch,
    tokens: row.input + row.cache_write + row.cache_read + row.output,
    kwh,
    kg_co2e: { low: kwh.low * gridFactor, central: kwh.central * gridFactor, high: kwh.high * gridFactor },
  };
}

/**
 * Totals overall and by UTC day, month, hour, model and tool. Calls without a timestamp are
 * grouped under "unknown". Hourly totals reveal working hours: keep them out of public pages.
 * @param {Iterable<any>} calls @param {any} factors
 */
export function summarize(calls, factors) {
  const total = blank();
  const groups = { by_day: {}, by_month: {}, by_hour: {}, by_model: {}, by_tool: {} };
  let first = null;
  let last = null;
  let unlogged = 0;
  for (const c of calls) {
    const wh = callWh(c, factors);
    add(total, c, wh);
    const ts = typeof c.ts === "string" ? c.ts : "";
    add((groups.by_day[ts ? ts.slice(0, 10) : "unknown"] ??= blank()), c, wh);
    add((groups.by_month[ts ? ts.slice(0, 7) : "unknown"] ??= blank()), c, wh);
    add((groups.by_hour[ts ? ts.slice(0, 13) : "unknown"] ??= blank()), c, wh);
    add((groups.by_model[c.model] ??= blank()), c, wh);
    add((groups.by_tool[toolOf(c)] ??= blank()), c, wh);
    if (c.unlogged) unlogged++;
    if (ts) {
      if (!first || ts < first) first = ts;
      if (!last || ts > last) last = ts;
    }
  }
  const g = Number(factors.grid.kg_co2e_per_kwh);
  const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, finish(o[k], g)]));
  return {
    factors_version: String(factors.version),
    grid_kg_co2e_per_kwh: g,
    first_call: first,
    last_call: last,
    shortfall_records: unlogged,
    total: finish(total, g),
    by_day: sorted(groups.by_day),
    by_month: sorted(groups.by_month),
    by_hour: sorted(groups.by_hour),
    by_model: sorted(groups.by_model),
    by_tool: sorted(groups.by_tool),
  };
}
