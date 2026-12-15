// Source: entries with their own factors, one report line per category (docs/method-other.md).
//
// Options: file (default "data/other.json"), keyPrefix (default none).
import { otherByMonth } from "../other.mjs";
import { monthOf } from "../util/dates.mjs";
import { readJson } from "../util/files.mjs";
import { missingFileNote, undatedNote } from "./file-notes.mjs";

/** A report key from a category name: "Hotel nights" -> "hotel_nights". */
export const keyOf = (category) => String(category).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "other";

export default {
  name: "entries",
  options: ["file", "keyPrefix"],
  async load({ options, resolve, today }) {
    const file = resolve(options.file ?? "data/other.json");
    const doc = await readJson(file, { missing: null });
    const undated = (doc?.entries ?? []).filter((e) => monthOf(String(e.date ?? "")) === null).length;
    const notes = [doc === null && options.file ? missingFileNote(options.file, file) : null, undatedNote("undated_entries", undated, ["entry", "entries"], options.file ?? "data/other.json", file)].filter(Boolean);
    const lines = Object.entries(otherByMonth(doc ?? { entries: [] }, today)).map(([category, months]) => ({
      key: `${options.keyPrefix ?? ""}${keyOf(category)}`,
      label: category,
      months,
    }));
    // A note needs a line. This line has no months, so the report leaves it out of the series, the text, the JSON and the page.
    // The hyphen keeps its key apart from the category keys.
    if (notes.length) lines.push({ key: `${options.keyPrefix ?? ""}entries-notes`, label: "Other entries", months: {}, notes });
    return lines;
  },
};
