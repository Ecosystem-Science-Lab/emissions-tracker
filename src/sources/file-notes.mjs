// The notes that the file sources (air-travel, entries, activity) share.
import { n } from "../report/text.mjs";

/** What a reader returns for a file that does not exist. A file that holds JSON null is empty, not missing. */
export const MISSING = Symbol("missing");

/** The note for a data file that the settings name and that does not exist. `shown` is the path as written. */
export const missingFileNote = (shown, file) => ({
  code: "missing_file",
  file,
  text: `The file ${shown} does not exist, so the report counts nothing from it.`,
});

/** The note for a folder that the settings name and that is not there. `shown` is the path as written. */
export const missingFolderNote = (shown, file) => ({
  code: "missing_file",
  file,
  text: `There is no folder ${shown}, so the report counts nothing from it.`,
});

/** The note for rows that have no valid date, or null when there are none. `what` is [one, many], for example ["entry", "entries"]. */
export function undatedNote(code, count, [one, many], shown, file) {
  if (count === 0) return null;
  return { code, count, file, text: `The report leaves out ${n(count)} ${count === 1 ? one : many} in ${shown} that ${count === 1 ? "has" : "have"} no valid date.` };
}
