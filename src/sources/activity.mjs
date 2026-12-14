// Source: one activity measured in a unit, times a factor per unit. Use it for car miles,
// train km, electricity, nights, shipments: anything with a quantity and a factor, without
// writing code.
//
// Options:
//   key, label          the report line (required)
//   file                JSON file: { "entries": [ { "date": "YYYY-MM-DD", "quantity": 120, "note": "..." } ] }
//                       or a CSV file with the columns date,quantity (other columns are ignored)
//   unit                for your records, e.g. "mile"
//   kg_co2e_per_unit    a number or { low, central, high }; an entry may give its own
//   factor_name, factor_version   published with the report (e.g. "EPA car 2026", "2026-08")
import { readFile } from "node:fs/promises";
import { dayOf, monthOf } from "../util/dates.mjs";
import { readJson } from "../util/files.mjs";

const range = (v) =>
  typeof v === "number" && Number.isFinite(v)
    ? { low: v, central: v, high: v }
    : v && [v.low, v.central, v.high].every(Number.isFinite)
      ? { low: v.low, central: v.central, high: v.high }
      : null;

/** Rows from a JSON file or a CSV file with a header row. */
export async function readActivity(file) {
  if (!file.toLowerCase().endsWith(".csv")) {
    const doc = await readJson(file, [], { strict: true });
    return Array.isArray(doc) ? doc : (doc.entries ?? []);
  }
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return [];
  }
  const [head, ...lines] = text.split(/\r?\n/).filter((l) => l.trim());
  const cols = (head ?? "").split(",").map((c) => c.trim().toLowerCase());
  return lines.map((l) => {
    const cells = l.split(",").map((c) => c.trim());
    const row = Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
    return { ...row, quantity: Number(row.quantity) };
  });
}

export default {
  name: "activity",
  options: ["file", "unit", "kg_co2e_per_unit", "factor_name", "factor_version"],
  async load({ options, resolve, today }) {
    if (!options.key || !options.file) throw new Error('The "activity" source needs "key" and "file"');
    const base = range(options.kg_co2e_per_unit);
    const months = {};
    for (const e of await readActivity(resolve(options.file))) {
      const date = String(e.date ?? "");
      const day = dayOf(date);
      const m = monthOf(date);
      if (!m || (day ? day > today : m > today.slice(0, 7))) continue;
      const f = range(e.kg_co2e_per_unit) ?? base;
      if (!f) throw new Error(`Activity "${options.key}": give kg_co2e_per_unit in the settings or on the entry dated ${date}`);
      if (!Number.isFinite(e.quantity) || e.quantity < 0) throw new Error(`Activity "${options.key}": the entry dated ${date} has no valid quantity`);
      const prev = months[m] ?? { low: 0, central: 0, high: 0 };
      months[m] = { low: prev.low + f.low * e.quantity, central: prev.central + f.central * e.quantity, high: prev.high + f.high * e.quantity };
    }
    return [
      {
        key: options.key,
        label: options.label ?? options.key,
        months,
        factors: options.factor_name ? { [options.factor_name]: String(options.factor_version ?? "") } : undefined,
      },
    ];
  },
};
