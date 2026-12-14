// The one date rule for every source.

/** "YYYY-MM-DD" when `value` is text that starts with a real calendar day, else null. 2026-02-30 and 2026-13-01 give null. */
export function dayOf(value) {
  const m = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(value) : null;
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate() ? m[0] : null;
}

/** "YYYY-MM" for a real day (as `dayOf`) or for text that is exactly a month "YYYY-MM" with month 01 to 12, else null. */
export function monthOf(value) {
  return dayOf(value)?.slice(0, 7) ?? (typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null);
}
