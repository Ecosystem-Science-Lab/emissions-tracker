// Number formats and printed text of the report. The command line, the page and the rounding of
// published figures all take their digits from this module, so one rule exists in one place.
// This module imports nothing from series.mjs (series.mjs imports it).

/**
 * Decimal places shown for a value of this size. For `kg`: two below 10, one below 100, none from 100.
 * For `kwh`: three below 10, one below 100, none from 100.
 */
export const digitsFor = (value, kind = "kg") => (kind === "kwh" ? (value < 10 ? 3 : value < 100 ? 1 : 0) : value < 10 ? 2 : value < 100 ? 1 : 0);

/** `value` with thousands separators and a fixed number of decimal places (default: `digitsFor(value, kind)`). */
export const formatNumber = (value, kind = "kg", { digits = digitsFor(value, kind) } = {}) =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** A whole number with thousands separators. */
export const n = (x) => x.toLocaleString("en-US");

/** `1 model request`, `2 model requests`. */
export const count = (x, one, many) => `${n(x)} ${x === 1 ? one : many}`;

/** True for the `info` of an AI use source: model requests above 0, a token count, and kWh numbers. A user's source can have its own `info`. */
export const isAiInfo = (i) => i?.model_requests > 0 && Number.isFinite(i.tokens) && ["low", "central", "high"].every((k) => Number.isFinite(i.kwh?.[k]));

/** The lines that `report` prints for a public report (publicReport in build.mjs), without notes. */
export function reportText(pub) {
  if (!pub.sources.length) return [`No emissions recorded up to ${pub.as_of}.`];
  const t = pub.totals;
  const kg = (x) => `${formatNumber(x)} kg CO2e`;
  const range = (r) => (r.low === r.high ? "" : ` (${formatNumber(r.low, "kg", { digits: digitsFor(r.shown) })} to ${formatNumber(r.high, "kg", { digits: digitsFor(r.shown) })})`);
  const lines = [`Up to ${pub.as_of}`];
  for (const s of pub.sources) lines.push(`  ${pub.labels[s]}: ${kg(t[s].shown)}${range(t[s])}`);
  if (t.all) lines.push(`  Total: ${kg(t.all.shown)}${range(t.all)}`);
  for (const y of pub.years) lines.push(`  ${y.year}: ${kg(y.total)}`);
  if (pub.equivalents) lines.push(pub.equivalents);
  // Each source that publishes model requests, whatever its key.
  for (const ai of Object.values(pub.info ?? {})) {
    if (isAiInfo(ai)) lines.push(`AI use: ${count(ai.model_requests, "model request", "model requests")}, ${n(ai.tokens)} tokens.`);
  }
  return lines;
}

/**
 * The texts of the report notes, in print order: source order, with the `unplaced_models` notes
 * last. (The earlier report printed the counts of every source first, then the unplaced models of
 * every source. Issue 19 can remove this order.)
 */
export function noteLines(notes) {
  const last = (note) => note.code === "unplaced_models";
  return [...notes.filter((note) => !last(note)), ...notes.filter(last)].map((note) => note.text);
}
