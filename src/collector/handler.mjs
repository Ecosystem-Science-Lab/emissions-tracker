// The collector: receives AI use from coding agents and stores model-request records.
//
// Routes, relative to the collector's base URL:
//   POST /v1/logs      OTLP/HTTP JSON logs from Claude Code, Gemini CLI, Codex and Antigravity telemetry
//   POST /v1/calls     rows pushed by `emissions-tracker push` (Codex, Antigravity, cloud sessions)
//   POST /v1/metrics   acknowledged and discarded after the token check (Gemini CLI sends them and cannot be told not to)
//   POST /v1/traces    acknowledged and discarded (same)
//
// The handler takes a standard Request and returns a standard Response, so it runs unchanged
// in Node (see node-server.mjs), Next.js route handlers, Deno, Bun and similar runtimes.
import { timingSafeEqual } from "node:crypto";
import { KNOWN_TOOLS } from "../ai/agents.mjs";
import { cleanPushedCall } from "../ai/calls.mjs";
import { otlpToCalls } from "../ai/otlp.mjs";
import { cleanToken } from "../config.mjs";
import { trimSlashes } from "../util/text.mjs";

// A Claude Code batch of 512 events, the exporter's largest, is about 1 MB.
export const MAX_BYTES = 4 * 1024 * 1024;
export const MAX_CALLS = 5000;

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const empty = (status) => new Response(null, { status });

function authorized(req, token) {
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * The white space around `token` is removed. It throws when `token` still has a control character or a character above U+00FF, because no client can send such a token.
 * @param {{ token: string | undefined, store: { append(calls: any[]): Promise<number> } | null,
 *   project: string | string[], attribute?: string, log?: (line: string) => void }} opts
 *   `project` is the tag a telemetry session must carry to be kept; "*" keeps every session.
 *   `tools` adds tool names accepted on /v1/calls (for custom agent modules).
 *   `events` adds telemetry event handlers (see otlpToCalls).
 */
export function createCollector({ token, store, project, attribute = "project", tools = [], events = null, log = console.log }) {
  const key = token ? cleanToken(token) : { token: "", hasControl: false, hasWide: false };
  if (key.hasControl) throw new Error("The collector token has a line break or another control character. Set a token without them (for example: openssl rand -hex 32).");
  if (key.hasWide) throw new Error("The collector token has a character above U+00FF (for example € or an emoji), and no client can send it in a request header. Set a token that has only Latin-1 characters (for example: openssl rand -hex 32).");
  const accepted = [...KNOWN_TOOLS, ...tools];
  /** The Response that refuses `req` before its body is read, or null when it may go on. */
  function refuse(req) {
    if (!key.token || !store) return json({ error: "The collector has no token or store configured" }, 503);
    if (req.method !== "POST") return empty(405);
    if (!authorized(req, key.token)) return empty(401);
    return null;
  }
  /** The parsed body, or the Response to send when the request cannot be accepted. */
  async function readBody(req) {
    const refused = refuse(req);
    if (refused) return { error: refused };
    if (!(req.headers.get("content-type") ?? "").includes("json")) {
      return { error: json({ error: "Send JSON. For OTLP, set the exporter protocol to http/json." }, 415) };
    }
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) return { error: empty(413) };
    const raw = await req.text();
    if (Buffer.byteLength(raw) > MAX_BYTES) return { error: empty(413) };
    try {
      return { body: JSON.parse(raw) };
    } catch {
      return { error: empty(400) };
    }
  }

  async function logs(req) {
    const got = await readBody(req);
    if (got.error) return got.error;
    const { calls, skipped } = otlpToCalls(got.body, { project, attribute, events });
    const stored = await store.append(calls);
    if (calls.length || skipped) log(`[emissions-tracker] telemetry: stored ${stored}, left out ${skipped}`);
    return json({ partialSuccess: {} }); // OTLP success: everything was accepted
  }

  async function calls(req) {
    const got = await readBody(req);
    if (got.error) return got.error;
    const list = got.body?.calls;
    if (!Array.isArray(list) || list.length > MAX_CALLS) return json({ error: `Send {"calls": [...]} with at most ${MAX_CALLS} rows` }, 400);
    const cleaned = list.map((r) => cleanPushedCall(r, { tools: accepted }));
    const clean = cleaned.filter((c) => c !== null);
    const stored = await store.append(clean);
    log(`[emissions-tracker] pushed ${list.length}, stored ${stored}, rejected ${list.length - clean.length}`);
    // `refused` lists the positions in `calls` of the rows that were not accepted, so the sender knows which to send again.
    return json({ received: list.length, accepted: clean.length, stored, refused: cleaned.flatMap((c, i) => (c === null ? [i] : [])) });
  }

  /** Metrics and traces: the token is checked, and then the batch is acknowledged and discarded. */
  async function discard(req) {
    return refuse(req) ?? json({ partialSuccess: {} });
  }

  /** Route by the end of the path, so the collector can sit under any prefix. */
  async function handle(req) {
    const path = trimSlashes(new URL(req.url).pathname);
    if (path.endsWith("/v1/logs")) return logs(req);
    if (path.endsWith("/v1/calls")) return calls(req);
    if (path.endsWith("/v1/metrics") || path.endsWith("/v1/traces")) return discard(req);
    return empty(404);
  }

  return { handle, logs, calls, metrics: discard, traces: discard };
}
