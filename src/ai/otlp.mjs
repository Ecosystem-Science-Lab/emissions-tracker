// Model requests from OpenTelemetry logs (OTLP over HTTP, JSON encoding), as sent by
// Claude Code, Gemini CLI, Codex and Antigravity.
import { num } from "./calls.mjs";

function otlpValue(v) {
  if (!v || typeof v !== "object") return undefined;
  if ("stringValue" in v) return v.stringValue;
  if ("intValue" in v) return Number(v.intValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("boolValue" in v) return v.boolValue;
  return undefined;
}

/** OTLP times are nanoseconds since 1970, as a string or a number. Anything else gives null. */
function nanosToIso(v) {
  const s = typeof v === "number" && Number.isSafeInteger(v) ? String(v) : v;
  if (typeof s !== "string" || !/^\d{1,25}$/.test(s) || /^0+$/.test(s)) return null; // Codex sends "0"
  const d = new Date(Number(BigInt(s) / 1000000n));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function otlpAttrs(list) {
  const o = {};
  if (Array.isArray(list)) for (const a of list) if (a && typeof a.key === "string") o[a.key] = otlpValue(a.value);
  return o;
}

const blank = () => ({ cache_write_1h: 0, thinking: 0, web_search: 0, web_fetch: 0, geo: null, agent: null });

/** Event time: the event.timestamp attribute, else the record's timeUnixNano. */
function eventTime(a, rec) {
  let ts = typeof a["event.timestamp"] === "string" ? a["event.timestamp"] : null;
  if (!ts) ts = nanosToIso(rec?.timeUnixNano) ?? nanosToIso(rec?.observedTimeUnixNano);
  return ts && !Number.isNaN(Date.parse(ts)) ? ts : null;
}

/**
 * One handler per event that carries token counts. Each returns a call, or null when the event
 * lacks what is needed to count it once (a model and a stable key).
 */
export const OTEL_EVENTS = {
  // Claude Code (CLI and desktop app). Checked against a payload captured from 2.1.339.
  "claude_code.api_request": (a, rec) => {
    const requestId = a.request_id ? String(a.request_id) : "";
    if (!requestId || typeof a.model !== "string" || !a.model) return null;
    const w1 = num(a.cache_creation_1h_tokens);
    return {
      ...blank(),
      id: requestId,
      request_id: requestId,
      ts: eventTime(a, rec),
      model: a.model,
      session: a["session.id"] ? String(a["session.id"]) : null,
      agent: a["agent.name"] ? String(a["agent.name"]) : null,
      tool: "claude-code",
      source: "claude-code-otel",
      input: num(a.input_tokens),
      cache_write: Math.max(num(a.cache_creation_tokens), w1 + num(a.cache_creation_5m_tokens)),
      cache_write_1h: w1,
      cache_read: num(a.cache_read_tokens),
      output: num(a.output_tokens),
    };
  },
  // Gemini CLI. Names from @google/gemini-cli-core 0.73.0 (telemetry/types.js). The event has no
  // request ID, so the key combines session, time, model and token total. Gemini's input count
  // includes cached tokens and its output count excludes thinking tokens.
  "gemini_cli.api_response": (a, rec) => {
    if (typeof a.model !== "string" || !a.model) return null;
    const session = a["session.id"] ? String(a["session.id"]) : null;
    const ts = eventTime(a, rec);
    if (!session || !ts) return null;
    const cached = num(a.cached_content_token_count);
    const thoughts = num(a.thoughts_token_count);
    const total = num(a.total_token_count);
    return {
      ...blank(),
      id: `gemini:${session}:${ts}:${a.model}:${total}`,
      request_id: null,
      ts,
      model: a.model,
      session,
      agent: typeof a.role === "string" && a.role !== "main" ? a.role : null,
      tool: "gemini-cli",
      source: "gemini-cli-otel",
      input: Math.max(0, num(a.input_token_count) - cached) + num(a.tool_token_count),
      cache_write: 0,
      cache_read: cached,
      output: num(a.output_token_count) + thoughts,
      thinking: thoughts,
    };
  },
  // Codex. Names from openai/codex (otel/src/events/session_telemetry.rs, December 2026). Each
  // response is logged twice as response.completed; only one copy carries token counts. Some
  // counts arrive as strings. Input includes cached tokens and output includes reasoning tokens.
  // The event has no response ID, so the key combines conversation, time, model and total.
  "codex.sse_event": (a, rec) => {
    if (a["event.kind"] !== "response.completed" || a.input_token_count === undefined) return null;
    if (typeof a.model !== "string" || !a.model) return null;
    const session = a["conversation.id"] ? String(a["conversation.id"]) : null;
    const ts = eventTime(a, rec);
    if (!session || !ts) return null;
    const cached = num(a.cached_token_count);
    const written = num(a.cache_write_token_count);
    const total = num(a.tool_token_count); // holds total_tokens despite its name
    return {
      ...blank(),
      id: `codex:${session}:${ts}:${a.model}:${total}`,
      request_id: null,
      ts,
      model: a.model,
      session,
      tool: "codex",
      source: "codex-otel",
      input: Math.max(0, num(a.input_token_count) - cached - written),
      cache_write: written,
      cache_read: cached,
      output: num(a.output_token_count),
      thinking: num(a.reasoning_token_count),
    };
  },
  // Antigravity CLI (agy). Names from payloads captured from agy 1.6.1 (December 2026), not from
  // Google's documentation, so they can change. One record per model request, keyed by the
  // response ID. Checked with agy 1.6.1 (December 2026): input excludes cache reads, which is not
  // the OpenTelemetry GenAI convention, and output includes thinking tokens. Cache writes were 0
  // in every live run, so they are taken to be outside input, as cache reads are. The output is
  // the larger of the reported output count and the response output plus thinking.
  "antigravity.gen_ai.usage": (a, rec) => {
    const id = a["gen_ai.response.id"] ? String(a["gen_ai.response.id"]) : "";
    const model = a["gen_ai.response.model"];
    const session = a["gen_ai.conversation.id"] ? String(a["gen_ai.conversation.id"]) : null;
    const ts = eventTime(a, rec);
    if (!id || typeof model !== "string" || !model || !session || !ts) return null;
    // All five counts must be present. A record with a renamed or missing count would store a wrong
    // row, and it would hide the status line rows for the same request.
    const counts = ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens",
      "gen_ai.usage.cache_creation.input_tokens", "antigravity.usage.thinking_output_tokens"];
    if (!counts.every((k) => typeof a[k] === "number" && Number.isFinite(a[k]) && a[k] >= 0)) return null;
    const cached = num(a["gen_ai.usage.cache_read.input_tokens"]);
    const written = num(a["gen_ai.usage.cache_creation.input_tokens"]);
    const thinking = num(a["antigravity.usage.thinking_output_tokens"]);
    return {
      ...blank(),
      id,
      request_id: id,
      ts,
      model,
      session,
      tool: "antigravity",
      source: "antigravity-otel",
      input: num(a["gen_ai.usage.input_tokens"]),
      cache_write: written,
      cache_read: cached,
      output: Math.max(num(a["gen_ai.usage.output_tokens"]), num(a["antigravity.usage.response_output_tokens"]) + thinking),
      thinking,
    };
  },
};
OTEL_EVENTS.api_request = OTEL_EVENTS["claude_code.api_request"]; // Claude Code's short event.name

/**
 * Does this event carry the project tag? `project` is a string, a list of strings, or "*" for
 * any event. An event is tagged when its `attribute` (default "project", set with
 * OTEL_RESOURCE_ATTRIBUTES=project=<name>) equals a wanted name, or when a repository attribute
 * (vcs.*) contains one.
 */
function isTagged(a, wanted, attribute) {
  if (wanted === null) return true;
  const own = String(a[attribute] ?? "").toLowerCase();
  if (wanted.includes(own)) return true;
  return Object.entries(a).some(([k, v]) => k.startsWith("vcs.") && wanted.some((w) => String(v).toLowerCase().includes(w)));
}

/**
 * Extract model-request events from an OTLP/HTTP JSON logs payload. Returns the accepted calls
 * and the number of model-request events left out (untagged, or missing a model or key).
 * Every other event (prompts, responses, tool results) is ignored and nothing from it is kept.
 * @param {any} body
 * `events` adds or replaces handlers by event name, for tools this package does not know:
 * (attributes, record) => call or null.
 * @param {{ project: string | string[], attribute?: string, events?: Record<string, Function> }} opts
 */
export function otlpToCalls(body, { project, attribute = "project", events = null }) {
  const handlers = events ? { ...OTEL_EVENTS, ...events } : OTEL_EVENTS;
  const list = Array.isArray(project) ? project : [project];
  const wanted = list.includes("*") ? null : list.filter(Boolean).map((p) => String(p).toLowerCase());
  if (wanted && !wanted.length) throw new Error("otlpToCalls needs a project name, or \"*\" to accept every event");
  const calls = [];
  let skipped = 0;
  for (const rl of Array.isArray(body?.resourceLogs) ? body.resourceLogs : []) {
    const res = otlpAttrs(rl?.resource?.attributes);
    for (const sl of Array.isArray(rl?.scopeLogs) ? rl.scopeLogs : []) {
      for (const rec of Array.isArray(sl?.logRecords) ? sl.logRecords : []) {
        const a = { ...res, ...otlpAttrs(rec?.attributes) };
        const names = [a["event.name"], otlpValue(rec?.body), rec?.eventName];
        const handler = names.map((n) => (typeof n === "string" && Object.hasOwn(handlers, n) ? handlers[n] : undefined)).find(Boolean);
        if (!handler) continue;
        const call = isTagged(a, wanted, attribute) ? handler(a, rec) : null;
        if (call) calls.push(call);
        else skipped++;
      }
    }
  }
  return { calls, skipped };
}
