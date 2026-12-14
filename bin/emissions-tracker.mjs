#!/usr/bin/env node
// Command line for emissions-tracker. Run `emissions-tracker help`.
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { dedupeCalls } from "../src/ai/calls.mjs";
import { summarize } from "../src/ai/energy.mjs";
import { TOOLS, gather, pushCalls, writeRecords } from "../src/ai/collect.mjs";
import { loadAgents } from "../src/ai/agents.mjs";
import { PROXY_TOKEN, cloudHookCommand, cloudLabel, folderPattern, isCloudSession, mergeRepoCloudHook, removeRepoCloudHook } from "../src/ai/cloud.mjs";
import { loadAiFactors } from "../src/ai/factors.mjs";
import { runStatusline } from "../src/ai/readers/antigravity.mjs";
import { mergeRepoClaude, mergeRepoGeminiEnv, readJsonFile, readText, setupMachine, writeText } from "../src/ai/setup.mjs";
import { endpoints, loadMachineConfig, loadProjectConfig, machineHome, sourceOptions, tokenFor, withSourceOptions, withheldNotice } from "../src/config.mjs";
import { buildReport, publicReport } from "../src/report/build.mjs";
import { renderHtml } from "../src/report/html.mjs";
import { isAiInfo, kwhDigits } from "../src/report/series.mjs";
import { startServer } from "../src/collector/node-server.mjs";
import { BUILTIN_SOURCES, checkOptions } from "../src/sources/index.mjs";
import { readJsonlDir } from "../src/util/files.mjs";

const HELP = `emissions-tracker: record AI use and travel, and report the emissions.

Usage: emissions-tracker <command> [options]

Recording AI use on a machine
  collect     Read the agents' local files and add the model requests to an AI use file.
                --label <name>    file name (default: this computer's name)
                --dir <path>      AI use directory (default: dir of the ai-use source)
  push        Read the agents' local files and send new model requests to the collector.
  setup       Set up Claude Code, Gemini CLI, Codex and Antigravity to send AI use to a collector.
                --endpoint <url>  collector's base URL
                --token <token>   collector token (or EMISSIONS_TRACKER_TOKEN, or a prompt)
                --force           replace telemetry settings for another collector
                --no-check        do not test the token first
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
                failure writes <dir>/requests/cloud-<session>.jsonl. Does nothing outside
                a cloud session unless given --always. Never fails the hook.
                --send-timeout <seconds>   stop a send that has no answer after this time
                                  and write the file instead (default 60, at most 80)
  statusline  Used by Antigravity as its status line command.

  collect and push accept:
                --match <regex>   which project folders count (default: the machine's match setting)
                --tools <list>    some of ${TOOLS.join(",")}
                --recent <hours>  read only files changed in the last N hours
                --quiet           print nothing

Collecting and reporting
  serve       Run a standalone collector.
                --store <dir>     folder for the stored model requests (or EMISSIONS_TRACKER_STORE)
                --project <name>  tag that a telemetry session must have; "*" accepts all
                --port <n>        default 4318;  --host <addr>  default 127.0.0.1
                --report          also answer GET /report and /report.json
                --tools <list>    extra tool names to accept from custom agent modules
                The token comes from EMISSIONS_TRACKER_TOKEN.
  report      Print totals, or write them as a page or JSON.
                --html <file>     write a self-contained HTML page
                --json <file>     write the public report as JSON ("-" for standard output)
                --live <dir>      also read a collector store directory
                --today <date>    count entries up to this date (YYYY-MM-DD)

  Every command accepts --config <file> (default: emissions-tracker.json in this directory).
  Docs: https://github.com/Ecosystem-Science-Lab/emissions-tracker
`;

const FLAGS = new Set(["push", "quiet", "force", "no-check", "remove", "report", "help", "cloud", "remove-cloud", "always"]);

/** --key value pairs; known flags take no value. Other words (such as the JSON that Codex's notify hook appends) are ignored. */
export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    o[key] = FLAGS.has(key) || next === undefined || next.startsWith("--") ? true : argv[++i];
  }
  return o;
}

const n = (x) => x.toLocaleString("en-US");
const count = (x, one, many) => `${n(x)} ${x === 1 ? one : many}`;
const fixed = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

async function context(opts, cwd = process.cwd(), env = process.env) {
  const machine = await loadMachineConfig(env);
  const project = await loadProjectConfig({ file: opts.config, cwd });
  return { machine, project };
}

function matchOf(opts, machine, project) {
  const m = opts.match ?? project.match ?? machine.match;
  if (!m || m === true) throw new Error("Give --match <regex> (the text that identifies your project folders), or set it with `emissions-tracker setup`.");
  return new RegExp(String(m), "i");
}

const sinceOf = (opts) => {
  const hours = Number(opts.recent);
  return Number.isFinite(hours) && hours > 0 ? Date.now() - hours * 3_600_000 : 0;
};

const toolsOf = (opts) => (opts.tools ? String(opts.tools).split(",").map((t) => t.trim()) : null);

function printFound(report, say) {
  for (const [tool, v] of Object.entries(report)) {
    const extra = v.shortfalls ? ` (${n(v.shortfalls)} for requests in a session total that the log does not have)` : "";
    say(`${tool}: ${count(v.records, "record", "records")} from ${count(v.files, "file", "files")}${extra}`);
  }
}

function printTotals(summary, say) {
  const t = summary.total;
  const kd = kwhDigits(t.kwh.central);
  say(`Electricity, kWh: ${fixed(t.kwh.central, kd)} (${fixed(t.kwh.low, kd)} to ${fixed(t.kwh.high, kd)})`);
  say(`Emissions, kg CO2e: ${fixed(t.kg_co2e.central, 3)} (${fixed(t.kg_co2e.low, 3)} to ${fixed(t.kg_co2e.high, 3)}); AI factors ${summary.factors_version}, grid ${summary.grid_id}`);
  unplacedNote(summary, say);
}

function unplacedNote(summary, say) {
  if (summary?.unplaced_models?.length) say(`No model class matches: ${summary.unplaced_models.join(", ")}. The report uses the frontier class for these models. To give a model another class, add modelClasses to the ai-use source (docs/extending.md).`);
}

async function collect(opts, say) {
  const { machine, project } = await context(opts);
  aiOptions(project);
  const agents = await loadAgents(project.agents, project.baseDir);
  const match = matchOf(opts, machine, project);
  const { found, report } = await gather({ match, since: sinceOf(opts), tools: toolsOf(opts), agents });
  await saveCalls(found, report, project, opts, say, match);
}

/** The options of the project's ai-use source. A renamed or misspelled option stops the command before it writes a file. */
function aiOptions(project) {
  const ai = sourceOptions(project, "ai-use") ?? {};
  checkOptions(BUILTIN_SOURCES["ai-use"], ai, "ai-use");
  return ai;
}

async function saveCalls(found, report, project, opts, say, match) {
  const ai = aiOptions(project);
  const named = Boolean(opts.dir && opts.dir !== true);
  // A --dir is relative to the current folder; the source's dir is relative to the settings file, where the report reads it.
  const dir = named ? resolve(String(opts.dir)) : resolve(project.baseDir, ai.dir ?? "data/ai-use");
  const { added, file, written } = await writeRecords(found, { dir, label: opts.label ?? hostname() });
  printFound(report, say);
  if (!found.size) say(`No session matched ${match.source}. --match is a regular expression for project folder paths.`);
  if (!written) return say(found.size ? found.size === 1 ? `The record is already in another file of ${join(dir, "requests")}, so no file was written.` : `All ${n(found.size)} records are already in other files of ${join(dir, "requests")}, so no file was written.` : "No records, so no file was written.");
  const factors = await loadAiFactors(ai.factors ? resolve(project.baseDir, ai.factors) : null, ai.modelClasses, ai.region);
  const stored = await readJsonlDir(join(dir, "requests"));
  const modelless = stored.filter((r) => !r || !r.model).length;
  const summary = summarize(dedupeCalls(stored), factors);
  say(`New records: ${n(added)}. Total in the AI use directory: ${count(summary.total.calls, "record", "records")}, ${n(summary.total.tokens)} tokens.`);
  if (modelless > 0) say(`The AI use directory has ${count(modelless, "record", "records")} with no model name. The report leaves them out.`);
  say(`Wrote ${file}`);
  printTotals(summary, say);
  if (project.sources && !sourceOptions(project, "ai-use") && !named) say(`The settings list no "ai-use" source, so \`report\` does not read ${dir}. Add { "module": "ai-use", "dir": "..." } to "sources". \`report\` reads only the folders that its sources name.`);
}

const notAccepted = (rejected) => `The collector did not accept ${n(rejected)} records. The next run sends them again. One possible cause: a collector accepts a tool that is not built in only with --tools.`;

async function push(opts, say) {
  const { machine, project } = await context(opts);
  const address = opts.endpoint ?? process.env.EMISSIONS_TRACKER_ENDPOINT ?? project.collector?.endpoint ?? machine.endpoint;
  if (!address || address === true) throw new Error("No collector address. Run `emissions-tracker setup`, or give --endpoint.");
  const { base, calls: url } = endpoints(String(address));
  // The token that setup saved goes only to the endpoint that setup saved (see tokenFor).
  const { token, withheld, saved } = tokenFor(base, machine);
  if (withheld) throw new Error(`${withheldNotice(base, saved)} To send there, set EMISSIONS_TRACKER_TOKEN to the token of that collector, or run \`emissions-tracker setup --endpoint ${base}\`.`);
  const agents = await loadAgents(project.agents, project.baseDir);
  const { found, report } = await gather({ match: matchOf(opts, machine, project), since: sinceOf(opts), tools: toolsOf(opts), agents });
  const { pushed, rejected } = await pushCalls(found, { url, token, stateFile: join(machineHome(), "pushed.json") });
  printFound(report, say);
  say(`Sent ${n(pushed)} new or changed records to ${url}.`);
  if (rejected) say(notAccepted(rejected));
}

/** Claude Code passes the hook's input as JSON on standard input. */
async function hookInput() {
  if (process.stdin.isTTY) return {};
  let text = "";
  process.stdin.setEncoding("utf8");
  const read = (async () => {
    for await (const chunk of process.stdin) text += chunk;
  })();
  let timer;
  await Promise.race([read, new Promise((r) => (timer = setTimeout(r, 2000)))]);
  clearTimeout(timer);
  process.stdin.destroy();
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/**
 * The `hook` command. `env` and `input` stand in for the process's own in tests. A Stop hook must
 * never fail the turn, so an error is printed and the function returns.
 */
export async function hook(opts, say, env = process.env, input = null) {
  try {
    await runHook(opts, say, env, input);
  } catch (err) {
    say(`emissions-tracker hook: ${err.message}`);
  }
}

/** The send ends at most this long after the hook's process started, well inside Claude Code's 120-second hook timeout. */
const SEND_END_MS = 80_000;

async function runHook(opts, say, env, input) {
  if (!opts.always && !isCloudSession(env)) return;
  input ??= await hookInput();
  const dir = env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const { machine, project } = await context(opts, dir, env);
  const match = new RegExp(String(opts.match ?? project.match ?? machine.match ?? folderPattern(basename(dir))), "i");
  const agents = await loadAgents(project.agents, project.baseDir);
  const { found, report } = await gather({ match, since: sinceOf(opts), tools: toolsOf(opts), agents, env });
  const endpoint = opts.endpoint ?? env.EMISSIONS_TRACKER_ENDPOINT ?? project.collector?.endpoint ?? machine.endpoint;
  if (endpoint && endpoint !== true) {
    const seconds = Number(opts["send-timeout"] ?? 60);
    if (!(seconds >= 1 && seconds <= 80)) throw new Error("--send-timeout must be a number of seconds from 1 to 80.");
    try {
      const { base, calls: url } = endpoints(String(endpoint));
      const { token: own, withheld, saved } = tokenFor(base, machine, env);
      if (withheld) say(withheldNotice(base, saved));
      // In a cloud session the platform's proxy can add the real token (docs/cloud.md).
      const token = own || PROXY_TOKEN;
      // Claude Code stops the hook 120 seconds after it starts. The send stops after `seconds`, and
      // in any case 80 seconds after this Node process started (reading the session files also
      // takes time), so the hook still has time to write the AI use file. Time that npx spends
      // before Node starts is outside this count.
      const ms = Math.floor(Math.min(seconds * 1000, SEND_END_MS - performance.now()));
      if (ms <= 0) throw Object.assign(new Error("hook ran too long to send"), { name: "TimeoutError" });
      const { pushed, rejected } = await pushCalls(found, { url, token, stateFile: join(machineHome(env), "pushed.json"), signal: AbortSignal.timeout(ms) });
      say(`Sent ${n(pushed)} new or changed records to ${url}.`);
      if (rejected) say(notAccepted(rejected));
      return;
    } catch (err) {
      const why = err.name === "TimeoutError" ? "no answer in time" : err.message;
      say(`Could not send to the collector (${why}). Writing the AI use file instead.`);
    }
  }
  const label = opts.label && opts.label !== true ? String(opts.label) : cloudLabel(input.session_id ?? env.CLAUDE_CODE_SESSION_ID);
  await saveCalls(found, report, project, { ...opts, label }, say, match);
}

const CLOSED_INPUT = "No answer was read, because standard input is closed. Give --endpoint and --token, or set EMISSIONS_TRACKER_TOKEN.";
let reader = null; // one reader for the whole command: piped input can have the answers to several questions
async function ask(question) {
  reader ??= (() => {
    // In a terminal the reader edits the line (arrow keys, backspace); with piped input it only splits lines.
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
    return { rl, lines: rl[Symbol.asyncIterator]() };
  })();
  try {
    reader.rl.setPrompt(question);
    reader.rl.prompt();
  } catch (err) {
    // A terminal can close the reader (Ctrl-D) before this question is shown. The next read then gives
    // an answer that was already buffered, or reports that input is closed.
    if (err.code !== "ERR_USE_AFTER_CLOSE") throw err;
  }
  const { value, done } = await reader.lines.next();
  if (done) throw new Error(CLOSED_INPUT);
  return value.trim();
}
const closeReader = () => {
  reader?.rl.close();
  reader = null;
};

async function setup(opts, say) {
  try {
    if (isCloudSession() && !opts.remove) say("This is a cloud session: settings written here are lost with the container. See docs/cloud.md for the Stop hook that records cloud sessions.");
    const machine = await loadMachineConfig();
    // A removal asks nothing and needs no address: setupMachine falls back to the saved one, then to the one an earlier removal kept.
    let endpoint = opts.endpoint && opts.endpoint !== true ? String(opts.endpoint) : null;
    if (!opts.remove) {
      endpoint ??= machine.endpoint ?? (await ask("Collector base URL (for example https://example.org/ai-use): "));
      if (!endpoint) throw new Error("Give --endpoint <url>.");
    }
    let token = opts.token ?? process.env.EMISSIONS_TRACKER_TOKEN ?? null;
    if (!opts.remove && !token) token = await ask("Collector token: ");
    await setupMachine({
      endpoint: endpoint ?? undefined,
      token,
      match: opts.match && opts.match !== true ? String(opts.match) : undefined,
      project: opts.project && opts.project !== true ? String(opts.project) : undefined,
      tools: opts.tools ? String(opts.tools).split(",").map((t) => t.trim()) : null,
      force: Boolean(opts.force),
      check: !opts["no-check"],
      remove: Boolean(opts.remove),
      log: say,
    });
  } finally {
    closeReader();
  }
}

async function tag(opts, say) {
  if (opts["remove-cloud"] || opts.cloud) {
    const root = resolve(opts.dir && opts.dir !== true ? String(opts.dir) : ".");
    const claude = join(root, ".claude", "settings.json");
    const { settings } = await readJsonFile(claude);
    const command = opts["hook-command"] && opts["hook-command"] !== true ? String(opts["hook-command"]) : cloudHookCommand();
    const next = opts["remove-cloud"] ? removeRepoCloudHook(settings) : mergeRepoCloudHook(settings, command);
    await writeText(claude, `${JSON.stringify(next, null, 2)}\n`, { existed: false });
    say(opts["remove-cloud"] ? `Removed the cloud Stop hook from ${claude}.` : `Added the cloud Stop hook to ${claude}. Commit it. See docs/cloud.md for sending to a collector.`);
    if (opts["remove-cloud"]) return;
  }
  const machine = await loadMachineConfig();
  const project = opts.project && opts.project !== true ? String(opts.project) : machine.project;
  // The cloud hook works without the telemetry tag, so --cloud alone does not need one.
  if (opts.cloud && !project) return;
  if (!project || !/^[A-Za-z0-9_.-]+$/.test(project)) throw new Error("Give --project <name> (letters, digits, dot, dash, underscore).");
  const root = resolve(opts.dir ?? ".");
  const claude = join(root, ".claude", "settings.json");
  const { settings } = await readJsonFile(claude);
  // Repository files are tracked by git, so no backup copy is made.
  await writeText(claude, `${JSON.stringify(mergeRepoClaude(settings, project), null, 2)}\n`, { existed: false });
  const gemini = join(root, ".gemini", ".env");
  const { text } = await readText(gemini);
  await writeText(gemini, mergeRepoGeminiEnv(text, project), { existed: false });
  say(`Tagged ${root} as project=${project} in .claude/settings.json and .gemini/.env. Commit both files.`);
  say("Gemini CLI reads .gemini/.env only in a folder you trust (/permissions in Gemini CLI).");
  say("If .gitignore excludes .env files, add an exception: !.gemini/.env (it contains no secret).");
}

async function serve(opts, say) {
  const token = process.env.EMISSIONS_TRACKER_TOKEN;
  const storeDir = opts.store ?? process.env.EMISSIONS_TRACKER_STORE;
  const projectTag = opts.project ?? process.env.EMISSIONS_TRACKER_PROJECT;
  if (!token) throw new Error("Set EMISSIONS_TRACKER_TOKEN (for example: openssl rand -hex 32).");
  if (!storeDir || storeDir === true) throw new Error("Give --store <dir>.");
  if (!projectTag || projectTag === true) throw new Error('Give --project <name>, or --project "*" to keep every session.');
  const report = opts.report ? withSourceOptions(await loadProjectConfig({ file: opts.config }), "ai-use", { liveStore: resolve(String(storeDir)) }) : null;
  // Build the report once before the server starts, so a wrong settings file stops the command here and not at the first request.
  if (report) await buildReport(report);
  startServer({
    port: Number(opts.port ?? process.env.PORT ?? 4318),
    host: opts.host ?? "127.0.0.1",
    token,
    storeDir: resolve(String(storeDir)),
    project: String(projectTag).split(",").map((p) => p.trim()),
    tools: opts.tools && opts.tools !== true ? String(opts.tools).split(",").map((t) => t.trim()) : [],
    report,
    log: say,
  });
}

async function report(opts, say) {
  // The report reads only the project settings, so damaged machine settings do not stop it.
  let project = await loadProjectConfig({ file: opts.config });
  if (opts.live) project = withSourceOptions(project, "ai-use", { liveStore: resolve(String(opts.live)) });
  if (!project.file && opts.json !== "-" && opts.json !== true) {
    say(`No emissions-tracker.json found in ${project.baseDir}. Using the default paths data/ai-use, data/travel.json and data/other.json in that folder.`);
  }
  const r = await buildReport(project, opts.today ? { today: String(opts.today) } : {});
  const pub = publicReport(r);
  if (opts.json) {
    const text = JSON.stringify(pub, null, 2) + "\n";
    if (opts.json === "-" || opts.json === true) process.stdout.write(text);
    else {
      await mkdir(dirname(resolve(String(opts.json))), { recursive: true });
      await writeFile(String(opts.json), text);
      say(`Wrote ${opts.json}`);
    }
  }
  if (opts.html) {
    await mkdir(dirname(resolve(String(opts.html))), { recursive: true });
    await writeFile(String(opts.html), renderHtml(pub));
    say(`Wrote ${opts.html}`);
  }
  // The notes go to the screen, so they stay out of JSON on standard output.
  const notes = () => {
    for (const i of Object.values(pub.info ?? {})) {
      if (i?.undated_model_requests > 0) say(`The report leaves out ${i.undated_model_requests} AI ${i.undated_model_requests === 1 ? "request that has" : "requests that have"} no valid time.`);
      if (i?.records_without_model > 0) say(`The report leaves out ${i.records_without_model} AI ${i.records_without_model === 1 ? "record that has" : "records that have"} no model name.`);
    }
    for (const d of Object.values(r.details ?? {})) unplacedNote(d?.summary, say);
  };
  if (opts.json === "-" || opts.json === true) return;
  if (opts.json || opts.html) return notes();
  if (!pub.sources.length) {
    say(`No emissions recorded up to ${pub.as_of}.`);
    return notes();
  }
  const t = pub.totals;
  const d = (x) => (x < 10 ? 2 : x < 100 ? 1 : 0);
  const kg = (x) => `${fixed(x, d(x))} kg CO2e`;
  const range = (r) => (r.low === r.high ? "" : ` (${fixed(r.low, d(r.shown))} to ${fixed(r.high, d(r.shown))})`);
  say(`Up to ${pub.as_of}`);
  for (const s of pub.sources) say(`  ${pub.labels[s]}: ${kg(t[s].shown)}${range(t[s])}`);
  if (t.all) say(`  Total: ${kg(t.all.shown)}${range(t.all)}`);
  for (const y of pub.years) say(`  ${y.year}: ${kg(y.total)}`);
  if (pub.equivalents) say(pub.equivalents);
  // Each source that publishes model requests, whatever its key.
  for (const ai of Object.values(pub.info ?? {})) {
    if (isAiInfo(ai)) say(`AI use: ${count(ai.model_requests, "model request", "model requests")}, ${n(ai.tokens)} tokens.`);
  }
  notes();
}

export async function main(argv, say = console.log) {
  const [command, ...rest] = argv;
  const opts = parseArgs(rest);
  const quiet = opts.quiet ? () => {} : say;
  switch (command) {
    case "collect":
      return collect(opts, quiet);
    case "push":
      return push(opts, quiet);
    case "setup":
      return setup(opts, say);
    case "tag":
      return tag(opts, say);
    case "hook":
      return hook(opts, quiet);
    case "statusline":
      return runStatusline();
    case "serve":
      return serve(opts, say);
    case "report":
      return report(opts, say);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return say(HELP);
    default:
      throw new Error(`Unknown command "${command}". Run \`emissions-tracker help\`.`);
  }
}

// npm installs the command as a link, so compare real paths.
const invoked = process.argv[1] ? pathToFileURL(realpathSync(resolve(process.argv[1]))).href : null;
if (invoked === import.meta.url) {
  main(process.argv.slice(2)).catch((err) => {
    if (!process.argv.includes("--quiet")) console.error(err.message);
    process.exit(1);
  });
}
