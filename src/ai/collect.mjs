// Read AI use from the local files of each coding agent, then write it to an AI use file or
// send it to a collector. The command line wraps these functions (`emissions-tracker collect`
// and `emissions-tracker push`).
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeCall, toStoredRow } from "./calls.mjs";
import { BUILTIN_AGENTS, defaultPaths } from "./agents.mjs";
import { readJson, readJsonl } from "../util/files.mjs";
import { cleanToken, requestErrorCode, sendEndpoints } from "../config.mjs";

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
  const report = Object.create(null);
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
  const names = await readdir(reqDir).catch((err) => {
    if (err.code === "ENOENT") return [];
    throw err; // a folder that cannot be listed must stop the command, or the duplicate check would be skipped
  });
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

/** The error for a send that a time limit or an abort stopped, or null. It keeps the name, which the hook reads, and never contains Node's message. */
function stopped(err, url, pushed) {
  if (err?.name === "TimeoutError") return Object.assign(new Error(`No answer from ${url} in time. ${pushed} records were sent before this.`), { name: "TimeoutError" });
  if (err?.name === "AbortError") return Object.assign(new Error(`The send to ${url} was stopped. ${pushed} records were sent before this.`), { name: "AbortError" });
  return null;
}

/**
 * Send calls the collector has not received from this machine yet to its /v1/calls route.
 * `stateFile` remembers what was sent to each collector address, so a row is sent again only when its
 * counts change or the address is new. A file from an earlier version has no addresses, so the first
 * run sends all rows again and the report counts each record once.
 * Returns `pushed` (rows the collector accepted) and `rejected` (rows it refused, for example
 * a tool that is not built in and was not named with --tools). The collector's reply must have
 * an integer `accepted`; any other reply is an error and nothing from that batch is recorded as
 * sent. When the collector refuses some rows, its `refused` list gives their positions, and only
 * the other rows are recorded as sent. A reply with no usable `refused` list (an earlier
 * collector version) records no row of that batch, so the next run sends all of it again.
 * A redirect is an error: a redirect would send the token again, to another path.
 * `signal` stops the send, including the read of a reply, when it aborts.
 * An error never contains Node's message, because it can quote the token.
 */
export async function pushCalls(found, { url, token, stateFile, batchSize = 1000, fetchImpl = globalThis.fetch, signal }) {
  const { token: bearer, hasControl, hasWide } = cleanToken(token ?? "");
  if (!bearer) throw new Error("No collector token. Run `emissions-tracker setup` first, or set EMISSIONS_TRACKER_TOKEN.");
  if (hasControl) throw new Error("The collector token has a line break or another control character, so it was not sent. Set a token without them.");
  if (hasWide) throw new Error("The collector token has a character above U+00FF (for example € or an emoji), so it was not sent. A request header can hold only Latin-1 characters.");
  const state = await readJson(stateFile, { missing: {}, invalid: "fallback" });
  const collectors = state && typeof state.collectors === "object" && state.collectors && !Array.isArray(state.collectors) ? state.collectors : {};
  // The key is the address in the form `fetch` requests, the same form that `target()` in config.mjs
  // uses to compare addresses for the saved token.
  const key = new URL(sendEndpoints(url).calls).href;
  const sent = (collectors[key] ??= {});
  const pending = [];
  for (const [id, c] of found) {
    const row = toStoredRow(c);
    // Counts only: a shortfall row gets a new collected_at on every run, and resending it
    // with the same counts would change nothing.
    const counts = [row.input, row.cache_write, row.cache_read, row.output];
    if (row.raw) counts.push(row.raw);
    // Added only when one is above 0, so a row without them keeps the signature that earlier versions saved.
    const others = [row.cache_write_1h, row.thinking, row.web_search, row.web_fetch].map((v) => v ?? 0);
    if (others.some((v) => v > 0)) counts.push(others);
    const sig = JSON.stringify(counts);
    if (sent[id] !== sig) pending.push([id, sig, row]);
  }
  let pushed = 0;
  let rejected = 0;
  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        redirect: "manual",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ calls: batch.map(([, , r]) => r) }),
      });
    } catch (err) {
      // Node's message can quote a header value, and so the token. Every error here gets fixed text; a timeout or abort keeps its name, which the hook reads.
      const stop = stopped(err, url, pushed);
      if (stop) throw stop;
      const code = requestErrorCode(err);
      throw new Error(code ? `No answer from ${url} (${code}). ${pushed} records were sent before this.` : `The request to ${url} failed before an answer came. ${pushed} records were sent before this.`);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`${url} answered with a redirect (${res.status}) to another address. Nothing more was sent. Save the final address with emissions-tracker setup.`);
    }
    if (!res.ok) throw new Error(`${url} answered ${res.status}. ${pushed} records were sent before this.`);
    // A reply that stops half way is a time out or an abort, and keeps that name; any other bad body is "no accepted count".
    const reply = await res.json().catch((err) => {
      const stop = stopped(err, url, pushed);
      if (stop) throw stop;
      return null;
    });
    const accepted = reply?.accepted;
    if (!Number.isInteger(accepted) || accepted < 0 || accepted > batch.length) {
      throw new Error(`${url} did not answer as a collector does: its reply has no "accepted" count. ${pushed} records were sent before this.`);
    }
    const refused = reply.refused;
    const usable = Array.isArray(refused) && refused.length === batch.length - accepted && new Set(refused).size === refused.length && refused.every((k) => Number.isInteger(k) && k >= 0 && k < batch.length);
    const recorded = accepted === batch.length ? batch : usable ? batch.filter((_, k) => !refused.includes(k)) : [];
    for (const [id, sig] of recorded) sent[id] = sig;
    pushed += accepted;
    rejected += batch.length - accepted;
    if (recorded.length) {
      await mkdir(join(stateFile, ".."), { recursive: true });
      await writeFile(stateFile, JSON.stringify({ collectors }));
    }
  }
  return { pushed, rejected };
}
