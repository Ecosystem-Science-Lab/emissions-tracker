// Other emissions, entered by hand with their own factor (docs/method-other.md).
//
// File: { "entries": [ { "date": "2026-03-14", "category": "Hotel nights", "description": "...",
//                          "quantity": 3, "unit": "room-night", "kg_co2e_per_unit": 10.4, "factor_source": "..." } ] }
// An entry gives either `kg_co2e` (a number, or { low, central, high }), or `quantity` and
// `kg_co2e_per_unit` (a number, or { low, central, high }). Each category becomes its own source
// in the report.
import { dayOf, monthOf } from "./util/dates.mjs";

const range = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return { low: v, central: v, high: v };
  if (v && typeof v === "object" && [v.low, v.central, v.high].every(Number.isFinite)) return { low: v.low, central: v.central, high: v.high };
  return null;
};

/** kg CO2e of one entry as { low, central, high }. Throws for an entry that cannot be counted. */
export function entryKg(e) {
  const direct = range(e.kg_co2e);
  if (direct) return direct;
  const per = range(e.kg_co2e_per_unit);
  if (per && Number.isFinite(e.quantity) && e.quantity >= 0) {
    return { low: per.low * e.quantity, central: per.central * e.quantity, high: per.high * e.quantity };
  }
  throw new Error(`Entry "${e.description ?? e.category ?? "?"}" needs kg_co2e, or quantity and kg_co2e_per_unit`);
}

/**
 * `{ category: { "YYYY-MM": { low, central, high } } }`, leaving out entries dated after `today`.
 * The objects have no prototype, so any category name is a plain key.
 */
export function otherByMonth(doc, today = "9999-12-31") {
  const out = Object.create(null);
  for (const e of doc?.entries ?? []) {
    const date = String(e.date ?? "");
    const day = dayOf(date);
    const m = monthOf(date);
    if (!m || (day ? day > today : m > today.slice(0, 7))) continue;
    if (!e.category) throw new Error(`An entry dated ${date} has no category`);
    const kg = entryKg(e);
    const months = (out[e.category] ??= Object.create(null));
    const prev = months[m] ?? { low: 0, central: 0, high: 0 };
    months[m] = { low: prev.low + kg.low, central: prev.central + kg.central, high: prev.high + kg.high };
  }
  return out;
}
