// Codex session files ("rollouts"), CLI and IDE extension.
//
// Layout and fields from openai/codex (December 2026, rust-v0.175.0):
//  - $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl and $CODEX_HOME/archived_sessions/*.jsonl.
//    CODEX_HOME defaults to ~/.codex. Codex does not delete these files on its own.
//  - Each line is {timestamp, type, payload}. session_meta and turn_context carry the working
//    directory; turn_context carries the model.
//  - Since rust-v0.153.0 each model response is written as a token_usage_record with a
//    response_id, which is used here. A forked session copies its parent's records, so records
//    are counted once per response_id.
//  - Older files only have token_count events with a running total. Those are counted from the
//    increase in the total, skipping repeats and the synthetic totals Codex writes when the
//    context window fills.
//  - Input counts include cached tokens; output counts include reasoning tokens.
//  - Files compressed to .jsonl.zst (an experimental option) are not read.
import { mergeCall } from "../calls.mjs";
import { sourceCounts } from "../source-counts.mjs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { walkFiles } from "../../util/files.mjs";

const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/** Convert a Codex TokenUsage object to the stored token fields. */
export function codexUsage(u) {
  return {
    ...sourceCounts("codex", {
      input: u?.input_tokens, cached: u?.cached_input_tokens, written: u?.cache_write_input_tokens,
      output: u?.output_tokens, reasoning: u?.reasoning_output_tokens,
    }),
    cache_write_1h: 0,
    web_search: 0,
    web_fetch: 0,
  };
}

const row = (fields) => ({
  request_id: null,
  agent: null,
  tool: "codex",
  keyless: true, // Codex telemetry carries no response ID: see dedupeCalls
  geo: null,
  ...fields,
});

/** Calls in one rollout file, or none when no working directory in it matches `match`. */
export function parseRollout(text, match) {
  const lines = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    try {
      lines.push(JSON.parse(l));
    } catch {
      // A line still being written is skipped.
    }
  }
  const matched = lines.some((d) => {
    const p = d?.payload ?? {};
    return (
      (typeof p.cwd === "string" && match.test(p.cwd)) ||
      (typeof p.git?.repository_url === "string" && match.test(p.git.repository_url))
    );
  });
  if (!matched) return [];

  const records = lines.filter((d) => d?.type === "token_usage_record" && d.payload?.response_id);
  if (records.length) {
    return records.map((d) => {
      const p = d.payload;
      return row({
        id: `codex-resp:${p.response_id}`,
        ts: typeof d.timestamp === "string" ? d.timestamp : null,
        model: String(p.model ?? "unknown"),
        session: String(p.thread_id ?? p.session_id ?? ""),
        ...codexUsage(p.usage),
      });
    });
  }

  // Older files: count increases in the running total, after the last session_meta line
  // (a forked file repeats its parent's lines before its own session_meta).
  let start = 0;
  lines.forEach((d, i) => {
    if (d?.type === "session_meta") start = i;
  });
  const thread = String(lines[start]?.payload?.id ?? "");
  let model = "unknown";
  let prev = null;
  const out = [];
  lines.forEach((d, i) => {
    if (d?.type === "turn_context" && typeof d.payload?.model === "string") model = d.payload.model;
    if (d?.type !== "event_msg" || d.payload?.type !== "token_count") return;
    const total = d.payload.info?.total_token_usage;
    if (!total) return;
    const cur = codexUsage(total);
    if (i < start) {
      prev = cur; // inherited from the parent session
      return;
    }
    const base = prev ?? { input: 0, cache_write: 0, cache_read: 0, output: 0, thinking: 0 };
    const delta = {};
    for (const k of ["input", "cache_write", "cache_read", "output", "thinking"]) delta[k] = cur[k] - base[k];
    prev = cur;
    if (delta.input + delta.cache_read <= 0 && delta.output <= 0) return; // repeat or synthetic total
    if (Object.values(delta).some((v) => v < 0)) return; // a reset, not a request
    out.push(
      row({
        id: `codex-total:${thread}:${n(total.total_tokens)}:${d.timestamp}`,
        ts: typeof d.timestamp === "string" ? d.timestamp : null,
        model,
        session: thread,
        // A running total is not the source count of an individual request.
        cache_write_1h: 0, web_search: 0, web_fetch: 0,
        ...delta,
      }),
    );
  });
  return out;
}

/**
 * Collect Codex calls from every rollout under codexHome whose working directory matches.
 * `since` (milliseconds) skips files not modified since then.
 */
export async function collectCodex(codexHome, match, since = 0) {
  const calls = new Map();
  let files = 0;
  for (const dir of [join(codexHome, "sessions"), join(codexHome, "archived_sessions")]) {
    for await (const file of walkFiles(dir, [".jsonl"])) {
      if (since && (await stat(file)).mtimeMs < since) continue;
      const found = parseRollout(await readFile(file, "utf8"), match);
      if (found.length) files++;
      for (const c of found) {
        const prev = calls.get(c.id);
        calls.set(c.id, prev ? mergeCall(prev, c) : c);
      }
    }
  }
  return { calls, files };
}
