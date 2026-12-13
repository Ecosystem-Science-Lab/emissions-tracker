// Read AI use from the local files of each coding agent, then write it to an AI use file or
// send it to a collector. The command line wraps these functions (`emissions-tracker collect`
// and `emissions-tracker push`).
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeCall, toStoredRow } from "./calls.mjs";
import { BUILTIN_AGENTS, defaultPaths } from "./agents.mjs";
import { readJson, readJsonl } from "../util/files.mjs";

export { defaultPaths };
export const TOOLS = BUILTIN_AGENTS.map((a) => a.id);

/**
 * Calls found on this machine for projects whose path matches `match`.
 * `agents` defaults to the built-in agents (see loadAgents for custom ones); `tools` limits
 * them by id. `paths` overrides where the built-in agents look.
 */
export async function gather({ match, since = 0, tools = null, agents = BUILTIN_AGENTS, paths = {}, env = process.env, now = new Date().toISOString() }) {
  if (!(match instanceof RegExp)) throw new Error("gather needs a `match` pattern for the project paths to count");
  const p = { ...defaultPaths(env), ...paths };
  const found = new Map();
  const report = {};
  for (const agent of agents) {
    if (tools && !tools.includes(agent.id)) continue;
    const { calls, files = 0, ...extra } = await agent.collect({ match, since, env, now, paths: p });
    const list = calls instanceof Map ? [...calls.values()] : (calls ?? []);
    for (const c of list) found.set(c.id, { ...c, tool: c.tool ?? agent.tool });
    report[agent.tool] = { files, records: list.length, ...extra };
  }
  return { found, report };
}

/**
 * Add calls to this machine's AI use file, `<dir>/requests/<label>.jsonl`. Safe to run
 * repeatedly: a call already in any file of the directory is not added again.
 * Returns how many rows are new, the file, and whether the file was written. With no rows and
 * no earlier file, nothing is written, so a first run that finds nothing leaves no folder.
 */
export async function writeRecords(found, { dir, label }) {
  const safe = String(label).replace(/[^A-Za-z0-9_.-]/g, "_");
  const reqDir = join(dir, "requests");
  const file = join(reqDir, `${safe}.jsonl`);
  const existed = await stat(file).then(() => true, () => false);
  const mine = new Map((await readJsonl(file)).map((r) => [r.id, r]));
  const others = new Set();
  const names = await readdir(reqDir).catch(() => []);
  for (const name of names.filter((n) => n.endsWith(".jsonl") && n !== `${safe}.jsonl`)) {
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
    const row = toStoredRow(c);
    if (mine.has(id)) mine.set(id, mergeCall(mine.get(id), row));
    else if (!others.has(id)) {
      mine.set(id, row);
      if (!before.has(id)) added++;
    }
  }
  const rows = [...mine.values()].sort((a, b) => String(a.ts).localeCompare(String(b.ts)) || a.id.localeCompare(b.id));
  if (!rows.length && !existed) return { added: 0, file, written: false };
  await mkdir(reqDir, { recursive: true });
  await writeFile(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
  return { added, file, written: true };
}

/**
 * Send calls the collector has not received from this machine yet to its /v1/calls route.
 * `stateFile` remembers what was sent, so a row is sent again only when its counts change.
 * Returns `pushed` (rows the collector accepted) and `rejected` (rows it refused, for example
 * a tool that is not built in and was not named with --tools). When the collector refuses some
 * rows of a batch, it does not say which, so none of the batch is recorded as sent and the next
 * run sends all of it again.
 */
export async function pushCalls(found, { url, token, stateFile, batchSize = 1000, fetchImpl = globalThis.fetch }) {
  if (!token) throw new Error("No collector token. Run `emissions-tracker setup` first, or set EMISSIONS_TRACKER_TOKEN.");
  const sent = await readJson(stateFile, {});
  const pending = [];
  for (const [id, c] of found) {
    const row = toStoredRow(c);
    // Counts only: a shortfall row gets a new collected_at on every run, and resending it
    // with the same counts would change nothing.
    const sig = JSON.stringify([row.input, row.cache_write, row.cache_read, row.output]);
    if (sent[id] !== sig) pending.push([id, sig, row]);
  }
  let pushed = 0;
  let rejected = 0;
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ calls: batch.map(([, , r]) => r) }),
    });
    if (!res.ok) throw new Error(`${url} answered ${res.status}. ${pushed} records were sent before this.`);
    const reply = await res.json().catch(() => null);
    const accepted = typeof reply?.accepted === "number" ? reply.accepted : null;
    if (accepted !== null && accepted < batch.length) {
      pushed += accepted;
      rejected += batch.length - accepted;
      continue;
    }
    for (const [id, sig] of batch) sent[id] = sig;
    pushed += batch.length;
    await mkdir(join(stateFile, ".."), { recursive: true });
    await writeFile(stateFile, JSON.stringify(sent));
  }
  return { pushed, rejected };
}
