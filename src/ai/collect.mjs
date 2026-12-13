// Read AI use from the local files of each coding agent, then write it to a ledger file or
// send it to a collector. The command line wraps these functions (`emissions-tracker collect`
// and `emissions-tracker push`).
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { mergeCall, toLedgerRow } from "./calls.mjs";
import { collectCalls, unloggedCalls } from "./readers/claude-code.mjs";
import { collectCodex } from "./readers/codex.mjs";
import { collectGemini } from "./readers/gemini-cli.mjs";
import { collectAntigravity } from "./readers/antigravity.mjs";
import { machineHome } from "../config.mjs";
import { readJson, readJsonl } from "../util/files.mjs";

export const TOOLS = ["claude", "codex", "gemini", "antigravity"];

/** Where each agent keeps its files on this machine. Environment variables follow each agent's own. */
export function defaultPaths(env = process.env) {
  const home = homedir();
  return {
    claudeProjects: join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects"),
    codexHome: env.CODEX_HOME || join(home, ".codex"),
    geminiDir: join(home, ".gemini"),
    antigravityFile: join(machineHome(env), "antigravity.jsonl"),
  };
}

/**
 * Calls found on this machine for projects whose path matches `match`.
 * @param {{ match: RegExp, since?: number, tools?: string[], paths?: Partial<ReturnType<typeof defaultPaths>>, now?: string }} opts
 * @returns {Promise<{ found: Map<string, any>, report: Record<string, { files: number, records: number, shortfalls?: number }> }>}
 */
export async function gather({ match, since = 0, tools = TOOLS, paths = {}, now = new Date().toISOString() }) {
  if (!(match instanceof RegExp)) throw new Error("gather needs a `match` pattern for the project paths to count");
  const p = { ...defaultPaths(), ...paths };
  const found = new Map();
  const report = {};
  const take = (tool, calls, files, extra = {}) => {
    for (const [id, c] of calls) found.set(id, c);
    report[tool] = { files, records: calls.size, ...extra };
  };
  if (tools.includes("claude")) {
    const { calls, files } = await collectCalls(p.claudeProjects, match, since);
    const unlogged = await unloggedCalls(p.claudeProjects, match, calls, since);
    for (const u of unlogged) calls.set(u.id, { ...u, collected_at: now });
    take("claude-code", calls, files, { shortfalls: unlogged.length });
  }
  if (tools.includes("codex")) {
    const { calls, files } = await collectCodex(p.codexHome, match, since);
    take("codex", calls, files);
  }
  if (tools.includes("gemini")) {
    const { calls, files } = await collectGemini(p.geminiDir, match, since);
    take("gemini-cli", calls, files);
  }
  if (tools.includes("antigravity")) {
    const { calls, files } = await collectAntigravity(p.antigravityFile, since);
    take("antigravity", calls, files);
  }
  return { found, report };
}

/**
 * Add calls to this machine's ledger file, `<dir>/requests/<label>.jsonl`. Safe to run
 * repeatedly: a call already in any ledger file of the directory is not added again.
 * Returns how many rows are new and the file written.
 */
export async function writeLedger(found, { dir, label }) {
  const safe = String(label).replace(/[^A-Za-z0-9_.-]/g, "_");
  const reqDir = join(dir, "requests");
  await mkdir(reqDir, { recursive: true });
  const file = join(reqDir, `${safe}.jsonl`);
  const mine = new Map((await readJsonl(file)).map((r) => [r.id, r]));
  const others = new Set();
  for (const name of (await readdir(reqDir)).filter((n) => n.endsWith(".jsonl") && n !== `${safe}.jsonl`)) {
    for (const r of await readJsonl(join(reqDir, name))) others.add(r.id);
  }

  // A shortfall is the difference between a session total and the logged calls at this moment,
  // so it can shrink when a missing call is logged later. Old shortfall rows are replaced for
  // every session whose logs are still on disk. Rows for sessions whose logs are gone are kept.
  const before = new Set(mine.keys());
  const sessionsOnDisk = new Set([...found.values()].filter((c) => !c.unlogged).map((c) => c.session));
  for (const [id, r] of mine) if (r.unlogged && sessionsOnDisk.has(r.session)) mine.delete(id);

  // A call still being written when the collector last ran can have grown since, so rows
  // already in this file are refreshed.
  let added = 0;
  for (const [id, c] of found) {
    const row = toLedgerRow(c);
    if (mine.has(id)) mine.set(id, mergeCall(mine.get(id), row));
    else if (!others.has(id)) {
      mine.set(id, row);
      if (!before.has(id)) added++;
    }
  }
  const rows = [...mine.values()].sort((a, b) => String(a.ts).localeCompare(String(b.ts)) || a.id.localeCompare(b.id));
  await writeFile(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
  return { added, file };
}

/**
 * Send calls the collector has not received from this machine yet to its /v1/calls route.
 * `stateFile` remembers what was sent, so a row is sent again only when its counts change.
 */
export async function pushCalls(found, { url, token, stateFile, batchSize = 1000, fetchImpl = globalThis.fetch }) {
  if (!token) throw new Error("No collector token. Run `emissions-tracker setup` first, or set EMISSIONS_TRACKER_TOKEN.");
  const sent = await readJson(stateFile, {});
  const pending = [];
  for (const [id, c] of found) {
    const row = toLedgerRow(c);
    // Counts only: a shortfall row gets a new collected_at on every run, and resending it
    // with the same counts would change nothing.
    const sig = JSON.stringify([row.input, row.cache_write, row.cache_read, row.output]);
    if (sent[id] !== sig) pending.push([id, sig, row]);
  }
  let pushed = 0;
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ calls: batch.map(([, , r]) => r) }),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}. ${pushed} records were sent before this.`);
    for (const [id, sig] of batch) sent[id] = sig;
    pushed += batch.length;
    await mkdir(join(stateFile, ".."), { recursive: true });
    await writeFile(stateFile, JSON.stringify(sent));
  }
  return { pushed };
}
