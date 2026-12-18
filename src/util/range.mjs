// Ranges: { low, central, high } in the same unit. Each source gives its monthly values as ranges.

/** A range with all three values 0. */
export const zero = () => ({ low: 0, central: 0, high: 0 });

/** The sum of two ranges. */
export const plus = (a, b) => ({ low: a.low + b.low, central: a.central + b.central, high: a.high + b.high });

/** Each value of the range times `k`. */
export const times = (r, k) => ({ low: r.low * k, central: r.central * k, high: r.high * k });

/** A number (the same for all three values) or { low, central, high } of finite numbers, as a range; else null. */
export function toRange(v) {
  if (typeof v === "number" && Number.isFinite(v)) return { low: v, central: v, high: v };
  if (v && typeof v === "object" && [v.low, v.central, v.high].every(Number.isFinite)) return { low: v.low, central: v.central, high: v.high };
  return null;
}
