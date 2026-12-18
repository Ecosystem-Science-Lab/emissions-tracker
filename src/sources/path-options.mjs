// The check that the built-in sources make on their path options (#83, #95).

/** A value as an error line shows it: true, 5, a list or an object. */
const shown = (v) => (v === "" ? "empty text" : Array.isArray(v) ? "a list" : v !== null && typeof v === "object" ? "an object" : String(v));

/** The start of an error line about a built-in source: `An "air-travel" source in <settings file>`. */
export const sourceIn = (name, config) => (config?.file ? `An "${name}" source in ${config.file}` : `An "${name}" source`);

/**
 * A path option that is true, a number, a list or an object stops with a line that names the option. False, 0, empty text and null pass.
 * With none false, false, 0 and empty text stop too; null and a missing option use the default.
 */
export function checkPath(options, name, what, source, { none = true } = {}) {
  const v = options[name];
  const bad = none ? v && typeof v !== "string" : v != null && (typeof v !== "string" || v === "");
  if (bad) throw new Error(`${source} has "${name}": ${shown(v)}. "${name}" must be the path of a ${what}, as text.`);
}
