#!/usr/bin/env node
// Command line for emissions-tracker. Run `emissions-tracker help`.
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { dedupeCalls } from "../src/ai/calls.mjs";
import { summarize } from "../src/ai/energy.mjs";
import { TOOLS, gather, pushCalls, writeRecords } from "../src/ai/collect.mjs";
import { loadAgents } from "../src/ai/agents.mjs";
import { PROXY_TOKEN, cloudHookCommand, cloudLabel, folderPattern, isCloudSession, mergeRepoCloudHook, removeRepoCloudHook } from "../src/ai/cloud.mjs";
import { loadAiFactors } from "../src/ai/factors.mjs";
import { runStatusline } from "../src/ai/readers/antigravity.mjs";
import { mergeRepoClaude, mergeRepoGeminiEnv, readJsonFile, setupMachine, writeText } from "../src/ai/setup.mjs";
import { cleanToken, collectorAddress, loadMachineConfig, loadProjectConfig, sendTarget, sourceOptions } from "../src/config.mjs";
import { buildReport, publicReport } from "../src/report/build.mjs";
import { renderHtml } from "../src/report/html.mjs";
import { count, digitsFor, formatNumber, n, noteLines, reportText } from "../src/report/text.mjs";
import { startServer } from "../src/collector/node-server.mjs";
import { DEFAULT_SOURCES } from "../src/sources/defaults.mjs";
import { BUILTIN_SOURCES, checkOptions, resolverFor } from "../src/sources/index.mjs";
import { aiUseDir, unplacedModelsNote } from "../src/sources/ai-use.mjs";
import { checkPath } from "../src/sources/path-options.mjs";
import { dayOf } from "../src/util/dates.mjs";
import { readJsonlDir, readTextIfExists } from "../src/util/files.mjs";

const HELP = `emissions-tracker: record AI use and travel, and report the emissions.

Usage: emissions-tracker <command> [options]

Quick estimate
  estimate    Estimate AI emissions from local requests in the last 7 days.
              Reads all projects by default. Saves and sends nothing.
                --days <n>        use the last n days
                --match <regex>   limit to matching project folders
                --tools <list>    some of ${TOOLS.join(",")}

Recording AI use on a machine
  collect     Read the agents' local files and add the model requests to an AI use file.
                --label <name>    file name (default: this computer's name)
                --dir <path>      AI use directory (default: dir of the first ai-use source)
                                  report reads only the folders of its ai-use sources
  push        Read the agents' local files and send new model requests to the collector.
                --send-timeout <seconds>   stop when the whole send takes longer than this; the next push continues from the last answered batch (default 60, at most 80)
  setup       Set up Claude Code, Gemini CLI, Codex and Antigravity to send AI use to a collector.
                --endpoint <url>  collector's base URL
                --token <token>   collector token (or EMISSIONS_TRACKER_TOKEN, or a prompt)
                --force           replace telemetry settings for another collector
                --no-check        skip the token and Codex endpoint checks
                --send-timeout <seconds>   wait this long for each check (default 15, at most 80)
                --remove          remove the settings
  tag         Add the project tag to this repository (.claude/settings.json, .gemini/.env).
                --project <name>  tag (default: the machine's project setting)
                --cloud           also add a Claude Code Stop hook that records AI use in
                                  cloud sessions (docs/cloud.md)
                --hook-command <command>   run this in the hook instead of the default
                --remove-cloud    remove the Stop hook
  hook        Record this cloud session's AI use; run by the Stop hook that tag --cloud adds.
                Sends to the collector when one is set (--endpoint, EMISSIONS_TRACKER_ENDPOINT,
                or "collector": { "endpoint" } in emissions-tracker.json), otherwise or on
                failure writes <dir>/requests/cloud-<session>.jsonl, where <dir> is the
                folder of the first ai-use source. With no such folder it writes nothing
                and prints why. Does nothing outside a cloud session unless given --always.
                Never fails the hook.
                --send-timeout <seconds>   stop when the whole send takes longer than this
                                  and write the file instead (default 60, at most 80)
  statusline  Used by Antigravity as its status line command.

  collect and push accept:
                --match <regex>   which project folders count (default: the machine's match setting)
                --tools <list>    some of ${TOOLS.join(",")}
                --recent <hours>  read only files changed in the last N hours (a number greater than 0)
                --quiet           print nothing

Collecting and reporting
  serve       Run a standalone collector.
                --store <dir>     folder for the stored model requests (or EMISSIONS_TRACKER_STORE)
                --project <name>  tag that a telemetry session must have; "*" accepts all
                --port <n>        0 to 65535, default PORT or 4318;  --host <addr>  default 127.0.0.1
                --report          also answer GET /report and /report.json
                --tools <list>    extra tool names to accept from custom agent modules
                The token comes from EMISSIONS_TRACKER_TOKEN.
  report      Print totals, or write them as a page or JSON.
                --html <file>     write a self-contained HTML page
                --json <file>     write the public report as JSON ("-" for standard output)
                                  with "-", other messages go to standard error
                --live <dir>      also read a collector store directory
                --today <date>    count entries up to this date (YYYY-MM-DD)

  collect, push, hook, serve and report accept --config <file> (default: emissions-tracker.json in this directory). serve reads it only with --report.
  Give each option as --name value or as --name=value. A command stops when it gets an
  option that it does not take. It also stops when an option shown with <...> has no
  value or an empty value. There are two exceptions: report --json with no value writes
  to standard output (an empty value stops it), and push and hook send nothing with --endpoint "" (setup then
  uses the saved address or asks). --help works with every command except statusline, which ignores it.
  A list such as --tools claude,codex stops the command when a part is empty, for example after a final comma.
  Docs: https://github.com/Ecosystem-Science-Lab/emissions-tracker
`;

const FLAGS = new Set(["push", "quiet", "force", "no-check", "remove", "report", "help", "cloud", "remove-cloud", "always"]);

/** Options that take a value, with the text that `help` shows for the value. A bare --json means standard output, and setup checks --token itself. */
const VALUES = {
  days: "<n>", match: "<regex>", tools: "<list>", label: "<name>", dir: "<path>", recent: "<hours>",
  endpoint: "<url>", project: "<name>", "hook-command": "<command>", "send-timeout": "<seconds>",
  store: "<dir>", port: "<n>", host: "<addr>", html: "<file>", live: "<dir>", today: "<date>", config: "<file>",
};

/** The options that each command reads. statusline reads none and is not checked. */
const ACCEPTS = {
  estimate: ["days", "match", "tools"],
  collect: ["label", "dir", "match", "tools", "recent", "quiet", "config"],
  push: ["endpoint", "send-timeout", "match", "tools", "recent", "quiet", "config"],
  setup: ["endpoint", "token", "force", "no-check", "remove", "send-timeout", "match", "project", "tools"],
  tag: ["project", "cloud", "hook-command", "remove-cloud", "dir"],
  hook: ["always", "endpoint", "send-timeout", "label", "dir", "match", "tools", "recent", "quiet", "config"],
  serve: ["store", "project", "port", "host", "report", "tools", "config"],
  report: ["html", "json", "live", "today", "config"],
};

const EMPTY_JSON = "--json has an empty value. Give --json <file>, or --json - for standard output.";

const BARE_TOKEN = "--token needs a value. Give --token <token>, or set EMISSIONS_TRACKER_TOKEN. Give a token that starts with -- as --token=<token>, in EMISSIONS_TRACKER_TOKEN or at the prompt.";

/**
 * --key value and --key=value pairs; known flags take no value. Other words (such as the JSON that Codex's notify hook
 * appends) are ignored, and so is an argument that is exactly "--". With a command, each option is checked in order and
 * the first wrong one stops the command before a later word is read: after a bare --token the next word can be the token,
 * and no message shows it. A command stops when it does not take an option, when an option that takes a value has none
 * or an empty one (`--tools`, `--tools ""`), or when an option that takes no value has one (`--remove=no`). An empty
 * --endpoint is allowed: it means "no collector". An empty --json stops the command; a bare --json means standard output.
 * Every checked command takes --help.
 */
export function parseArgs(argv, command = null) {
  const accepted = command ? [...ACCEPTS[command], "help"] : null;
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--") || arg === "--") continue;
    const eq = arg.indexOf("=");
    const key = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
    if (accepted && !accepted.includes(key)) {
      if (!key) throw new Error("An option has no name before its =. Give --name=value.");
      const names = ACCEPTS[command].map((k) => `--${k}`);
      // Show only the leading letters, digits and hyphens of the name: `--token:abc` can hold a token.
      const shown = key.match(/^[A-Za-z0-9-]*/)[0];
      throw new Error(`${command} does not accept ${shown ? `--${shown}` : "this option"}. It accepts ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.`);
    }
    const next = argv[i + 1];
    const value = eq >= 0 ? arg.slice(eq + 1) : FLAGS.has(key) || next === undefined || next.startsWith("--") ? true : argv[++i];
    if (accepted) {
      if (FLAGS.has(key) && value !== true) throw new Error(`--${key} takes no value. Give --${key} alone.`);
      if (key === "token" && value === true) throw new Error(BARE_TOKEN);
      if (key === "json" && value !== true && value.trim() === "") throw new Error(EMPTY_JSON);
      const empty = value === true || (typeof value === "string" && value.trim() === "" && key !== "endpoint");
      if (empty && Object.hasOwn(VALUES, key)) throw new Error(`--${key} needs a value. Give --${key} ${VALUES[key]}.`);
    }
    o[key] = value;
  }
  return o;
}

async function context(opts, { env, cwd }) {
  const machine = await loadMachineConfig(env);
  const project = await loadProjectConfig({ file: opts.config, cwd });
  return { machine, project };
}

function matchOf(opts, machine, project) {
  const m = opts.match ?? project.match ?? machine.match;
  if (!m || m === true) throw new Error("Give --match <regex> (the text that identifies your project folders), or set it with `emissions-tracker setup`.");
  return new RegExp(String(m), "i");
}

/** The start time that --recent gives, or 0 (read every file) without --recent. */
function sinceOf(opts) {
  if (opts.recent === undefined) return 0;
  const hours = Number(opts.recent);
  if (!(Number.isFinite(hours) && hours > 0)) throw new Error("--recent must be a number of hours greater than 0.");
  return Date.now() - hours * 3_600_000;
}

/** The value of `--key` as text, or undefined when the option is missing, empty, or given with no value. */
const text = (opts, key) => (opts[key] && opts[key] !== true ? String(opts[key]) : undefined);

/** The parts of a comma-separated value, with the white space around each part removed. `name` is the option or variable that gave it. An empty part stops the command. */
function list(value, name) {
  const parts = String(value).split(",").map((t) => t.trim());
  if (parts.includes("")) throw new Error(`${name} has an empty part in its comma-separated list. Remove the extra comma.`);
  return parts;
}

const toolsOf = (opts) => (opts.tools ? list(opts.tools, "--tools") : null);

function printFound(report, say) {
  for (const [tool, v] of Object.entries(report)) {
    const extra = v.shortfalls ? ` (${n(v.shortfalls)} for requests in a session total that the log does not have)` : "";
    say(`${tool}: ${count(v.records, "record", "records")} from ${count(v.files, "file", "files")}${extra}`);
  }
}

function printTotals(summary, say) {
  const t = summary.total;
  const kwh = (x) => formatNumber(x, "kwh", { digits: digitsFor(t.kwh.central, "kwh") });
  const kg = (x) => formatNumber(x, "kg", { digits: digitsFor(t.kg_co2e.central, "kwh") });
  say(`Electricity, kWh: ${kwh(t.kwh.central)} (${kwh(t.kwh.low)} to ${kwh(t.kwh.high)})`);
  say(`Emissions, kg CO2e: ${kg(t.kg_co2e.central)} (${kg(t.kg_co2e.low)} to ${kg(t.kg_co2e.high)}); AI factors ${summary.factors_version}, grid ${summary.grid_id}`);
  for (const line of noteLines([unplacedModelsNote(summary)].filter(Boolean))) say(line);
}

/** A one-time estimate. Never load settings or project modules from the current directory. */
async function estimate(opts, say, io) {
  const days = Number(opts.days ?? 7);
  if (opts.days === true || !Number.isSafeInteger(days) || days <= 0) throw new Error("Give --days a positive whole number.");
  const tools = toolsOf(opts);
  if (tools?.some((t) => !TOOLS.includes(t))) throw new Error(`Choose --tools from ${TOOLS.join(", ")}.`);
  const match = opts.match === undefined ? /.*/ : matchOf(opts, {}, {});
  const now = Date.now();
  const since = now - days * 86_400_000;
  const { found } = await gather({ match, tools, since, env: io.env });
  // A recently changed file can span many days. A Claude session total can also include
  // requests from before the window, so only count individually dated requests.
  const calls = dedupeCalls(found.values()).filter((c) => {
    if (c.unlogged || !dayOf(c.ts)) return false;
    const time = Date.parse(c.ts);
    return time >= since && time <= now;
  });

  say(`AI use on this computer in the last ${count(days, "day", "days")}`);
  if (!calls.length) {
    say("No matching model requests were found. Check that your coding agent saves local usage records or try a longer period with --days.");
    return;
  }
  const summary = summarize(calls, await loadAiFactors());
  const requests = (row) => count(row.calls, "model request", "model requests");
  const format = (v) => formatNumber(v, "kwh");
  const range = (r, unit) => `${format(r.central)} ${unit} (${format(r.low)} to ${format(r.high)})`;
  say(`Estimated emissions: ${range(summary.total.kg_co2e, "kg CO2e")}`);
  say(`Estimated data center electricity: ${range(summary.total.kwh, "kWh")}`);
  say(`${requests(summary.total)}, ${count(summary.total.tokens, "token", "tokens")}`);
  for (const [tool, row] of Object.entries(summary.by_tool)) {
    say(`  ${tool}: ${requests(row)}, ${format(row.kg_co2e.central)} kg CO2e`);
  }
  say("Estimates use local token counts, model classes and the world average electricity mix.");
  if (summary.unplaced_models.length) say("The estimate uses the frontier class for models it could not identify.");
}

async function collect(opts, say, io) {
  const since = sinceOf(opts);
  const tools = toolsOf(opts);
  const { machine, project } = await context(opts, io);
  checkFactors(aiOptions(project), project);
  const agents = await loadAgents(project.agents, project.baseDir);
  const match = matchOf(opts, machine, project);
  const { found, report } = await gather({ match, since, tools, agents, env: io.env });
  await saveCalls(found, report, project, opts, say, match, io.cwd);
}

/** The options of the project's ai-use source. A renamed or misspelled option stops the command before it writes a file. */
function aiOptions(project) {
  const ai = sourceOptions(project, "ai-use") ?? {};
  checkOptions(BUILTIN_SOURCES["ai-use"], ai, "ai-use");
  return ai;
}

/** Stop with a line that names the setting when the factors of the first ai-use source is not text. */
const checkFactors = (ai, project) => checkPath(ai, "factors", "file", project.file ? `The first "ai-use" source in ${project.file}` : 'The first "ai-use" source');

const isAiUse = (s) => (typeof s === "string" ? s : s?.module) === "ai-use";

/**
 * The settings with a collector store added to the first ai-use source, so each request of the store counts once.
 * With no ai-use source, the added one reads only the store (dir false), so the report reads no AI use folder that
 * the settings do not name.
 */
function withLiveStore(project, store) {
  const sources = project.sources ?? DEFAULT_SOURCES;
  const at = sources.findIndex(isAiUse);
  if (at < 0) return { ...project, sources: [...sources, { module: "ai-use", dir: false, liveStore: store }] };
  const resolve = resolverFor(project);
  // Another ai-use source that names the same store does not read it again.
  const sameStore = (s) => isAiUse(s) && typeof s?.liveStore === "string" && resolve(s.liveStore) === store;
  return { ...project, sources: sources.map((s, i) => (i === at ? { ...(typeof s === "string" ? { module: s } : s), liveStore: store } : sameStore(s) ? { ...s, liveStore: null } : s)) };
}

/** The line that names the ai-use source that reads the collector store, or null when the settings list fewer than two ai-use sources. */
function liveStoreLine(project, store) {
  const ais = (project.sources ?? DEFAULT_SOURCES).filter(isAiUse);
  if (ais.length < 2) return null;
  const key = (typeof ais[0] === "string" ? undefined : ais[0].key) ?? "ai_use";
  return `Only the first "ai-use" source in ${project.file}, with the key ${key}, reads the collector store ${store}.`;
}

/** A line for `collect` when no ai-use source of the settings reads `dir`, or null. */
function unreadNote(project, dir) {
  const resolve = resolverFor(project);
  const readers = (project.sources ?? DEFAULT_SOURCES)
    .filter((s) => (typeof s === "string" ? s : s?.module) === "ai-use")
    .map((s) => {
      try { return aiUseDir(typeof s === "string" ? {} : s, resolve); } catch { return null; } // a source with a bad dir reads no folder
    });
  const folders = readers.filter(Boolean);
  if (folders.includes(dir)) return null;
  if (!readers.length) return `The settings list no "ai-use" source, so \`report\` does not read ${dir}. Add { "module": "ai-use", "dir": "..." } to "sources". \`report\` reads only the folders that its sources name.`;
  const where = project.sources ? project.file : "the default sources";
  if (!folders.length) return `No "ai-use" source in ${where} reads ${dir}, and none of them reads a folder of AI use files.`;
  if (!project.file) return `No "ai-use" source reads ${dir}. There is no emissions-tracker.json in ${project.baseDir}, so \`report\` in that folder reads ${folders.join(", ")}.`;
  return `No "ai-use" source in ${where} reads ${dir}. Folders that \`report\` reads: ${folders.join(", ")}.`;
}

/**
 * The folder that `collect` writes to when --dir is not given: the folder of the first ai-use source, the one whose
 * options `collect` checks. With no ai-use source in the settings, `report` reads no AI use folder, so collect stops.
 */
function collectDir(project) {
  const resolve = resolverFor(project);
  const spec = (project.sources ?? DEFAULT_SOURCES).find((s) => (typeof s === "string" ? s : s?.module) === "ai-use");
  if (!spec) throw new Error(`${project.file} lists no "ai-use" source, so \`report\` reads no AI use files and collect has no folder to write to. Add { "module": "ai-use" } to "sources", or give --dir <path>.`);
  const where = project.sources ? project.file : "the default sources";
  const options = typeof spec === "string" ? {} : spec;
  let dir;
  try {
    dir = aiUseDir(options, resolve);
  } catch {
    throw new Error(`The first "ai-use" source in ${where} has "dir": ${JSON.stringify(options.dir)}. "dir" must be the path of a folder, as text.`);
  }
  if (!dir) throw new Error(`The first "ai-use" source in ${where} has "dir": ${JSON.stringify(options.dir)}, so it reads no folder and collect has no folder to write to. Give --dir <path>, or give that source a folder in "dir".`);
  return dir;
}

async function saveCalls(found, report, project, opts, say, match, cwd) {
  const ai = aiOptions(project);
  const named = text(opts, "dir");
  // A --dir is relative to the current folder; the source's dir is relative to the settings file, where the report reads it.
  const dir = named ? resolve(cwd, named) : collectDir(project);
  const { added, file, written } = await writeRecords(found, { dir, label: opts.label ?? hostname() });
  printFound(report, say);
  if (!found.size) say(`No session matched ${match.source}. --match is a regular expression for project folder paths.`);
  if (!written) return say(found.size ? found.size === 1 ? `The record is already in another file of ${join(dir, "requests")}, so no file was written.` : `All ${n(found.size)} records are already in other files of ${join(dir, "requests")}, so no file was written.` : "No records, so no file was written.");
  checkFactors(ai, project);
  const factors = await loadAiFactors(ai.factors ? resolve(project.baseDir, ai.factors) : null, ai.modelClasses, ai.region);
  const stored = await readJsonlDir(join(dir, "requests"));
  const modelless = stored.filter((r) => !r || !r.model).length;
  const summary = summarize(dedupeCalls(stored), factors);
  say(`New records: ${n(added)}. Total in the AI use directory: ${count(summary.total.calls, "record", "records")}, ${n(summary.total.tokens)} tokens.`);
  if (modelless > 0) say(`The AI use directory has ${count(modelless, "record", "records")} with no model name. The report leaves them out.`);
  say(`Wrote ${file}`);
  printTotals(summary, say);
  let unread = null;
  try { unread = unreadNote(project, dir); } catch { /* report gives its own error for a bad dir */ }
  if (unread) say(unread);
}

const notAccepted = (rejected) => `The collector did not accept ${n(rejected)} records. The next run sends them again. One possible cause: a collector accepts a tool that is not built in only with --tools.`;

/** --send-timeout in seconds, from 1 to 80. */
function sendSeconds(opts, fallback) {
  const seconds = Number(opts["send-timeout"] ?? fallback);
  if (!(seconds >= 1 && seconds <= 80)) throw new Error("--send-timeout must be a number of seconds from 1 to 80.");
  return seconds;
}

/** The port from --port, then PORT, then 4318: a whole number from 0 to 65535 (0 lets the system choose). A blank PORT counts as not set. */
function portOf(opts, env) {
  const fromEnv = env.PORT?.trim() ? env.PORT : undefined;
  const [name, raw] = opts.port !== undefined ? ["--port", opts.port] : fromEnv !== undefined ? ["PORT", fromEnv] : ["PORT", 4318];
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`${name} must be a whole number from 0 to 65535.`);
  return port;
}

async function push(opts, say, io) {
  const seconds = sendSeconds(opts, 60);
  const since = sinceOf(opts);
  const tools = toolsOf(opts);
  const { machine, project } = await context(opts, io);
  const address = collectorAddress(opts, io.env, project, machine);
  if (!address) throw new Error("No collector address. Run `emissions-tracker setup`, or give --endpoint.");
  // The token that setup saved goes only to the endpoint that setup saved (see tokenFor).
  const { url, token, stateFile } = sendTarget(address, machine, io.env);
  const agents = await loadAgents(project.agents, project.baseDir);
  const { found, report } = await gather({ match: matchOf(opts, machine, project), since, tools, agents, env: io.env });
  let result;
  try {
    result = await pushCalls(found, { url, token, stateFile, signal: AbortSignal.timeout(Math.floor(seconds * 1000)) });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new Error(`${err.message} The send stopped after ${seconds} s. Run push again when the collector answers, or give a longer --send-timeout.`);
    throw err;
  }
  const { pushed, rejected } = result;
  printFound(report, say);
  say(`Sent ${n(pushed)} new or changed records to ${url}.`);
  if (rejected) say(notAccepted(rejected));
}

/** Claude Code passes the hook's input as JSON on standard input. */
async function hookInput(stdin) {
  if (stdin == null || stdin.isTTY) return {};
  let body = "";
  stdin.setEncoding("utf8");
  const read = (async () => {
    for await (const chunk of stdin) body += chunk;
  })();
  let timer;
  await Promise.race([read, new Promise((r) => (timer = setTimeout(r, 2000)))]);
  clearTimeout(timer);
  stdin.destroy();
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

/**
 * The `hook` command. A Stop hook must never fail the turn, so an error is printed and the
 * function returns.
 */
async function hook(opts, say, io, wrong) {
  try {
    await runHook(opts, say, io, wrong);
  } catch (err) {
    say(`emissions-tracker hook: ${err.message}`);
  }
}

/** The send ends at most this long after the hook's process started, well inside Claude Code's 120-second hook timeout. */
const SEND_END_MS = 80_000;

/** `wrong` is the error of a wrong option, reported only in a cloud session or with --always. */
async function runHook(opts, say, io, wrong) {
  const { env } = io;
  if (!opts.always && !isCloudSession(env)) return;
  if (wrong) throw wrong;
  const since = sinceOf(opts);
  const tools = toolsOf(opts);
  const input = await hookInput(io.stdin);
  const dir = env.CLAUDE_PROJECT_DIR || input.cwd || io.cwd;
  const { machine, project } = await context(opts, { env, cwd: dir });
  const match = new RegExp(String(opts.match ?? project.match ?? machine.match ?? folderPattern(basename(dir))), "i");
  const agents = await loadAgents(project.agents, project.baseDir);
  const { found, report } = await gather({ match, since, tools, agents, env });
  const endpoint = collectorAddress(opts, env, project, machine);
  if (endpoint) {
    try {
      const seconds = sendSeconds(opts, 60);
      // In a cloud session the platform's proxy can add the real token (docs/cloud.md), so the placeholder is the fallback.
      const { url, token, stateFile, notice } = sendTarget(endpoint, machine, env, { fallback: PROXY_TOKEN });
      if (notice) say(notice);
      // Claude Code stops the hook 120 seconds after it starts. The send stops after `seconds`, and
      // in any case 80 seconds after this Node process started (reading the session files also
      // takes time), so the hook still has time to write the AI use file. Time that npx spends
      // before Node starts is outside this count.
      const ms = Math.floor(Math.min(seconds * 1000, SEND_END_MS - performance.now()));
      if (ms <= 0) throw Object.assign(new Error("hook ran too long to send"), { name: "TimeoutError" });
      const { pushed, rejected } = await pushCalls(found, { url, token, stateFile, signal: AbortSignal.timeout(ms) });
      say(`Sent ${n(pushed)} new or changed records to ${url}.`);
      if (rejected) say(notAccepted(rejected));
      return;
    } catch (err) {
      const why = err.name === "TimeoutError" ? "no answer in time" : err.message;
      say(`Could not send to the collector (${why}). Writing the AI use file instead.`);
    }
  }
  const label = text(opts, "label") ?? cloudLabel(input.session_id ?? env.CLAUDE_CODE_SESSION_ID);
  await saveCalls(found, report, project, { ...opts, label }, say, match, io.cwd);
}

const CLOSED_INPUT = "No answer was read, because standard input is closed. Give --endpoint and --token, or set EMISSIONS_TRACKER_TOKEN.";
/**
 * One reader for the whole command: piped input can have the answers to several questions.
 * ask(question, { hide: true }) shows no typed characters when standard input is a terminal.
 */
function questioner(io) {
  let reader = null;
  async function ask(question, { hide = false } = {}) {
    if (io.stdin == null) throw new Error(CLOSED_INPUT);
    reader ??= (() => {
      // In a terminal the reader puts the terminal in raw mode and shows each typed character itself,
      // so it can edit the line (arrow keys, backspace). With piped input it only splits lines.
      // With a terminal as input, the prompt goes to standard error when standard output is not a terminal (for example `setup > log`).
      const screen = io.stdin.isTTY && !io.out.isTTY && io.err?.isTTY ? io.err : io.out;
      const terminal = Boolean(io.stdin.isTTY && screen.isTTY);
      const state = { muted: false };
      const output = new Writable({
        write(chunk, _encoding, done) {
          if (!state.muted) screen.write(chunk);
          done();
        },
      });
      Object.defineProperty(output, "columns", { get: () => screen.columns });
      // historySize 0: the reader keeps no earlier answers, so the arrow keys cannot show the token again.
      const rl = createInterface({ input: io.stdin, output, terminal, historySize: 0 });
      return { rl, lines: rl[Symbol.asyncIterator](), state, screen, terminal };
    })();
    const muted = hide && reader.terminal;
    try {
      reader.rl.setPrompt(muted ? question.replace(/: $/, " (not shown): ") : question);
      reader.rl.prompt();
    } catch (err) {
      // A terminal can close the reader (Ctrl-D) before this question is shown. The next read then gives
      // an answer that was already buffered, or reports that input is closed.
      if (err.code !== "ERR_USE_AFTER_CLOSE") throw err;
    }
    reader.state.muted = muted;
    try {
      const { value, done } = await reader.lines.next();
      if (done) throw new Error(CLOSED_INPUT);
      return value.trim();
    } finally {
      if (muted) {
        reader.state.muted = false;
        reader.screen.write("\n"); // the reader's own line end was not shown
      }
    }
  }
  const close = () => {
    reader?.rl.close();
    reader = null;
  };
  return { ask, close };
}

async function setup(opts, say, io) {
  const checkSeconds = sendSeconds(opts, 15);
  const tools = toolsOf(opts);
  const { ask, close } = questioner(io);
  try {
    if (isCloudSession(io.env) && !opts.remove) say("This is a cloud session: settings written here are lost with the container. See docs/cloud.md for the Stop hook that records cloud sessions.");
    const machine = await loadMachineConfig(io.env);
    // A removal asks nothing and needs no address: setupMachine falls back to the saved one, then to the one an earlier removal kept.
    let endpoint = text(opts, "endpoint") ?? null;
    if (!opts.remove) {
      endpoint ??= machine.endpoint ?? (await ask("Collector base URL (for example https://example.org/ai-use): "));
      if (!endpoint) throw new Error("Give --endpoint <url>.");
    }
    let token = opts.token ?? io.env.EMISSIONS_TRACKER_TOKEN ?? null;
    if (!opts.remove && !token) token = await ask("Collector token: ", { hide: true });
    // Close the reader before the collector check: in raw mode a key such as Ctrl-Y could show the token again.
    close();
    await setupMachine({
      endpoint: endpoint ?? undefined,
      token,
      match: text(opts, "match"),
      project: text(opts, "project"),
      tools,
      force: Boolean(opts.force),
      check: !opts["no-check"],
      remove: Boolean(opts.remove),
      checkSeconds,
      log: say,
      env: io.env,
    });
  } finally {
    close();
  }
}

async function tag(opts, say, io) {
  if (opts["remove-cloud"] || opts.cloud) {
    const root = resolve(io.cwd, text(opts, "dir") ?? ".");
    const claude = join(root, ".claude", "settings.json");
    const { settings } = await readJsonFile(claude);
    const command = text(opts, "hook-command") ?? cloudHookCommand();
    const next = opts["remove-cloud"] ? removeRepoCloudHook(settings) : mergeRepoCloudHook(settings, command);
    await writeText(claude, `${JSON.stringify(next, null, 2)}\n`, { existed: false });
    say(opts["remove-cloud"] ? `Removed the cloud Stop hook from ${claude}.` : `Added the cloud Stop hook to ${claude}. Commit it. See docs/cloud.md for sending to a collector.`);
    if (opts["remove-cloud"]) return;
  }
  const machine = await loadMachineConfig(io.env);
  const project = text(opts, "project") ?? machine.project;
  // The cloud hook works without the telemetry tag, so --cloud alone does not need one.
  if (opts.cloud && !project) return;
  if (!project || !/^[A-Za-z0-9_.-]+$/.test(project)) throw new Error("Give --project <name> (letters, digits, dot, dash, underscore).");
  const root = resolve(io.cwd, opts.dir ?? ".");
  const claude = join(root, ".claude", "settings.json");
  const { settings } = await readJsonFile(claude);
  // Repository files are tracked by git, so no backup copy is made.
  await writeText(claude, `${JSON.stringify(mergeRepoClaude(settings, project), null, 2)}\n`, { existed: false });
  const gemini = join(root, ".gemini", ".env");
  const geminiEnv = (await readTextIfExists(gemini)) ?? "";
  await writeText(gemini, mergeRepoGeminiEnv(geminiEnv, project), { existed: false });
  say(`Tagged ${root} as project=${project} in .claude/settings.json and .gemini/.env. Commit both files.`);
  say("Gemini CLI reads .gemini/.env only in a folder you trust (/permissions in Gemini CLI).");
  say("If .gitignore excludes .env files, add an exception: !.gemini/.env (it contains no secret).");
}

async function serve(opts, say, io) {
  const raw = io.env.EMISSIONS_TRACKER_TOKEN;
  const { token, hasControl, hasWide } = cleanToken(raw ?? "");
  const storeDir = opts.store ?? io.env.EMISSIONS_TRACKER_STORE;
  const projectTag = opts.project ?? io.env.EMISSIONS_TRACKER_PROJECT;
  if (hasControl) throw new Error("EMISSIONS_TRACKER_TOKEN has a line break or another control character. Set a token without them (for example: openssl rand -hex 32).");
  if (hasWide) throw new Error("EMISSIONS_TRACKER_TOKEN has a character above U+00FF (for example € or an emoji), and no client can send it in a request header. Set a token that has only Latin-1 characters (for example: openssl rand -hex 32).");
  if (!token) throw new Error("Set EMISSIONS_TRACKER_TOKEN (for example: openssl rand -hex 32).");
  if (!storeDir || storeDir === true) throw new Error("Give --store <dir>.");
  if (!projectTag || projectTag === true) throw new Error('Give --project <name>, or --project "*" to keep every session.');
  const port = portOf(opts, io.env);
  const projects = list(projectTag, opts.project !== undefined ? "--project" : "EMISSIONS_TRACKER_PROJECT");
  const tools = text(opts, "tools");
  const extraTools = tools ? list(tools, "--tools") : [];
  const store = resolve(io.cwd, String(storeDir));
  const config = opts.report ? await loadProjectConfig({ file: opts.config, cwd: io.cwd }) : null;
  const report = config ? withLiveStore(config, store) : null;
  // Build the report once before the server starts, so a wrong settings file stops the command here and not at the first request.
  if (report) {
    await buildReport(report);
    const line = liveStoreLine(config, store);
    if (line) say(line);
  }
  startServer({
    port,
    host: opts.host ?? "127.0.0.1",
    token,
    storeDir: store,
    project: projects,
    tools: extraTools,
    report,
    log: say,
  });
}

async function report(opts, say, io) {
  // When standard output holds JSON, every other line goes to standard error so that the JSON stays valid.
  const toStdout = opts.json === "-" || opts.json === true;
  const tell = toStdout ? (s) => io.err.write(`${s}\n`) : say;
  // The report reads only the project settings, so damaged machine settings do not stop it.
  let project = await loadProjectConfig({ file: opts.config, cwd: io.cwd });
  if (opts.live) {
    const store = resolve(io.cwd, String(opts.live));
    const line = liveStoreLine(project, store);
    project = withLiveStore(project, store);
    if (line) tell(line);
  }
  if (!project.file) {
    tell(`No emissions-tracker.json found in ${project.baseDir}. Using the default paths data/ai-use, data/travel.json and data/other.json in that folder.`);
  }
  const r = await buildReport(project, opts.today ? { today: String(opts.today) } : {});
  const pub = publicReport(r);
  if (opts.json) {
    const json = JSON.stringify(pub, null, 2) + "\n";
    if (toStdout) io.out.write(json);
    else {
      const file = resolve(io.cwd, String(opts.json));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, json);
      tell(`Wrote ${opts.json}`);
    }
  }
  if (opts.html) {
    const file = resolve(io.cwd, String(opts.html));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, renderHtml(pub));
    tell(`Wrote ${opts.html}`);
  }
  if (!opts.json && !opts.html) for (const line of reportText(pub)) say(line);
  noteLines(r.notes ?? []).forEach(tell);
}

/**
 * Run a command. `io` holds everything the command takes from the process: `env` (a plain object),
 * `cwd` (an absolute folder), `stdin` (a readable stream or null), and `out` and `err` (objects with
 * `write(text)`). Only the entry block below reads the process itself.
 */
export async function main(argv, io = {}) {
  if (!io.cwd) throw new Error("main: io.cwd is required");
  const discard = { write() {} };
  io = { env: {}, stdin: null, out: discard, err: discard, ...io };
  const say = (s) => io.out.write(`${s}\n`);
  const [command, ...rest] = argv;
  const checked = Object.hasOwn(ACCEPTS, command);
  let opts;
  let wrong = null;
  try {
    opts = parseArgs(rest, checked ? command : null);
  } catch (err) {
    // A Stop hook must never fail, and outside a cloud session it does nothing, so the hook reports the error itself.
    if (command !== "hook") throw err;
    wrong = err;
    opts = parseArgs(rest);
  }
  const quiet = opts.quiet === true ? () => {} : say;
  if (checked && !wrong && opts.help) return say(HELP);
  switch (command) {
    case "estimate":
      return estimate(opts, say, io);
    case "collect":
      return collect(opts, quiet, io);
    case "push":
      return push(opts, quiet, io);
    case "setup":
      return setup(opts, say, io);
    case "tag":
      return tag(opts, say, io);
    case "hook":
      return hook(opts, quiet, io, wrong);
    case "statusline":
      // The status line reads file descriptor 0 itself, at once, so it does not use io.stdin.
      return runStatusline({ env: io.env, stdout: io.out });
    case "serve":
      return serve(opts, say, io);
    case "report":
      return report(opts, say, io);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return say(HELP);
    default:
      // An option given before the command can be a token, so the message does not show it.
      if (command.startsWith("-")) throw new Error("Give the command before its options, for example `emissions-tracker setup --token <token>`. Run `emissions-tracker help`.");
      throw new Error(`Unknown command "${command}". Run \`emissions-tracker help\`.`);
  }
}

// npm installs the command as a link, so compare real paths.
const invoked = process.argv[1] ? pathToFileURL(realpathSync(resolve(process.argv[1]))).href : null;
if (invoked === import.meta.url) {
  // console.log ignored write errors. A closed pipe must not stop the command either (a hook must exit 0).
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  const io = { env: process.env, cwd: process.cwd(), stdin: process.stdin, out: process.stdout, err: process.stderr };
  main(process.argv.slice(2), io).catch((err) => {
    if (!process.argv.includes("--quiet")) io.err.write(`${err.message}\n`);
    process.exit(1);
  });
}
