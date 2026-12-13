// Example custom source: electricity from utility bills that cross month boundaries.
// Each bill's kWh is split across its days, then multiplied by a grid factor.
//
// Use it from emissions-tracker.json:
//   { "module": "./sources/electricity-bills.mjs", "key": "office_electricity",
//     "label": "Office electricity", "bills": "data/electricity.csv", "kg_co2e_per_kwh": 0.3497 }
//
// The CSV has the columns period_start,period_end,kwh (dates as YYYY-MM-DD, both days included).
import { readFile } from "node:fs/promises";

const DAY = 86400000;

export default {
  name: "electricity-bills",
  async load({ options, resolve, today }) {
    const factor = options.kg_co2e_per_kwh;
    if (!Number.isFinite(factor)) throw new Error('electricity-bills needs "kg_co2e_per_kwh"');
    const text = await readFile(resolve(options.bills), "utf8");
    const [, ...rows] = text.split(/\r?\n/).filter((l) => l.trim());
    const months = {};
    let kwhTotal = 0;
    for (const row of rows) {
      const [start, end, kwh] = row.split(",").map((c) => c.trim());
      const from = Date.parse(`${start}T00:00:00Z`);
      const to = Date.parse(`${end}T00:00:00Z`);
      const days = Math.round((to - from) / DAY) + 1;
      for (let t = from; t <= to; t += DAY) {
        const day = new Date(t).toISOString().slice(0, 10);
        if (day > today) break;
        const kg = (Number(kwh) / days) * factor;
        const m = day.slice(0, 7);
        months[m] = { low: (months[m]?.low ?? 0) + kg, central: (months[m]?.central ?? 0) + kg, high: (months[m]?.high ?? 0) + kg };
        kwhTotal += Number(kwh) / days;
      }
    }
    return [
      {
        key: options.key ?? "electricity",
        label: options.label ?? "Electricity",
        months,
        info: { kwh: Math.round(kwhTotal) },
        factors: { grid_electricity: String(factor) },
      },
    ];
  },
};
