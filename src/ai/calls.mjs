// The call record and the rules for counting each model request once.
//
// A "call" is one model request:
//   { id, request_id, ts, model, session, agent, tool, source,
//     input, cache_write, cache_write_1h, cache_read, output, thinking, web_search, web_fetch,
//     geo, raw?, unlogged?, keyless?, collected_at? }
//
// Token fields follow the Claude API convention for every tool: `input` is fresh input and
// excludes cache reads and cache writes; `output` includes thinking or reasoning tokens.
// Readers for tools that count differently convert to this convention.

import { checkedSourceCounts, mergeSourceCounts } from "./source-counts.mjs";
import { KNOWN_TOOLS } from "./agents.mjs";

/** Token and request counts carried by a call. */
export const COUNTS = ["input", "cache_write", "cache_write_1h", "cache_read", "output", "thinking", "web_search", "web_fetch"];

/** A positive finite number, or 0. Numeric strings are accepted. */
export const num = (v) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
};

/** A call with every count set to 0 and the optional fields set to null. */
export const blankCall = () => ({
  request_id: null, session: null, agent: null, geo: null,
  input: 0, cache_write: 0, cache_write_1h: 0, cache_read: 0, output: 0, thinking: 0, web_search: 0, web_fetch: 0,
});

/**
 * Merge two records of the same call. Take maxima before subtracting cached input
 * when both copies report the original counters. Keep the earliest time.
 * A shortfall row (`unlogged`) is recomputed on each collector run, so the most recently
 * collected one replaces the other.
 */
export function mergeCall(a, b) {
  if (a.unlogged && b.unlogged) return String(b.collected_at ?? "") > String(a.collected_at ?? "") ? b : a;
  const out = { ...b, ...a };
  for (const k of COUNTS) out[k] = Math.max(num(a[k]), num(b[k]));
  const tool = toolOf(a);
  if (a.raw && b.raw && tool === toolOf(b) && (tool === "gemini-cli" || tool === "codex")) {
    Object.assign(out, mergeSourceCounts(tool, a.raw, b.raw));
  } else {
    // A legacy row has no original breakdown. Its maxima cannot be converted back.
    delete out.raw;
  }
  if (b.ts && (!a.ts || b.ts < a.ts)) out.ts = b.ts;
  return out;
}

/** The key that identifies one model request across sources. */
export const callKey = (c) => c.request_id || c.id;

/** Telemetry rows have a source ending in "-otel"; the others were read from files on disk. */
export const isLive = (c) => typeof c?.source === "string" && c.source.endsWith("-otel");

/** The end of a `source` value that names the route the row came by: "-otel" or "-push". */
const ROUTE_SUFFIX = /-(otel|push)$/;

/** Which tool a call came from. Rows without `tool` carry it in `source`. */
export const toolOf = (c) => c.tool || String(c.source || "unknown").replace(ROUTE_SUFFIX, "");

/** Telemetry can report the first request of a session slightly after its log line. */
const COVER_SLACK_MS = 60_000;

/**
 * Combine calls from several sources into one list with each request counted once.
 *
 * Calls with the same key (request or response ID) are merged. Two kinds of file records
 * cannot be matched to a telemetry event by key:
 *  - Claude Code shortfall records (`unlogged`) cover a whole session. One is dropped only
 *    when telemetry covers the whole session, that is, when the session's first telemetry
 *    event is no later than its first logged call.
 *  - Records from the files of tools whose telemetry has no request ID (`keyless`: Gemini CLI,
 *    Codex, Antigravity) are dropped from the session's first telemetry event to its last, with one minute
 *    of slack on each side, because telemetry reports the same requests in that time. Rows before
 *    or after are kept, so a session that telemetry joined or left part way through is counted
 *    once throughout. A gap inside that time (telemetry off, then on again) is still dropped.
 * @param {Iterable<any>} calls
 */
export function dedupeCalls(calls) {
  const byKey = new Map();
  // Combine copies with original counts before comparing them with older clients.
  // Keep the first row's metadata and request order even when the first row is old.
  const otherFormat = new Map();
  const firstLive = new Map();
  const lastLive = new Map();
  const firstLogged = new Map();
  const earliest = (m, k, ts) => {
    const t = Date.parse(ts ?? "");
    if (k && Number.isFinite(t) && !(m.get(k) <= t)) m.set(k, t);
  };
  for (const c of calls) {
    if (!c || !c.model) continue;
    if (isLive(c)) {
      earliest(firstLive, c.session, c.ts);
      const t = Date.parse(c.ts ?? "");
      if (c.session && Number.isFinite(t) && !(lastLive.get(c.session) >= t)) lastLive.set(c.session, t);
    }
    else if (!c.unlogged) earliest(firstLogged, c.session, c.ts);
    const k = callKey(c);
    const first = byKey.get(k);
    const group = first && Boolean(first.raw) !== Boolean(c.raw) ? otherFormat : byKey;
    const prev = group.get(k);
    group.set(k, prev ? mergeCall(prev, c) : c);
  }
  for (const [k, c] of otherFormat) byKey.set(k, mergeCall(byKey.get(k), c));
  const covered = (s) => firstLive.has(s) && firstLogged.has(s) && firstLive.get(s) <= firstLogged.get(s) + COVER_SLACK_MS;
  const afterLive = (c) => {
    const t = Date.parse(c.ts ?? "");
    return firstLive.has(c.session) && (!Number.isFinite(t) || (t >= firstLive.get(c.session) - COVER_SLACK_MS && t <= (lastLive.get(c.session) ?? Infinity) + COVER_SLACK_MS));
  };
  return [...byKey.values()].filter((c) => {
    if (!c.session || isLive(c)) return true;
    if (c.unlogged) return !covered(c.session);
    if (c.keyless) return !afterLive(c);
    return true;
  });
}

const MAX_TOKENS = 1e9;
const str = (v, max) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

/**
 * Check one row sent to the collector's /v1/calls route and keep only the stored fields.
 * Returns null for a row that cannot be counted: no id or model, an unknown tool, or a count
 * that is not a plausible number. Any other field (a working directory, prompt text) is dropped.
 * @param {any} r
 * @param {{ tools?: string[] }} [opts] the tools to accept (default KNOWN_TOOLS)
 */
export function cleanPushedCall(r, { tools = KNOWN_TOOLS } = {}) {
  if (!r || typeof r !== "object") return null;
  const id = str(r.id, 300);
  const model = str(r.model, 120);
  const tool = str(r.tool, 40) ?? (typeof r.source === "string" ? r.source.replace(ROUTE_SUFFIX, "") : null);
  if (!id || !model || !tool || !tools.includes(tool)) return null;
  const out = {
    id,
    request_id: str(r.request_id, 300),
    ts: str(r.ts, 40) && !Number.isNaN(Date.parse(r.ts)) ? r.ts : null,
    model,
    session: str(r.session, 200),
    agent: str(r.agent, 120),
    tool,
    source: `${tool}-push`,
    geo: str(r.geo, 40),
  };
  for (const k of COUNTS) {
    const v = r[k] ?? 0;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_TOKENS) return null;
    out[k] = Math.round(v);
  }
  if (r.raw !== undefined && (tool === "codex" || tool === "gemini-cli")) {
    out.raw = checkedSourceCounts(out, r.raw, MAX_TOKENS);
    if (!out.raw) return null;
  }
  if (r.unlogged === true) {
    out.unlogged = true;
    out.collected_at = str(r.collected_at, 40);
  }
  if (r.keyless === true) out.keyless = true;
  return out;
}

/** A stored row: the call without fields that stay on the machine (working directory). */
export function toStoredRow(c) {
  const row = { ...c, source: c.source || c.tool };
  delete row.cwd;
  return row;
}
