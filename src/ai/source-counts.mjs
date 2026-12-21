// Gemini and Codex both include cache hits in the prompt. Keep their original
// counters so a later breakdown can replace part of the fresh input.
const gemini = ["input", "cached", "tool", "output", "thoughts"];
const codex = ["input", "cached", "written", "output", "reasoning"];
const fields = (tool) => tool === "gemini-cli" ? gemini : tool === "codex" ? codex : null;

function convert(tool, raw) {
  const { input = 0, cached = 0, written = 0, output = 0 } = raw;
  const thoughts = tool === "gemini-cli" ? raw.thoughts ?? 0 : 0;
  return {
    ...(Object.keys(raw).length ? { raw } : {}),
    input: Math.max(0, input - cached - written) + (raw.tool ?? 0),
    cache_read: cached,
    cache_write: written,
    output: output + thoughts,
    thinking: tool === "gemini-cli" ? thoughts : raw.reasoning ?? 0,
  };
}

// Keep an explicit zero distinct from an absent field. OTLP also sends numeric strings.
export function sourceCounts(tool, values) {
  const raw = {};
  for (const key of fields(tool)) {
    const value = values[key];
    const n = typeof value === "string" && value.trim() ? Number(value) : value;
    if (Number.isFinite(n) && n >= 0) raw[key] = n;
  }
  return convert(tool, raw);
}

export function mergeSourceCounts(tool, a, b) {
  const raw = {};
  for (const key of fields(tool)) {
    if (a[key] !== undefined || b[key] !== undefined) raw[key] = Math.max(a[key] ?? 0, b[key] ?? 0);
  }
  return convert(tool, raw);
}

// A push must agree with its converted counts. Never copy arbitrary client
// fields, prompts or account details into the stored row.
export function checkedSourceCounts(row, raw, limit) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const keys = fields(row.tool);
  if (!keys || !Object.keys(raw).length || Object.keys(raw).some((k) =>
    !keys.includes(k) || !Number.isSafeInteger(raw[k]) || raw[k] < 0 || raw[k] > limit
  )) return null;
  const converted = sourceCounts(row.tool, raw);
  for (const k of ["input", "cache_read", "cache_write", "output", "thinking"]) {
    if (converted[k] !== row[k]) return null;
  }
  return converted.raw;
}
