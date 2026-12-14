// Gemini CLI session recordings.
//
// Layout and fields from @google/gemini-cli 0.73.0 (chatRecordingService, projectRegistry):
//  - ~/.gemini/tmp/<project>/chats/session-*.jsonl, one per session. Subagents write to
//    chats/<parent session id>/<id>.jsonl. Older versions wrote one .json file per session.
//  - <project> is a slug of the project folder name, mapped to the full path in
//    ~/.gemini/projects.json and in the folder's .project_root file. Older versions used a hash.
//  - The first line holds the sessionId. A model reply is a record with type "gemini", a model
//    and tokens {input, output, cached, thoughts, tool, total}. The same record id can be
//    appended again when it is updated, so the last copy wins.
//  - Recordings leave out Gemini CLI's own helper requests (routing, loop checks, compression),
//    so they count less than telemetry does. Recordings are deleted after 30 days by default.
import { readdir, stat } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";
import { readJson, readText, walkFiles } from "../../util/files.mjs";

/** Project folder for each directory under ~/.gemini/tmp, where Gemini CLI recorded one. */
async function projectRoots(geminiDir) {
  const roots = new Map();
  try {
    const reg = await readJson(join(geminiDir, "projects.json"), { missing: {}, invalid: "fallback" });
    for (const [path, slug] of Object.entries(reg.projects ?? {})) roots.set(String(slug), path);
  } catch {
    // An unreadable registry leaves the .project_root files and folder names to go on.
  }
  return roots;
}

/** Turn one recorded model reply into a call. */
export function geminiMessageToCall(m, session) {
  if (!m || m.type !== "gemini" || !m.tokens || typeof m.model !== "string" || !m.id) return null;
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const t = m.tokens;
  return {
    id: `gemini-file:${session}:${m.id}`,
    request_id: null,
    ts: typeof m.timestamp === "string" ? m.timestamp : null,
    model: m.model,
    session,
    agent: null,
    tool: "gemini-cli",
    keyless: true, // no request ID in common with telemetry: see dedupeCalls
    input: Math.max(0, n(t.input) - n(t.cached)) + n(t.tool),
    cache_write: 0,
    cache_write_1h: 0,
    cache_read: n(t.cached),
    output: n(t.output) + n(t.thoughts),
    thinking: n(t.thoughts),
    web_search: 0,
    web_fetch: 0,
    geo: null,
  };
}

/** Records of one session file, last copy of each id winning. */
function parseRecording(text) {
  const t = text.trim();
  if (!t) return { sessionId: null, messages: [] };
  try {
    const whole = JSON.parse(t);
    if (whole && Array.isArray(whole.messages)) return { sessionId: whole.sessionId ?? null, messages: whole.messages };
  } catch {
    // Not a whole-file JSON document: read it as JSONL below.
  }
  let sessionId = null;
  const byId = new Map();
  for (const line of t.split("\n")) {
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!d || typeof d !== "object") continue;
    if (!sessionId && typeof d.sessionId === "string") sessionId = d.sessionId;
    if (typeof d.id === "string" && typeof d.type === "string") byId.set(d.id, d);
  }
  return { sessionId, messages: [...byId.values()] };
}

/**
 * Collect Gemini CLI calls for projects whose folder path (or, failing that, folder name)
 * matches `match`. Returns a Map keyed by call id.
 */
export async function collectGemini(geminiDir, match, since = 0) {
  const calls = new Map();
  let used = 0;
  const tmp = join(geminiDir, "tmp");
  const roots = await projectRoots(geminiDir);
  let dirs = [];
  try {
    dirs = (await readdir(tmp, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return { calls, files: 0 };
  }
  for (const dir of dirs) {
    const root = roots.get(dir) ?? (await readText(join(tmp, dir, ".project_root")))?.trim() ?? "";
    if (!(match.test(root) || match.test(dir))) continue;
    const chats = join(tmp, dir, "chats");
    for await (const file of walkFiles(chats, [".jsonl", ".json"])) {
      if (since && (await stat(file)).mtimeMs < since) continue;
      const text = await readText(file);
      if (!text) continue;
      const { sessionId, messages } = parseRecording(text);
      // A subagent's file sits in a folder named after the parent session. Telemetry reports
      // subagent requests under the parent session, so they are filed under it here too.
      const parts = relative(chats, file).split(sep);
      const session = parts.length > 1 ? parts[0] : (sessionId ?? basename(file).replace(/\.jsonl?$/, ""));
      let any = false;
      for (const m of messages) {
        const c = geminiMessageToCall(m, session);
        if (c) {
          calls.set(c.id, c);
          any = true;
        }
      }
      if (any) used++;
    }
  }
  return { calls, files: used };
}
