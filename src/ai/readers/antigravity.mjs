// Antigravity CLI (agy).
//
// agy 1.6.1 can export OpenTelemetry logs when the user sets ANTIGRAVITY_OTEL_* variables
// (docs/agents.md), and the collector reads them. Setup does not set them. Its local files hold
// no token counts. The status line stays as the route that needs no manual step: its rows are
// keyless, so telemetry replaces them from its first event in a conversation (see dedupeCalls).
// The status line command receives the conversation's state as JSON on every change, including the token
// use of the latest model response (context_window.current_usage). Format from
// https://antigravity.google/docs/cli/statusline (December 2026).
//
// `emissions-tracker statusline` runs as that command (see runStatusline). For conversations
// whose project folder matches the machine's pattern, it appends one line per new model
// response to <machine home>/antigravity.jsonl, with the project folder. collectAntigravity
// reads that file and counts a line only when its folder matches `--match`. It then prints
// the user's previous status line (when setup found one) or a short default.
//
// Assumption, not yet checked against a live client: current_usage.input_tokens excludes
// cache reads, as in Claude Code's status line, whose format this one follows.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJsonl } from "../../util/files.mjs";
import { machineHome } from "../../config.mjs";

/** The usage line to record, or null when there is nothing new to record. Updates `state`. */
export function usageLine(state, payload, match, now = new Date().toISOString()) {
  const conv = payload?.conversation_id || payload?.session_id;
  const u = payload?.context_window?.current_usage;
  const project = payload?.workspace?.project_dir || payload?.cwd || "";
  if (!conv || !u || !match.test(project)) return null;
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const usage = {
    input: n(u.input_tokens),
    cache_write: n(u.cache_creation_input_tokens),
    cache_read: n(u.cache_read_input_tokens),
    output: n(u.output_tokens),
  };
  if (!usage.input && !usage.cache_read && !usage.output) return null;
  const model = String(payload?.model?.id || payload?.model?.display_name || "unknown");
  const sig = `${model}|${usage.input}|${usage.cache_write}|${usage.cache_read}|${usage.output}`;
  if (state[conv] === sig) return null; // the same response, shown again
  state[conv] = sig;
  return { ts: now, conversation: String(conv), model, folder: String(project), ...usage };
}

/**
 * Calls from the file the status line writes. A line counts when its folder matches `match`.
 * A line with no folder field (written before the folder was recorded) always counts.
 */
export async function collectAntigravity(file, match, since = 0) {
  const calls = new Map();
  for (const r of await readJsonl(file)) {
    if (!r.conversation || !r.model || (since && Date.parse(r.ts) < since)) continue;
    if (r.folder !== undefined && !match.test(String(r.folder))) continue;
    const id = `antigravity:${r.conversation}:${r.model}:${r.input}:${r.cache_write}:${r.cache_read}:${r.output}`;
    if (calls.has(id)) continue;
    calls.set(id, {
      id, request_id: null, ts: r.ts ?? null, model: r.model, session: r.conversation, agent: null,
      tool: "antigravity", keyless: true, // no response ID in common with telemetry: see dedupeCalls
      input: r.input || 0, cache_write: r.cache_write || 0, cache_write_1h: 0,
      cache_read: r.cache_read || 0, output: r.output || 0, thinking: 0, web_search: 0, web_fetch: 0, geo: null,
    });
  }
  return { calls, files: calls.size ? 1 : 0 };
}

// Not readJson: the status line must be synchronous and must never fail, so a damaged file gives the fallback.
const readJsonSync = (p, fallback) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
};

/**
 * The status line command. It must stay fast and must never fail: Antigravity stops a status
 * line that takes over 5 seconds and disables it after 30 failures in a row.
 */
export function runStatusline({ input, env = process.env, stdout = process.stdout } = {}) {
  const dir = machineHome(env);
  if (input === undefined) {
    try {
      input = readFileSync(0, "utf8");
    } catch {
      input = "";
    }
  }
  const config = readJsonSync(join(dir, "config.json"), {});
  let payload = null;
  try {
    payload = JSON.parse(input);
  } catch {
    payload = null;
  }
  try {
    if (config.match) {
      const stateFile = join(dir, "antigravity-state.json");
      const state = readJsonSync(stateFile, {});
      const line = payload && usageLine(state, payload, new RegExp(String(config.match), "i"));
      if (line) {
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, "antigravity.jsonl"), JSON.stringify(line) + "\n");
        writeFileSync(stateFile, JSON.stringify(state));
      }
    }
  } catch {
    // Recording is best effort; the status line must still print.
  }
  const previous = typeof config.antigravity_previous_statusline === "string" ? config.antigravity_previous_statusline : "";
  if (previous) {
    try {
      const shell = process.platform === "win32" ? ["cmd", ["/c", previous]] : ["sh", ["-c", previous]];
      stdout.write(execFileSync(shell[0], shell[1], { input, env, timeout: 4000, encoding: "utf8" }));
      return;
    } catch {
      // Fall through to the default line.
    }
  }
  const model = payload?.model?.display_name || payload?.model?.id || "";
  const used = payload?.context_window?.used_percentage;
  stdout.write([model, Number.isFinite(used) ? `${used.toFixed(1)}% context` : ""].filter(Boolean).join(" · ") + "\n");
}
