// The AI factors: class energies and token weights (factors/ai-energy.json), the model name
// patterns (factors/ai-model-classes.json) and the grid intensities (factors/grid-intensity.json).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { CLASSES, compilePatterns } from "./classes.mjs";

const shipped = (name) => fileURLToPath(new URL(`../../factors/${name}`, import.meta.url));
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

/**
 * The grid for a region: a grid ID of factors/grid-intensity.json ("WORLD", "EU27", a three-letter
 * country code, a US eGRID subregion) or a cloud region as "<provider>:<region>" ("aws:us-east-1").
 */
export function resolveGrid(region, table) {
  const key = String(region).trim();
  const id = table.cloud_regions[key.toLowerCase()] ?? key.toUpperCase();
  const grid = table.grids[id];
  if (!grid) throw new Error(`"${region}" is not a region of factors/grid-intensity.json. Give a grid ID (for example WORLD, EU27, USA, DEU, SRVC) or a cloud region as provider:region (for example aws:us-east-1, azure:swedencentral, gcp:europe-north1).`);
  return { id, name: grid.name, kg_co2e_per_kwh: grid.kg_co2e_per_kwh };
}

/**
 * The factors from `file` (default: factors/ai-energy.json), ready for `summarize`.
 * `extraClasses` are checked before every other pattern, so a project can place a model:
 *   [{ "class": "small", "match": "^my-model", "basis": "why" }]
 * `region` replaces the grid of the factor file (see resolveGrid).
 */
export async function loadAiFactors(file = null, extraClasses = null, region = null) {
  const f = await readJson(file ?? shipped("ai-energy.json"));
  if (f.wh_per_million_tokens || !f.classes || !f.token_weights) throw new Error("This AI factor file has the layout of version 0.2 or earlier. Copy factors/ai-energy.json from the package again and make your changes in the copy.");
  f.model_classes = [...(f.model_classes ?? [])];
  if (Array.isArray(extraClasses) && extraClasses.length) {
    for (const c of extraClasses) {
      if (typeof c?.match !== "string" || !CLASSES.includes(c?.class)) throw new Error(`Each extra model class needs "match" (a regular expression) and "class" (one of: ${CLASSES.join(", ")})`);
      new RegExp(c.match, "i");
    }
    f.model_classes = [...extraClasses, ...f.model_classes];
    f.version = `${f.version}+project`;
  }
  for (const c of f.model_classes) if (!CLASSES.includes(c.class)) throw new Error(`The AI factor file gives the pattern "${c.match}" the class "${c.class}". Use one of: ${CLASSES.join(", ")}`);
  f.model_patterns = compilePatterns((await readJson(shipped("ai-model-classes.json"))).patterns);
  if (region != null || f.grid?.id) {
    const basis = f.grid?.basis;
    f.grid = { ...resolveGrid(region ?? f.grid.id, await readJson(shipped("grid-intensity.json"))), ...(region == null && basis ? { basis } : {}) };
  }
  if (!Number.isFinite(f.grid?.kg_co2e_per_kwh)) throw new Error('The AI factor file needs "grid": { "id": "<grid ID>" } or "grid": { "kg_co2e_per_kwh": <number> }');
  f.grid.id ??= "custom";
  return f;
}
