// Number formats and printed text of the report. The command line, the page and the rounding of
// published figures all take their digits from this module, so one rule exists in one place.
// This module imports nothing from series.mjs (series.mjs imports it).

/** `value` rounded to 12 significant figures. This removes the error of binary arithmetic from a sum (0.1 + 99.85 gives 99.95, not 99.94999999999999). */
export const clean = (value) => (Number.isFinite(value) ? Number(value.toPrecision(12)) : value);

/**
 * `value` rounded to `digits` decimal places, half away from zero, on the shortest decimal form of the number
 * (the rule of the printer below). The report uses this one rounding everywhere, so a printed figure and a published figure agree at a tie.
 */
export const roundTo = (value, digits) =>
  Number(new Intl.NumberFormat("en-US", { useGrouping: false, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(clean(value))) + 0;

const tier = (v, kind) =>
  kind === "kwh" ? (v === 0 ? 3 : v < 0.01 ? Math.min(20, 1 - Math.floor(Math.log10(v))) : v < 10 ? 3 : v < 100 ? 1 : 0) : v < 10 ? 2 : v < 100 ? 1 : 0;

/**
 * Decimal places shown for a value. The places come from the size of the value after rounding, so 99.95 kWh
 * (which rounds to 100) has none, and 9.996 kg (which rounds to 10.0) has one.
 * For `kg`: two below 10, one below 100, none from 100.
 * For `kwh`: three below 10, one below 100, none from 100. Below 0.01 the figure has two significant figures,
 * so a small request does not show as 0.000. A value of 0 has three.
 */
export const digitsFor = (value, kind = "kg") => {
  const v = Math.abs(value);
  return tier(roundTo(v, tier(v, kind)), kind);
};

/**
 * Decimal places for the total of a row (a year, a month, or the whole report), by this rule: at most
 * `sumPlaces`, the most places of any source, because the row is a sum of shown source figures; and at least
 * the places of the grand total `all`, so that rows with a negative part still add up to it. Between these
 * limits the row has the places of its own size. `digits` gives the places for a size (default: kg).
 */
export const rowPlaces = (sumPlaces, value, all, digits = digitsFor) => Math.min(sumPlaces, Math.max(digits(value), digits(all)));

/** `rowPlaces` for a public report `pub`: the sources' places come from their shown totals. */
export const rowDigits = (pub, value) => rowPlaces(Math.max(0, ...pub.sources.map((s) => digitsFor(pub.totals[s].shown))), value, pub.totals.all.shown);

/** `value` with thousands separators and a fixed number of decimal places (default: `digitsFor(value, kind)`). */
export const formatNumber = (value, kind = "kg", { digits = digitsFor(value, kind) } = {}) =>
  clean(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** A whole number with thousands separators. */
export const n = (x) => x.toLocaleString("en-US");

/** `1 model request`, `2 model requests`. */
export const count = (x, one, many) => `${n(x)} ${x === 1 ? one : many}`;

/** True for the `info` of an AI use source: model requests above 0, a token count, and kWh numbers. A user's source can have its own `info`. */
export const isAiInfo = (i) => i?.model_requests > 0 && Number.isFinite(i.tokens) && ["low", "central", "high"].every((k) => Number.isFinite(i.kwh?.[k]));

/**
 * The AI use sources of a public report, in source order: [{ key, label, info }]. `label` is null when the
 * report has one AI source, so its text stays "AI use". With two or more, it is the source's label (or its key),
 * and a label that two AI sources share gets the key in parentheses.
 */
export function aiSources(pub) {
  const ais = Object.entries(pub.info ?? {}).filter(([, i]) => isAiInfo(i));
  const name = (k) => {
    const own = pub.labels && Object.hasOwn(pub.labels, k) ? pub.labels[k] : null;
    return own != null && String(own).trim() ? String(own) : k;
  };
  return ais.map(([key, info]) => {
    if (ais.length === 1) return { key, label: null, info };
    const shared = ais.some(([other]) => other !== key && name(other) === name(key));
    return { key, label: shared ? `${name(key)} (${key})` : name(key), info };
  });
}

/** The lines that `report` prints for a public report (publicReport in build.mjs), without notes. */
export function reportText(pub) {
  if (!pub.sources.length) return [`No emissions recorded up to ${pub.as_of}.`];
  const t = pub.totals;
  const kg = (x, digits = digitsFor(x)) => `${formatNumber(x, "kg", { digits })} kg CO2e`;
  const rd = (x) => rowDigits(pub, x);
  const range = (r, d = digitsFor(r.shown)) => (r.low === r.high ? "" : ` (${formatNumber(r.low, "kg", { digits: d })} to ${formatNumber(r.high, "kg", { digits: d })})`);
  const lines = [`Up to ${pub.as_of}`];
  for (const s of pub.sources) lines.push(`  ${pub.labels[s]}: ${kg(t[s].shown)}${range(t[s])}`);
  if (t.all) lines.push(`  Total: ${kg(t.all.shown, rd(t.all.shown))}${range(t.all, rd(t.all.shown))}`);
  for (const y of pub.years) lines.push(`  ${y.year}: ${kg(y.total, rd(y.total))}`);
  if (pub.equivalents) lines.push(pub.equivalents);
  // Each source that publishes model requests, whatever its key.
  for (const { label, info } of aiSources(pub)) lines.push(`${label ?? "AI use"}: ${count(info.model_requests, "model request", "model requests")}, ${n(info.tokens)} tokens.`);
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
