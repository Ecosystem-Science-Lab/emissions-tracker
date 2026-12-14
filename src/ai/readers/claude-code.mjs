// Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl (CLI and desktop app).
//
// Checked against real logs (Claude Code, December 2026):
//  - One response is logged as several lines (one per content block) that repeat the same
//    usage, so lines are merged by message ID.
//  - Subagent calls are stored in <session>/subagents/*.jsonl and are absent from the parent file.
//  - Some calls are never logged (the small-model calls behind a web search, and a response cut
//    off by an interruption). Claude Code still counts them in its own session total, which it
//    writes as a "cost-state" line. unloggedCalls() recovers the difference.
//  - Logs are deleted after 30 days by default (cleanupPeriodDays in settings.json).
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { mergeCall, num } from "../calls.mjs";
import { walkFiles } from "../../util/files.mjs";

/**
 * Turn one session-log line into a call, or null when the line is not a model call.
 * @param {string} line
 */
export function logLineToCall(line) {
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  if (!d || d.type !== "assistant" || !d.message) return null;
  const m = d.message;
  const u = m.usage;
  if (!u || typeof m.model !== "string" || m.model.startsWith("<")) return null; // "<synthetic>"
  const id = m.id || d.requestId;
  if (!id) return null;
  const cc = u.cache_creation || {};
  const w5 = num(cc.ephemeral_5m_input_tokens);
  const w1 = num(cc.ephemeral_1h_input_tokens);
  return {
    id: String(id),
    request_id: d.requestId ? String(d.requestId) : null,
    ts: d.timestamp ? String(d.timestamp) : null,
    model: m.model,
    session: d.sessionId ? String(d.sessionId) : null,
    agent: d.agentId ? String(d.agentId) : null,
    tool: "claude-code",
    cwd: d.cwd ? String(d.cwd) : null,
    input: num(u.input_tokens),
    cache_write: Math.max(num(u.cache_creation_input_tokens), w5 + w1),
    cache_write_1h: w1,
    cache_read: num(u.cache_read_input_tokens),
    output: num(u.output_tokens),
    thinking: num(u.output_tokens_details?.thinking_tokens),
    web_search: num(u.server_tool_use?.web_search_requests),
    web_fetch: num(u.server_tool_use?.web_fetch_requests),
    geo: u.inference_geo ? String(u.inference_geo) : null,
  };
}

/**
 * Calls from every session log under `projectsDir`. A call is kept when `match` tests true
 * against its working directory or its log path below projectsDir.
 */
export async function collectCalls(projectsDir, match, since = 0) {
  const calls = new Map();
  let files = 0;
  for await (const file of walkFiles(projectsDir, [".jsonl"], since)) {
    const rel = relative(projectsDir, file);
    let used = false;
    for (const line of (await readFile(file, "utf8")).split("\n")) {
      if (!line) continue;
      const c = logLineToCall(line);
      if (!c || !(match.test(c.cwd || "") || match.test(rel))) continue;
      used = true;
      const prev = calls.get(c.id);
      calls.set(c.id, prev ? mergeCall(prev, c) : c);
    }
    if (used) files++;
  }
  return { calls, files };
}

const FIELDS = ["input", "cache_write", "cache_read", "output"];

/** The last "cost-state" line of each session file, with the time of the line before it. */
async function costSnapshots(projectsDir, match, since = 0) {
  const snaps = [];
  for await (const file of walkFiles(projectsDir, [".jsonl"], since)) {
    const text = await readFile(file, "utf8");
    if (!text.includes('"cost-state"')) continue;
    let matched = match.test(relative(projectsDir, file));
    let lastTs = null;
    let snap = null;
    for (const line of text.split("\n")) {
      if (!line) continue;
      let d;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (d.timestamp) lastTs = d.timestamp;
      if (!matched && typeof d.cwd === "string" && match.test(d.cwd)) matched = true;
      if (d.type !== "cost-state" || !d.modelUsage) continue;
      const models = Object.create(null);
      for (const [model, mu] of Object.entries(d.modelUsage)) {
        models[model] = {
          input: num(mu.inputTokens),
          cache_write: num(mu.cacheCreationInputTokens),
          cache_read: num(mu.cacheReadInputTokens),
          output: num(mu.outputTokens),
        };
      }
      snap = { session: d.sessionId, cut: lastTs, models };
    }
    if (matched && snap && snap.session && snap.cut) snaps.push(snap);
  }
  return snaps;
}

/**
 * Tokens that Claude Code counted in a session total but that have no line in the logs.
 * Each session total is compared with the calls logged up to that moment, and the shortfall
 * is returned as one record per model, marked `unlogged`. Usage after a session's last total
 * cannot be checked this way.
 */
export async function unloggedCalls(projectsDir, match, calls, since = 0) {
  const out = [];
  for (const snap of await costSnapshots(projectsDir, match, since)) {
    const logged = Object.create(null);
    for (const c of calls.values()) {
      if (c.session !== snap.session || !c.ts || c.ts > snap.cut) continue;
      const t = (logged[c.model] ??= { input: 0, cache_write: 0, cache_read: 0, output: 0 });
      for (const k of FIELDS) t[k] += c[k];
    }
    for (const [model, self] of Object.entries(snap.models)) {
      const l = logged[model] || { input: 0, cache_write: 0, cache_read: 0, output: 0 };
      const gap = {};
      let any = 0;
      for (const k of FIELDS) any += gap[k] = Math.max(0, self[k] - l[k]);
      if (!any) continue;
      out.push({
        id: `unlogged:${snap.session}:${model}`, request_id: null, ts: snap.cut, model, session: snap.session,
        agent: null, tool: "claude-code", cwd: null, ...gap, cache_write_1h: 0, thinking: 0, web_search: 0, web_fetch: 0,
        geo: null, unlogged: true,
      });
    }
  }
  return out;
}
