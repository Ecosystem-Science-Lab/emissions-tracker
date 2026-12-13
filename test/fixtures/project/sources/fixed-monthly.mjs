// A custom source used by the tests: the same figure every month in a range.
export default {
  name: "fixed-monthly",
  load({ options }) {
    const months = {};
    for (let m = options.from; m <= options.to; m = next(m)) months[m] = { low: options.kg_per_month, central: options.kg_per_month, high: options.kg_per_month };
    return [{ key: options.key, label: options.label, months, info: { months_counted: Object.keys(months).length } }];
  },
};
function next(ym) {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
