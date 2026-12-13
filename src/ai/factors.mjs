// The AI energy factors, with optional extra model classes.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * The factors from `file` (default: factors/ai-energy.json). `extraClasses` are checked before
 * the file's own classes, so a project can place a model the patterns do not cover:
 *   [{ "class": "small", "match": "^my-model", "multiplier": 0.2, "basis": "why" }]
 */
export async function loadAiFactors(file = null, extraClasses = null) {
  const f = JSON.parse(await readFile(file ?? fileURLToPath(new URL("../../factors/ai-energy.json", import.meta.url)), "utf8"));
  if (Array.isArray(extraClasses) && extraClasses.length) {
    for (const c of extraClasses) {
      if (typeof c?.match !== "string" || !Number.isFinite(c?.multiplier)) throw new Error('Each extra model class needs "match" (a regular expression) and "multiplier" (a number)');
      new RegExp(c.match, "i");
    }
    f.model_classes = [...extraClasses, ...f.model_classes];
    f.version = `${f.version}+project`;
  }
  return f;
}
