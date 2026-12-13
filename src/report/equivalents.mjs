// Everyday equivalents of a total, and the published factors behind them.
// To update a factor, change it here, check it against its page, and update docs/method-other.md.

export const FACTORS = {
  /** Miles driven by an average gasoline passenger vehicle. Covers CO2, CH4 and N2O, so it fits a CO2e total. */
  car: {
    value: 3.93e-4,
    unit: "metric tons CO₂e per mile",
    kgPerMile: 0.393,
    kmPerMile: 1.609344,
    year: 2026,
    note: "average gasoline passenger vehicle, 22.8 miles per gallon (2022 US fleet)",
    source: "US EPA. Greenhouse Gas Equivalencies Calculator, calculations and references (page updated 4 August 2026), section Miles driven by the average gasoline-powered passenger vehicle.",
    url: "https://www.epa.gov/energy/greenhouse-gas-equivalencies-calculator-calculations-and-references",
  },
  /** CO2 from fossil fuels and industry per person, world average. Covers CO2 only. */
  person: {
    value: 4.737,
    unit: "metric tons CO₂ per person per year",
    kgPerYear: 4737,
    dataYear: 2025,
    year: 2026,
    note: "world average, fossil fuels and industry, without land-use change",
    source: "Global Carbon Budget (2026), via Our World in Data. CO₂ emissions per capita, world, 2025.",
    url: "https://ourworldindata.org/grapher/co-emissions-per-capita",
  },
};

/** Two significant figures, from the decimal text so that no float noise remains (7.6, not 7.6000000000000005). */
export const sig2 = (n) => (n > 0 ? Number(n.toPrecision(2)) : 0);

const whole = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 20 });
const plural = (n, unit) => `${whole(n)} ${unit}${n === 1 ? "" : "s"}`;

/**
 * The equivalents of `totalKg` kg CO2e, as text for the page, each rounded to two significant figures:
 *  - driving about N miles (and km) in an average gasoline passenger car;
 *  - the CO2 that one average person in the world emits in about N months, or in N days when that is under a month.
 * An equivalent that would read as less than 1 of its unit (under 1 mile, under 1 day) is left out. `sentence` is
 * null when both are left out. `caveat` states that the person figure counts CO2 only, and is null without it.
 * `segments` is the sentence in pieces: plain text, and computed quantities `{ value, text }` (the number and its
 * unit), for pages that style numbers apart from text.
 */
export function equivalents(totalKg) {
  const miles = sig2(totalKg / FACTORS.car.kgPerMile);
  const km = sig2((totalKg / FACTORS.car.kgPerMile) * FACTORS.car.kmPerMile);
  const months = sig2((12 * totalKg) / FACTORS.person.kgPerYear);
  const days = sig2((365 * totalKg) / FACTORS.person.kgPerYear);
  const car = miles >= 1 ? [`driving about `, { value: miles, text: `${whole(miles)} miles` }, ` (`, { value: km, text: `${whole(km)} km` }, `) in an average gasoline passenger car`] : null;
  let person = null;
  if (months >= 1) person = { value: months, text: plural(months, "month") };
  else if (days >= 1) person = { value: days, text: plural(days, "day") };
  const personParts = person ? [`the CO₂ that one average person in the world emits in about `, person] : null;
  /** @type {(string | { value: number, text: string })[]} */
  const segments = [];
  if (car || personParts) {
    segments.push("These emissions equal ");
    if (car) segments.push(...car);
    if (car && personParts) segments.push(", and ");
    if (personParts) segments.push(...personParts);
    segments.push(".");
  }
  // Adjacent pieces of plain text become one, so the page renders one text node between two quantities.
  /** @type {(string | { value: number, text: string })[]} */
  const merged = [];
  for (const x of segments) {
    const last = merged.length - 1;
    if (typeof x === "string" && last >= 0 && typeof merged[last] === "string") merged[last] += x;
    else merged.push(x);
  }
  return {
    sentence: segments.length ? segments.map((x) => (typeof x === "string" ? x : x.text)).join("") : null,
    segments: merged,
    caveat: person ? "The figure for one person counts CO₂ only." : null,
  };
}
