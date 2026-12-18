// Source: entries with their own factors, one report line per category (docs/method-other.md).
//
// Options: file (default "data/other.json"), keyPrefix (default none).
import { otherByMonth } from "../other.mjs";
import { monthOf } from "../util/dates.mjs";
import { readJson } from "../util/files.mjs";
import { MISSING, missingFileNote, undatedNote } from "./file-notes.mjs";
import { checkPath, sourceIn } from "./path-options.mjs";

/** A report key from a category name: "Hotel nights" -> "hotel_nights". */
export const keyOf = (category) => String(category).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "other";

export default {
  name: "entries",
  options: ["file", "keyPrefix"],
  async load({ options, resolve, today, config }) {
    checkPath(options, "file", "file", sourceIn("entries", config), { none: false });
    const file = resolve(options.file ?? "data/other.json");
    const read = await readJson(file, { missing: MISSING });
    const doc = read === MISSING || read === null ? { entries: [] } : read;
    const undated = (doc.entries ?? []).filter((e) => monthOf(String(e.date ?? "")) === null).length;
    const notes = [read === MISSING && options.file ? missingFileNote(options.file, file) : null, undatedNote("undated_entries", undated, ["entry", "entries"], options.file ?? "data/other.json", file)].filter(Boolean);
    // The key "all" is the grand total of the report, so a category with that key gets "all_category".
    const keyFor = (category) => {
      const key = `${options.keyPrefix ?? ""}${keyOf(category)}`;
      return key === "all" ? "all_category" : key;
    };
    const lines = Object.entries(otherByMonth(doc, today)).map(([category, months]) => ({
      key: keyFor(category),
      label: category,
      months,
    }));
    // A line with no key holds the notes only. It does not enter the series, the text, the JSON or the page.
    if (notes.length) lines.push({ label: "Other entries", notes });
    return lines;
  },
};
