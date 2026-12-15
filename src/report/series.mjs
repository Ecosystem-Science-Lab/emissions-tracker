// Monthly series across sources, and the rounded figures a public page shows.
//
// A source is one line of the report: AI use, air travel, or a category of other emissions.
// Each source is a map `{ "YYYY-MM": { low, central, high } }` in kg CO2e.

import { clean, digitsFor, roundTo, rowPlaces } from "./text.mjs";

export { roundTo };

const zero = () => ({ low: 0, central: 0, high: 0 });
const plus = (a, b) => ({ low: a.low + b.low, central: a.central + b.central, high: a.high + b.high });
const isMonth = (m) => /^\d{4}-\d{2}$/.test(m);

/** "YYYY-MM" for each month from `from` to `to`, both included. */
export function monthsBetween(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** A month with a central value at or below this size counts as 0, so rounding leftovers such as 0.1 + 0.2 - 0.3 add no line. */
export const ZERO_LIMIT = 1e-9;

/**
 * One row per month, from January of the earliest year with a value other than 0 to the later of
 * `endMonth` and the last month with a value other than 0: `{ month, values: { [source]: range }, total }`.
 * @param {Record<string, Record<string, { low: number, central: number, high: number }>>} sources
 * @param {string} endMonth "YYYY-MM"
 */
export function monthlySeries(sources, endMonth) {
  const keys = Object.keys(sources);
  const months = keys.flatMap((k) => Object.entries(sources[k]).filter(([m, r]) => isMonth(m) && r && Math.abs(r.central) > ZERO_LIMIT).map(([m]) => m)).sort();
  if (!months.length) return [];
  const end = months.at(-1) > endMonth ? months.at(-1) : endMonth;
  return monthsBetween(`${months[0].slice(0, 4)}-01`, end).map((month) => {
    const values = Object.fromEntries(keys.map((k) => [k, sources[k][month] ?? zero()]));
    return { month, values, total: Object.values(values).reduce(plus, zero()) };
  });
}

/**
 * Round `values` to `digits` decimal places so that the rounded values add up to `target`
 * (largest-remainder rounding). `target` is in units of the last place; it defaults to the sum
 * of `values` rounded to the same places. Each value moves by less than one unit in the last place.
 */
export function roundToSum(values, digits, target) {
  const k = 10 ** digits;
  const scaled = values.map((v) => clean(v * k));
  const floors = scaled.map((v) => Math.floor(v + 1e-9));
  const want = target ?? roundTo(scaled.reduce((a, b) => a + b, 0), 0);
  let rest = want - floors.reduce((a, b) => a + b, 0);
  const byRemainder = scaled.map((v, i) => i).sort((a, b) => scaled[b] - floors[b] - (scaled[a] - floors[a]) || a - b);
  for (let round = 0; rest > 0 && round < 2; round++) {
    for (const i of byRemainder) {
      if (rest <= 0) break;
      floors[i] += 1;
      rest -= 1;
    }
  }
  return floors.map((f) => f / k);
}

/**
 * The shown ends of a range, rounded on one path with the shown central figure so that
 * low <= central <= high always holds. When an end equals the central estimate (air travel has no
 * upper scenario, and an entry can have no range), the two shown numbers are equal.
 */
function rangeEnds(shown, rawCentral, rawLow, rawHigh, digits) {
  const equal = (end) => Math.abs(end - rawCentral) <= 1e-9 * Math.max(1, Math.abs(rawCentral));
  const low = equal(rawLow) ? shown : Math.min(roundTo(rawLow, digits), shown);
  const high = equal(rawHigh) ? shown : Math.max(roundTo(rawHigh, digits), shown);
  return { low, high };
}

/**
 * The figures to publish, in one rounding hierarchy. Only rounded values come out.
 *
 * Why: a precise monthly figure can reveal more than a total. The air travel factor per
 * passenger-km is published, so an unrounded month of air travel gives the distance flown.
 *
 * For each source the grand total is rounded once, to the places `digits` gives for its size.
 * The years are rounded so that they add up to the shown grand total, and the months of each
 * year so that they add up to the shown year. The total of a month, a year or everything is
 * the sum of its shown parts, so a reader who checks the sum sees it agree. Ranges are rounded
 * to the places of their total.
 *
 * Returns `{ sources, totals, years, months }`:
 *  - `totals`: `{ [source]: { shown, low, high }, all: { shown, low, high } }` (no source has the key `all`);
 *  - `years`: `{ year, values: { [source]: n }, total, low, high, digits: { [source]: n } }`;
 *  - `months`: `{ month, values, total, digits }`.
 */
export function shownFigures(series, { digits = (n) => digitsFor(n, "kg") } = {}) {
  const sources = series.length ? Object.keys(series[0].values) : [];
  if (sources.includes("all")) throw new Error('A source has the key "all", which shownFigures uses for the grand total');
  const years = [...new Set(series.map((r) => r.month.slice(0, 4)))];
  const sumOf = (rows, src, key = "central") => rows.reduce((n, r) => n + (src === null ? r.total[key] : r.values[src][key]), 0);
  const grand = {};
  const places = {};
  for (const s of sources) {
    const raw = sumOf(series, s);
    places[s] = digits(raw);
    grand[s] = roundTo(raw, places[s]);
  }
  const yearIdx = years.map((year) => ({ year, idx: series.map((r, i) => (r.month.startsWith(year) ? i : -1)).filter((i) => i >= 0) }));
  const monthRows = series.map((r) => ({ month: r.month, values: {}, total: 0, digits: { ...places } }));
  const yearRows = yearIdx.map(({ year }) => ({ year, values: {}, total: 0, low: 0, high: 0, digits: { ...places } }));
  for (const s of sources) {
    const k = 10 ** places[s];
    const shownYears = roundToSum(yearIdx.map(({ idx }) => sumOf(idx.map((i) => series[i]), s)), places[s], Math.round(grand[s] * k));
    yearIdx.forEach(({ idx }, y) => {
      yearRows[y].values[s] = shownYears[y];
      const shownMonths = roundToSum(idx.map((i) => series[i].values[s].central), places[s], Math.round(shownYears[y] * k));
      idx.forEach((i, j) => {
        monthRows[i].values[s] = shownMonths[j];
      });
    });
  }
  const sumShown = (values) => roundTo(sources.reduce((n, s) => n + values[s], 0), 2);
  const all = sumShown(grand);
  const sumPlaces = Math.max(0, ...Object.values(places));
  yearIdx.forEach(({ idx }, y) => {
    const row = yearRows[y];
    row.total = sumShown(row.values);
    for (const i of idx) monthRows[i].total = sumShown(monthRows[i].values);
    const rows = idx.map((i) => series[i]);
    Object.assign(row, rangeEnds(row.total, sumOf(rows, null), sumOf(rows, null, "low"), sumOf(rows, null, "high"), rowPlaces(sumPlaces, row.total, all, digits)));
  });
  const totals = {};
  for (const s of sources) totals[s] = { shown: grand[s], ...rangeEnds(grand[s], sumOf(series, s), sumOf(series, s, "low"), sumOf(series, s, "high"), places[s]) };
  totals.all = { shown: all, ...rangeEnds(all, sumOf(series, null), sumOf(series, null, "low"), sumOf(series, null, "high"), rowPlaces(sumPlaces, all, all, digits)) };
  return { sources, totals, years: yearRows, months: monthRows };
}
