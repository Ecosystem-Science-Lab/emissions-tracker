// Source: entries with their own factors, one report line per category (docs/method-other.md).
//
// Options: ledger (default "data/other.json"), keyPrefix (default none).
import { otherByMonth } from "../other.mjs";
import { readJson } from "../util/files.mjs";

/** A report key from a category name: "Hotel nights" -> "hotel_nights". */
export const keyOf = (category) => String(category).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "other";

export default {
  name: "entries",
  async load({ options, resolve, today }) {
    const ledger = await readJson(resolve(options.ledger ?? "data/other.json"), { entries: [] });
    return Object.entries(otherByMonth(ledger, today)).map(([category, months]) => ({
      key: `${options.keyPrefix ?? ""}${keyOf(category)}`,
      label: category,
      months,
    }));
  },
};
