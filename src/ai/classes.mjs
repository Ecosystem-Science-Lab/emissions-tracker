// Model name to model class. The patterns are those of factors/ai-model-classes.json, which
// scripts/update-ai-factors.mjs builds from the dataset of Llopis-Garcia (2026). The matching rule
// follows the dataset's reference calculator (ai_inference_emissions.py, CC BY 4.0). This package
// adds two steps of its own: spaces as hyphens in a name (nameForms), and the out-of-scope rule
// (a pattern for a model that is not a text model wins over a longer pattern for a text model, and over the factor file's own patterns).

export const CLASSES = /** @type {const} */ (["small", "mid", "frontier"]);

// Parts of a cloud resource name that are not the model name (Vertex AI, Azure, Bedrock).
const PATH_NOISE = new Set(["models", "model", "publishers", "registries", "versions", "version", "projects", "locations", "deployments", "inference-profile", "inference-profiles", "endpoints", "foundry", "openai", "azureml:", "azureml", "arn:aws:bedrock:", "providers", "catalogs", "assets"]);
const DOT_REGION = new Set(["us", "eu", "apac", "us-gov", "global", "jp", "au", "ca", "sa", "me", "il", "uk", "in"]);
const DOT_VENDOR = new Set(["anthropic", "amazon", "meta", "mistral", "cohere", "ai21", "stability", "deepseek", "openai", "google", "writer", "luma", "twelvelabs", "qwen", "nvidia", "moonshot", "zai", "minimax", "microsoft", "xai", "alibaba", "tencent", "baidu", "perplexity", "snowflake", "databricks"]);

/**
 * The forms of a model name that the patterns are tried against: lower case, without a cloud path,
 * without a leading region or vendor ("us.anthropic."), and with dots as hyphens. One step is this
 * package's own: spaces become hyphens, so that a display name ("Gemini 3.6 Flash") can match.
 */
export function nameForms(model) {
  const s = String(model).trim().toLowerCase();
  const forms = [s];
  let body = s.startsWith("arn:aws:bedrock:") ? s.slice(s.lastIndexOf("/") + 1) : s;
  const segments = body.split("/").filter((x) => x && !PATH_NOISE.has(x) && !/^\d+$/.test(x));
  if (segments.length) body = segments[segments.length - 1];
  forms.push(body);
  let stripped = body;
  let vendor = null;
  while (stripped.includes(".")) {
    const head = stripped.slice(0, stripped.indexOf("."));
    if (!DOT_REGION.has(head) && !DOT_VENDOR.has(head)) break;
    vendor = DOT_VENDOR.has(head) ? head : null;
    stripped = stripped.slice(head.length + 1);
  }
  if (stripped !== body) {
    forms.push(stripped);
    if (vendor) forms.push(`${vendor}-${stripped}`);
  }
  for (const f of [...forms]) if (f.includes(".")) forms.push(f.replaceAll(".", "-"));
  for (const f of [...forms]) if (f.includes(" ")) forms.push(f.replaceAll(" ", "-"));
  return [...new Set(forms.filter(Boolean))];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Patterns in the order they are tried: the longest text before the first * is first. */
export function compilePatterns(patterns) {
  const rank = (p) => [p.split("*")[0].length, p.replaceAll("*", "").length, p.length];
  return patterns
    .map((row) => ({ ...row, rx: new RegExp(`^${row.pattern.split("*").map(escape).join(".*")}`), rank: rank(row.pattern) }))
    .sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || b.rank[2] - a.rank[2] || (a.pattern < b.pattern ? 1 : -1));
}

/**
 * The class of a model. `placed` is false when no pattern matches the name, or when the dataset
 * marks the model as one that is not a text model; such a model takes the highest class.
 * @returns {{ class: "small" | "mid" | "frontier", placed: boolean, basis: string, pattern?: string }}
 */
export function classify(model, factors) {
  if (!factors?.model_patterns) throw new Error("classify needs the factors that loadAiFactors returns");
  const forms = nameForms(model);
  // A pattern for a model that is not a text model wins over a longer pattern for a text model:
  // "gpt-4o-mini-transcribe" is an audio model, although "gpt-4o-mini" is the longer prefix.
  const outOfScope = factors.model_patterns.find((p) => p.class === "out-of-scope" && forms.some((f) => p.rx.test(f)));
  // The order: the settings' modelClasses, the out-of-scope patterns, model_classes of the factor file, the other dataset patterns.
  for (const c of factors.model_classes ?? []) {
    if (outOfScope && !c.settings) continue;
    if (new RegExp(c.match, "i").test(String(model))) return { class: c.class, placed: true, basis: c.basis ?? "placed by a `match` pattern in the factor file or the settings file", pattern: c.match };
  }
  if (outOfScope) return { class: factors.unmatched_model_class, placed: false, basis: `the dataset lists "${outOfScope.pattern}" as a model that is not a text model (${outOfScope.note})`, pattern: outOfScope.pattern };
  for (const p of factors.model_patterns) {
    if (!forms.some((f) => p.rx.test(f))) continue;
    return { class: p.class, placed: true, basis: p.basis === "size" ? `disclosed size: ${p.note}` : `pricing tier of a model with no disclosed size: ${p.note}`, pattern: p.pattern };
  }
  return { class: factors.unmatched_model_class, placed: false, basis: "no pattern matches this model name" };
}
