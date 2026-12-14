// Source: entries with their own factors, one report line per category (docs/method-other.md).
//
// Options: file (default "data/other.json"), keyPrefix (default none).
import { otherByMonth } from "../other.mjs";
import { readJson } from "../util/files.mjs";

/** A report key from a category name: "Hotel nights" -> "hotel_nights". A name of an Object.prototype member gets a final "_". */
export const keyOf = (category) => {
  const key = String(category).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "other";
  return key in Object.prototype ? `${key}_` : key;
};

export default {
  name: "entries",
  options: ["file", "keyPrefix"],
  async load({ options, resolve, today }) {
    const doc = await readJson(resolve(options.file ?? "data/other.json"), { entries: [] }, { strict: true });
    return Object.entries(otherByMonth(doc, today)).map(([category, months]) => ({
      key: `${options.keyPrefix ?? ""}${keyOf(category)}`,
      label: category,
      months,
    }));
  },
};
