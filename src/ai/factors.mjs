// The AI factors: class energies and token weights (factors/ai-energy.json), the model name
// patterns (factors/ai-model-classes.json) and the grid intensities (factors/grid-intensity.json).
import { fileURLToPath } from "node:url";
import { CLASSES, compilePatterns } from "./classes.mjs";
import { readJson } from "../util/files.mjs";

const shipped = (name) => fileURLToPath(new URL(`../../factors/${name}`, import.meta.url));

/**
 * The grid for a region: a grid ID of factors/grid-intensity.json ("WORLD", "EU27", a three-letter
 * country code, a US eGRID subregion) or a cloud region as "<provider>:<region>" ("aws:us-east-1").
 */
export function resolveGrid(region, table) {
  const key = String(region).trim();
  const id = table.cloud_regions[key.toLowerCase()] ?? key.toUpperCase();
  const grid = table.grids[id];
  if (!grid) throw new Error(`"${region}" is not a region of factors/grid-intensity.json. Give a grid ID (for example WORLD, EU27, USA, DEU, SRVC) or a cloud region as provider:region (for example aws:us-east-1, azure:swedencentral, gcp:europe-north1).`);
  return { id, name: grid.name, kg_co2e_per_kwh: grid.kg_co2e_per_kwh, year: table.year };
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const isRange = (r) => finite(r?.low) && finite(r?.central) && finite(r?.high) && r.low >= 0 && r.low <= r.central && r.central <= r.high;

/**
 * Stop with an error that names the file and the field when the factor file lacks a number that
 * the calculation needs. Without this check a typo in a copy gives NaN or a silent zero.
 */
function checkFactors(f, file) {
  const bad = (field, what) => { throw new Error(`${file}: ${field} ${what}`); };
  for (const c of CLASSES) {
    const k = f.classes[c];
    if (!k || typeof k !== "object") bad(`classes.${c}`, "is missing");
    for (const field of ["kwh_per_million_effective_tokens", "embodied_kg_co2e_per_million_effective_tokens", "construction_kg_co2e_per_million_effective_tokens"]) {
      if (!isRange(k[field])) bad(`classes.${c}.${field}`, "needs numbers of 0 or more, with low at most central and central at most high");
    }
    // A class can have its own weight of a cache-read token. It then needs both parts.
    if (k.cache_read != null || k.cache_read_per_output_token != null) {
      for (const field of ["cache_read", "cache_read_per_output_token"]) if (!isRange(k[field])) bad(`classes.${c}.${field}`, "needs numbers of 0 or more for low, central and high, with low at most central and central at most high");
      if (f.token_weights.max_reply_tokens == null) bad("token_weights.max_reply_tokens", "needs a number of 0 or more");
    }
    if (!(finite(k.training_kg_co2e_per_million_billed_tokens) && k.training_kg_co2e_per_million_billed_tokens >= 0)) bad(`classes.${c}.training_kg_co2e_per_million_billed_tokens`, "needs a number of 0 or more");
  }
  const w = f.token_weights;
  for (const field of ["output", "input", "cache_write"]) if (!(finite(w[field]) && w[field] >= 0)) bad(`token_weights.${field}`, "needs a number of 0 or more");
  if (!isRange(w.cache_read)) bad("token_weights.cache_read", "needs numbers of 0 or more for low, central and high, with low at most central and central at most high");
  // A copy of an earlier factor file has none of these three fields: one cache-read weight for every reply length.
  if (["cache_read_per_output_token", "max_reply_tokens", "session_total_reply_tokens"].some((field) => w[field] != null)) {
    if (!isRange(w.cache_read_per_output_token)) bad("token_weights.cache_read_per_output_token", "needs numbers of 0 or more for low, central and high, with low at most central and central at most high");
    for (const field of ["max_reply_tokens", "session_total_reply_tokens"]) if (!(finite(w[field]) && w[field] >= 0)) bad(`token_weights.${field}`, "needs a number of 0 or more");
  }
  if (!(finite(w.divisor) && w.divisor > 0)) bad("token_weights.divisor", "needs a number above 0");
  if (!CLASSES.includes(f.unmatched_model_class)) bad("unmatched_model_class", `must be one of: ${CLASSES.join(", ")}`);
  if (f.grid?.id != null && f.grid.kg_co2e_per_kwh != null) bad("grid", 'has both "id" and "kg_co2e_per_kwh". Remove "id" to use your own number');
  if (f.grid?.kg_co2e_per_kwh != null && !(finite(f.grid.kg_co2e_per_kwh) && f.grid.kg_co2e_per_kwh >= 0)) bad("grid.kg_co2e_per_kwh", "needs a number of 0 or more");
}

/** One model class entry, from the `modelClasses` setting or from `model_classes` in a factor file. `where` names its list. */
function checkClassEntry(c, i, where) {
  const at = `Entry ${i + 1} of ${where}`;
  if (typeof c?.match !== "string") throw new Error(`${at} needs "match" (a regular expression) and "class" (one of: ${CLASSES.join(", ")})`);
  try {
    new RegExp(c.match, "i");
  } catch (err) {
    throw new Error(`${at} has a "match" that is not a regular expression (${err.message})`);
  }
  if (!CLASSES.includes(c.class)) throw new Error(`${at} ("${c.match}") needs "class" (one of: ${CLASSES.join(", ")})${c.multiplier != null ? '. "multiplier" is not a setting: "class" replaces it' : ""}`);
  if (c.multiplier != null) throw new Error(`${at} ("${c.match}") has "multiplier". Remove it: "class" replaces it`);
}

/**
 * The factors from `file` (default: factors/ai-energy.json), ready for `summarize`.
 * `extraClasses` are checked before every other pattern, so a project can place a model:
 *   [{ "class": "small", "match": "^my-model", "basis": "why" }]
 * `region` replaces the grid of the factor file (see resolveGrid).
 */
export async function loadAiFactors(file = null, extraClasses = null, region = null) {
  const name = file ?? shipped("ai-energy.json");
  const f = await readJson(name);
  if (!f || f.wh_per_million_tokens || !f.classes || !f.token_weights) throw new Error(`${name} has the layout of version 0.2 or earlier. Copy factors/ai-energy.json from the package again and make your changes in the copy.`);
  checkFactors(f, name);
  if (f.model_classes != null && !Array.isArray(f.model_classes)) throw new Error(`${name}: model_classes must be a list`);
  f.model_classes = [...(f.model_classes ?? [])];
  f.model_classes.forEach((c, i) => checkClassEntry(c, i, `model_classes in ${name}`));
  f.model_classes = f.model_classes.map((c) => ({ ...c, settings: false })); // the mark is internal: only the settings entries below get true
  if (extraClasses != null) {
    if (!Array.isArray(extraClasses)) throw new Error('"modelClasses" in the settings must be a list, for example [{ "match": "^my-model", "class": "small" }]');
    extraClasses.forEach((c, i) => checkClassEntry(c, i, "modelClasses in the settings"));
    if (extraClasses.length) {
      f.model_classes = [...extraClasses.map((c) => ({ ...c, settings: true })), ...f.model_classes];
      f.version = `${f.version}+project`;
    }
  }
  f.model_patterns = compilePatterns((await readJson(shipped("ai-model-classes.json"))).patterns);
  if (region != null || f.grid?.id) {
    const basis = f.grid?.basis;
    f.grid = { ...resolveGrid(region ?? f.grid.id, await readJson(shipped("grid-intensity.json"))), ...(region == null && basis ? { basis } : {}) };
  }
  if (!Number.isFinite(f.grid?.kg_co2e_per_kwh)) throw new Error('The AI factor file needs "grid": { "id": "<grid ID>" } or "grid": { "kg_co2e_per_kwh": <number> }');
  f.grid.id ??= "custom";
  return f;
}
