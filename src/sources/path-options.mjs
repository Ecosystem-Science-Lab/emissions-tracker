// The check that the built-in sources make on their path options (#83, #95).

/** A value as an error line shows it: true, 5, a list or an object. */
const shown = (v) => (Array.isArray(v) ? "a list" : v !== null && typeof v === "object" ? "an object" : String(v));

/** The start of an error line about a built-in source: `An "air-travel" source in <settings file>`. */
export const sourceIn = (name, config) => (config?.file ? `An "${name}" source in ${config.file}` : `An "${name}" source`);

/** A path option that is true, a number, a list or an object stops with a line that names the option. False, 0, empty text and null pass. */
export function checkPath(options, name, what, source) {
  const v = options[name];
  if (v && typeof v !== "string") throw new Error(`${source} has "${name}": ${shown(v)}. "${name}" must be the path of a ${what}, as text.`);
}
