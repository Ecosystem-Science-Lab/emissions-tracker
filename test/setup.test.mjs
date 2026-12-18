import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough, Writable } from "node:stream";
import { main } from "../bin/emissions-tracker.mjs";
import {
  antigravityCommand, codexNotify, geminiTelemetry, mergeAntigravity, mergeCodexToml, mergeGemini, mergeRepoClaude,
  mergeRepoGeminiEnv, mergeSettings, removeAntigravity, removeCodexToml, removeGemini, removeSettings, setupMachine,
  telemetryEnv, withProjectAttribute,
} from "../src/ai/setup.mjs";
import { defaultPaths } from "../src/ai/agents.mjs";
import { endpoints } from "../src/config.mjs";
import { cli as runCli, homeEnv, withEnv } from "./helpers.mjs";

const cli = fileURLToPath(new URL("../bin/emissions-tracker.mjs", import.meta.url));

const urls = endpoints("https://collector.example.org/ai-use");

test("endpoints: a base URL gives the logs and calls URLs; a /v1/logs URL is reduced to its base", () => {
  assert.deepEqual(urls, { base: "https://collector.example.org/ai-use", logs: "https://collector.example.org/ai-use/v1/logs", calls: "https://collector.example.org/ai-use/v1/calls" });
  assert.deepEqual(endpoints("https://collector.example.org/ai-use/v1/logs/"), urls);
  assert.throws(() => endpoints("collector.example.org"), /Not a collector URL/);
});

test("Claude Code: setup adds its settings, keeps the rest, and can be undone", () => {
  const before = { model: "opus", env: { FOO: "bar" }, permissions: { allow: ["Bash(ls)"] } };
  const { settings, conflicts } = mergeSettings(before, telemetryEnv(urls.logs, "abc123"));
  assert.deepEqual(conflicts, []);
  assert.equal(settings.env.FOO, "bar");
  assert.equal(settings.env.OTEL_EXPORTER_OTLP_HEADERS, "Authorization=Bearer abc123");
  assert.equal(settings.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, urls.logs);
  assert.deepEqual(settings.permissions, before.permissions);
  assert.deepEqual(before.env, { FOO: "bar" }, "the input is not modified");
  const other = mergeSettings({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://elsewhere.example.org/v1/logs" } }, telemetryEnv(urls.logs, "abc123"));
  assert.deepEqual(other.conflicts, ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"], "telemetry that goes elsewhere is reported, not replaced");
  const undone = removeSettings(settings, urls.logs);
  assert.deepEqual(undone.settings, before);
  assert.equal(undone.removed.length, 5);
  assert.deepEqual(removeSettings({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://elsewhere.example.org/v1/logs" } }, urls.logs).removed, []);
  const again = mergeSettings(settings, telemetryEnv(urls.logs, "new"));
  assert.deepEqual(again.conflicts, [], "a new token for the same endpoint is a token change");
});

test("Gemini CLI, Codex and Antigravity: setup adds its settings and can be undone", () => {
  const g = mergeGemini({ ui: { theme: "x" }, telemetry: { traces: false } }, geminiTelemetry(urls.base, "t"));
  assert.deepEqual(g.conflicts, []);
  assert.equal(g.settings.telemetry.otlpEndpoint, urls.base, "Gemini CLI appends /v1/logs itself");
  assert.equal(g.settings.telemetry.logPrompts, false);
  assert.deepEqual(removeGemini(g.settings, urls.base).settings, { ui: { theme: "x" }, telemetry: { traces: false } });
  assert.deepEqual(mergeGemini({ telemetry: { otlpEndpoint: "http://collector:4318" } }, geminiTelemetry(urls.base, "t")).conflicts, ["telemetry.otlpEndpoint"]);

  const toml = 'model = "gpt-5.4"\n\n[profiles.x]\nmodel = "o3"\n';
  const cmd = codexNotify("/usr/bin/node", "/opt/emissions-tracker/bin/emissions-tracker.mjs");
  const c = mergeCodexToml(toml, cmd);
  assert.deepEqual(c.conflicts, []);
  assert.ok(c.text.indexOf("notify = [") < c.text.indexOf("[profiles.x]"), "notify goes before the first table");
  assert.ok(c.text.includes('"/opt/emissions-tracker/bin/emissions-tracker.mjs", "push"'));
  assert.equal(mergeCodexToml(c.text, cmd).text, c.text, "running setup again changes nothing");
  assert.equal(removeCodexToml(c.text).text, toml);
  assert.deepEqual(mergeCodexToml('notify = ["say", "done"]\n', cmd).conflicts, ["notify"]);

  const a = mergeAntigravity({ statusLine: { type: "command", command: "~/statusline.sh" } }, antigravityCommand("/usr/bin/node", "/opt/emissions-tracker/bin/emissions-tracker.mjs"));
  assert.equal(a.previous, "~/statusline.sh");
  assert.ok(a.settings.statusLine.command.endsWith("statusline"));
  assert.equal(removeAntigravity(a.settings, a.previous).settings.statusLine.command, "~/statusline.sh");
  assert.equal(removeAntigravity(mergeAntigravity({}, antigravityCommand()).settings, null).settings.statusLine, undefined);
});

test("repository tag: project= is set, other attributes are kept", () => {
  assert.equal(withProjectAttribute("", "lab"), "project=lab");
  assert.equal(withProjectAttribute("team=x, project=old", "lab"), "project=lab,team=x");
  assert.deepEqual(mergeRepoClaude({ permissions: {} }, "lab"), { permissions: {}, env: { OTEL_RESOURCE_ATTRIBUTES: "project=lab" } });
  assert.equal(mergeRepoGeminiEnv("FOO=1\n", "lab"), "FOO=1\nOTEL_RESOURCE_ATTRIBUTES=project=lab\n");
  assert.equal(mergeRepoGeminiEnv("OTEL_RESOURCE_ATTRIBUTES=team=x\n", "lab"), "OTEL_RESOURCE_ATTRIBUTES=project=lab,team=x\n");
});

test("setupMachine and defaultPaths use the caller's HOME", async () => {
  const procHome = await mkdtemp(join(tmpdir(), "el-proc-"));
  const callerHome = await mkdtemp(join(tmpdir(), "el-caller-"));
  // The process home is a temporary folder too, so a failure of this test cannot write to the real home.
  await withEnv(homeEnv(procHome), async () => {
    const env = { HOME: callerHome, USERPROFILE: callerHome };
    await mkdir(join(callerHome, ".gemini", "antigravity-cli"), { recursive: true });
    const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
    await setupMachine({ endpoint: urls.base, token: "secret-H", match: "p", tools: ["gemini", "antigravity"], env, fetchImpl, log: () => {} });
    const read = async (f) => JSON.parse(await readFile(f, "utf8"));
    assert.equal((await read(join(callerHome, ".gemini", "settings.json"))).telemetry.otlpEndpoint, urls.base);
    assert.ok((await read(join(callerHome, ".gemini", "antigravity-cli", "settings.json"))).statusLine.command.endsWith("statusline"));
    assert.equal((await read(join(callerHome, ".emissions-tracker", "config.json"))).token, "secret-H");
    assert.deepEqual((await readdir(procHome)).sort(), [], "nothing was written to the process home");
    const paths = defaultPaths(env);
    assert.equal(paths.geminiDir, join(callerHome, ".gemini"));
    assert.equal(paths.claudeProjects, join(callerHome, ".claude", "projects"));
  });
});

test("setupMachine: configures the agents found, keeps tokens out of backups, and removes cleanly", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-home-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  const configFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await mkdir(env.CODEX_HOME, { recursive: true });
  await writeFile(claudeFile, '{"model":"opus"}\n');
  const fetchImpl = async (url) => new Response(String(url).endsWith("/v1/calls") ? '{"received":0,"accepted":0,"stored":0,"refused":[]}' : '{"partialSuccess":{}}', { status: 200 });
  const set = (token, tools) => setupMachine({ endpoint: urls.base, token, match: "my-project", tools, env, fetchImpl, log: () => {} });
  const read = async (f) => JSON.parse(await readFile(f, "utf8"));
  await set("secret-A", ["claude", "codex"]);
  const claude = await read(claudeFile);
  assert.equal(claude.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, urls.logs);
  assert.equal(claude.model, "opus");
  assert.match(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), /notify = \[.*"push"/);
  assert.deepEqual(await read(configFile), { agent_files: [{ tool: "claude", file: claudeFile }], endpoint: urls.base, token: "secret-A", match: "my-project" });
  await assert.rejects(
    setupMachine({ endpoint: urls.base, token: "tok", match: "x", tools: [], env, fetchImpl: async () => new Response(null, { status: 401 }), log: () => {} }),
    /answered 401\. The collector rejected the token\. Nothing was changed\./,
  );
  // Claude gets token A, then only Codex gets token B, then Claude gets token C. The Claude backup must not contain A.
  await set("secret-B", ["codex"]);
  await set("secret-C", ["claude"]);
  // A token written with a \u escape is also kept out of the backup.
  await writeFile(claudeFile, (await readFile(claudeFile, "utf8")).replace("secret-C", "secret\\u002dC"));
  await set("secret-D", ["claude"]);

  // Removing one agent keeps the saved token and address for the others.
  const logs = [];
  await setupMachine({ remove: true, tools: ["codex"], env, log: (s) => logs.push(s) });
  assert.match(logs.join("\n"), /token kept in .*config\.json, because the other agents use it/);
  assert.deepEqual(await read(configFile), { agent_files: [{ tool: "claude", file: claudeFile }], endpoint: urls.base, token: "secret-D", match: "my-project" });
  assert.equal(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), "");
  assert.ok((await read(claudeFile)).env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, "Claude Code still sends telemetry");

  // A full removal takes out the Claude values and the token, and keeps the address under another name.
  await setupMachine({ remove: true, env, log: () => {} });
  assert.deepEqual(await read(claudeFile), { model: "opus" });
  assert.deepEqual(await read(configFile), { match: "my-project", removed_endpoint: urls.base });
  // A second removal, and one in a home with no settings, finish with no error.
  const again = [];
  await setupMachine({ remove: true, env, log: (s) => again.push(s) });
  assert.ok(!again.some((l) => l.includes("token removed")), "no token was left to remove");
  const empty = await mkdtemp(join(tmpdir(), "el-empty-"));
  await setupMachine({ remove: true, env: homeEnv(empty), log: () => {} });

  // With the machine file gone, --endpoint finds the settings to remove.
  await set("secret-E", ["claude"]);
  await rm(configFile);
  await setupMachine({ remove: true, endpoint: urls.base, tools: ["claude"], env, log: () => {} });
  assert.deepEqual(await read(claudeFile), { model: "opus" });

  // The earlier header of another service is in no backup, and the file says so. Backups of
  // settings that name other addresses, or the same address with another scheme case, have no token.
  const base = (address, token, tools, extra = {}, log = () => {}) => setupMachine({ endpoint: address, token, match: "my-project", tools, env, fetchImpl, log, ...extra });
  await base(`${urls.base}/one`, "secret-F", ["claude"]);
  await base(`${urls.base}/two`, "secret-G", ["codex"]);
  const forced = [];
  await base(`${urls.base}/three`, "secret-H", ["claude"], { force: true }, (s) => forced.push(s));
  assert.match(forced.join("\n"), /earlier value of OTEL_EXPORTER_OTLP_HEADERS is not in the backup/);
  await base(urls.base.replace("https", "HTTPS"), "secret-I", ["claude"], { force: true });
  await setupMachine({ remove: true, env, log: () => {} });

  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(dir, e.name));
      else files.push(join(dir, e.name));
    }
  };
  await walk(home);
  assert.ok(files.filter((f) => f.includes(".bak-")).length >= 5, "the settings files were backed up");
  assert.ok(!files.some((f) => f.includes("config.json.bak-")), "the package's own settings file is not backed up");
  for (const f of files) assert.ok(!/secret-[A-I]|secret\\u002d/.test(await readFile(f, "utf8")), `${f} contains a token`);
});

test("setup with standard input closed fails with a message and does not exit 0", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-stdin-"));
  const child = spawn(process.execPath, [cli, "setup", "--endpoint", "http://127.0.0.1:9/x", "--match", "x"], { env: { PATH: process.env.PATH, ...homeEnv(home) }, stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const status = await new Promise((done) => child.once("close", done));
  assert.equal(status, 1);
  assert.match(err, /standard input is closed/);
});

test("setup reads both answers from piped input", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-pipe-"));
  const child = spawn(process.execPath, [cli, "setup", "--match", "x", "--no-check"], { env: { PATH: process.env.PATH, ...homeEnv(home) }, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end("http://127.0.0.1:9/x\nsecret-piped\n");
  const status = await new Promise((done) => child.once("close", done));
  assert.equal(status, 0);
  const config = JSON.parse(await readFile(join(home, ".emissions-tracker", "config.json"), "utf8"));
  assert.deepEqual(config, { endpoint: "http://127.0.0.1:9/x", token: "secret-piped", match: "x" });
});

/** Standard input and output as a terminal gives them to the command: the bytes typed, and raw mode that the reader turns on and off. */
function terminal(...lines) {
  const stdin = new PassThrough();
  const modes = [];
  Object.assign(stdin, { isTTY: true, setRawMode: (on) => (modes.push(on), stdin) });
  let shown = "";
  const out = Object.assign(new Writable({ write: (chunk, _encoding, done) => ((shown += chunk), done()) }), { isTTY: true, columns: 80 });
  // One answer at a time, after its question is shown, as a person types.
  lines.forEach((keys, i) => setTimeout(() => stdin.write(keys), 50 * (i + 1)));
  return { stdin, out, modes, shown: () => shown };
}

/** readline edits lines only when TERM is not "dumb", so the run sets TERM as a terminal emulator does. */
async function runInTerminal(home, t, argv = ["setup", "--match", "x", "--no-check", "--tools", "claude"]) {
  const term = process.env.TERM;
  process.env.TERM = "xterm-256color";
  try {
    return await withEnv(homeEnv(home), () => main(argv, { env: homeEnv(home), cwd: home, stdin: t.stdin, out: t.out, err: t.err ?? t.out }));
  } finally {
    if (term === undefined) delete process.env.TERM;
    else process.env.TERM = term;
  }
}

test("setup: in a terminal the token prompt shows no typed characters, and the terminal leaves raw mode", { timeout: 10000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-tty-"));
  const t = terminal("http://127.0.0.1:9/x\r", "SECRET-tok\x7fen\r");
  await runInTerminal(home, t);
  assert.match(t.shown(), /127\.0\.0\.1:9\/x/, "the address prompt still shows what is typed");
  assert.doesNotMatch(t.shown(), /SECRET/);
  assert.equal(t.modes.at(-1), false);
  const config = JSON.parse(await readFile(join(home, ".emissions-tracker", "config.json"), "utf8"));
  assert.equal(config.token, "SECRET-toen"); // backspace still edits the hidden line
});

test("setup: U+2028 at the hidden token prompt never shows the token; setup saves the text before it or refuses the token", { timeout: 10000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-tty-"));
  const t = terminal("http://127.0.0.1:9/x\r", "tok-SECRET\u2028rest-SECRET\r");
  // Some Node versions end the line at U+2028 (24 and 26 in our runs). Others keep it in the line (20 and 22), and setup then refuses the token.
  const error = await runInTerminal(home, t).then(() => null, (e) => e);
  assert.doesNotMatch(t.shown(), /SECRET/);
  assert.equal(t.modes.at(-1), false);
  const config = await readFile(join(home, ".emissions-tracker", "config.json"), "utf8").catch(() => null);
  if (error) {
    // U+2028 is white space too, so the white-space rule can speak first.
    assert.match(error.message, /^Give a token that has no (character above U\+00FF|spaces, line breaks or other control characters)/);
    assert.doesNotMatch(error.message, /SECRET/);
    assert.equal(config, null);
  } else {
    assert.equal(JSON.parse(config).token, "tok-SECRET");
  }
  const settings = await readFile(join(home, ".claude", "settings.json"), "utf8").catch(() => "");
  assert.ok(!`${config}${settings}`.includes("rest-SECRET"));
});

// Ctrl-D closes the reader only on an empty line, so the second case erases what it typed first (Ctrl-A, Ctrl-K).
for (const [name, key] of [["Ctrl-C", "SECRET-part\x03"], ["Ctrl-D", "SECRET-part\x01\x0b\x04"]]) {
  test(`setup: ${name} at the hidden token prompt stops setup, shows nothing typed, writes no token, and the terminal leaves raw mode`, { timeout: 10000 }, async () => {
    const home = await mkdtemp(join(tmpdir(), "el-tty-"));
    const t = terminal("http://127.0.0.1:9/x\r", key);
    await assert.rejects(runInTerminal(home, t), /standard input is closed/);
    assert.doesNotMatch(t.shown(), /SECRET/);
    assert.equal(t.modes.at(-1), false);
    await assert.rejects(readFile(join(home, ".emissions-tracker", "config.json"), "utf8"), { code: "ENOENT" });
  });
}

test("setup > file: with a terminal as input and standard output in a file, the prompts and the typed answers go to standard error, the token stays hidden, and the terminal leaves raw mode", { timeout: 10000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-tty-"));
  const t = terminal("http://127.0.0.1:9/x\r", "SECRET-redir\r");
  const written = [];
  const stdout = Object.assign(new Writable({ write: (chunk, _encoding, done) => (written.push(String(chunk)), done()) }), { isTTY: false });
  const stderr = t.out; // the stand-in terminal output is the screen
  await runInTerminal(home, { ...t, out: stdout, err: stderr });
  assert.doesNotMatch(t.shown(), /SECRET/);
  assert.doesNotMatch(written.join(""), /SECRET/);
  assert.match(t.shown(), /Collector base URL/);
  assert.match(t.shown(), /Collector token \(not shown\)/);
  assert.doesNotMatch(written.join(""), /Collector (base URL|token)/);
  assert.equal(t.modes.at(-1), false);
  const config = JSON.parse(await readFile(join(home, ".emissions-tracker", "config.json"), "utf8"));
  assert.equal(config.token, "SECRET-redir");
});

test("setup: keys typed while the collector check runs do not show the hidden token (Ctrl-Y gives back text that Ctrl-U removed)", { timeout: 10000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-tty-"));
  const server = createServer((req, res) => {
    req.resume();
    setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end('{"partialSuccess":{}}'), 500);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${server.address().port}/x`;
    const t = terminal(`${base}\r`, "SECRET-a\x15SECRET-b\r", "\x19");
    await runInTerminal(home, t, ["setup", "--match", "x", "--tools", "claude"]);
    assert.doesNotMatch(t.shown(), /SECRET/);
    assert.equal(t.modes.at(-1), false);
  } finally {
    server.close();
  }
});

test("hook: a closed output pipe does not make the hook fail", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-epipe-"));
  const dir = join(home, "project");
  await mkdir(dir);
  const env = { PATH: process.env.PATH, ...homeEnv(home), CLAUDE_PROJECT_DIR: dir };
  const child = spawn(process.execPath, [cli, "hook", "--always", "--match", "no-project-has-this-name"], { env, cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  const status = await new Promise((done) => child.once("close", done));
  assert.equal(status, 0);
});

test("setup: a settings file that is not a plain JSON object is left as it is, with a message that names the line", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-badjson-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
  // Setup skips an agent whose file it cannot change and says why in its log.
  const set = async () => {
    const logs = [];
    await setupMachine({ endpoint: urls.base, token: "tok", match: "x", tools: ["claude"], env, fetchImpl, log: (l) => logs.push(l) });
    return logs.find((l) => l.startsWith("claude: skipped: "))?.slice("claude: skipped: ".length);
  };
  const advice = "so setup did not change it. Make the change manually (docs/agents.md).";
  const unchanged = async (text) => {
    assert.equal(await readFile(claudeFile, "utf8"), text);
    assert.deepEqual(await readdir(env.CLAUDE_CONFIG_DIR), ["settings.json"], "no backup copy");
  };
  const comment = '{\n  // mine\n  "env": {}\n}';
  await writeFile(claudeFile, comment);
  assert.equal(await set(), `${claudeFile} is not valid JSON (line 2, column 3), ${advice}`);
  await unchanged(comment);
  await writeFile(claudeFile, "[]");
  assert.equal(await set(), `${claudeFile} does not hold a JSON object, ${advice}`);
  await unchanged("[]");
  await writeFile(claudeFile, "null");
  assert.equal(await set(), `${claudeFile} does not hold a JSON object, ${advice}`);
  await unchanged("null");
});

test("setup: a Claude settings file of only whitespace counts as empty, and a backup is made because the file exists", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-blankjson-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await writeFile(claudeFile, "\n");
  const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
  await setupMachine({ endpoint: urls.base, token: "tok", match: "x", tools: ["claude"], env, fetchImpl, log: () => {} });
  assert.equal(JSON.parse(await readFile(claudeFile, "utf8")).env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, urls.logs);
  assert.equal((await readdir(env.CLAUDE_CONFIG_DIR)).filter((n) => n.includes(".bak-")).length, 1);
});

test("setup: a folder in place of the settings file makes setup skip that agent with the system error, and nothing is overwritten", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-dirjson-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  await mkdir(claudeFile, { recursive: true }); // a folder where the file belongs
  const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
  const logs = [];
  await setupMachine({ endpoint: urls.base, token: "tok", match: "x", tools: ["claude"], env, fetchImpl, log: (l) => logs.push(l) });
  assert.match(logs.join("\n"), /claude: skipped: EISDIR/);
  assert.ok((await stat(claudeFile)).isDirectory(), "the folder is still there");
});

const fix = ". Correct the file, then run the command again.";
const comment = '{\n  // mine\n  "env": {}\n}';

test("tag: a repository settings file that is not valid JSON gives advice that fits tag, and nothing is written", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-tagadvice-"));
  const env = homeEnv(home);
  const repo = join(home, "repo");
  const repoFile = join(repo, ".claude", "settings.json");
  await mkdir(join(repo, ".claude"), { recursive: true });
  await writeFile(repoFile, comment);
  await assert.rejects(runCli(["tag", "--project", "lab"], { env, cwd: repo }), (err) => err.message === `${repoFile} is not valid JSON (line 2, column 3)${fix}`);
  assert.equal(await readFile(repoFile, "utf8"), comment);
  await assert.rejects(stat(join(repo, ".gemini", ".env")), { code: "ENOENT" });
});

test("setup --remove: a machine config.json that is not an object gives advice that fits that file", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-machadvice-"));
  const env = homeEnv(home);
  const machineFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  await mkdir(env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(machineFile, "[]");
  await assert.rejects(runCli(["setup", "--remove"], { env, cwd: home }), (err) => err.message === `${machineFile} does not hold a JSON object${fix}`);
});

test("setup: --force is advised after a conflict, and not after a file that cannot be read", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-forceadvice-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const set = ["setup", "--endpoint", urls.base, "--token", "tok", "--match", "x", "--no-check", "--tools", "claude"];
  await writeFile(claudeFile, comment);
  const unreadable = (await runCli(set, { env, cwd: home })).out.join("\n");
  assert.match(unreadable, /claude: skipped: .* is not valid JSON/);
  assert.doesNotMatch(unreadable, /--force/);
  await writeFile(claudeFile, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://other.example.org/v1/logs" } }));
  const conflict = (await runCli(set, { env, cwd: home })).out.join("\n");
  assert.match(conflict, /claude: skipped: .* already sets OTEL_EXPORTER_OTLP_LOGS_ENDPOINT/);
  assert.match(conflict, /Run again with --force/);
  // A Codex notify command that is not ours: skipped, and --force would not help.
  await rm(claudeFile);
  const codexFile = join(env.CODEX_HOME, "config.toml");
  await mkdir(env.CODEX_HOME, { recursive: true });
  await writeFile(codexFile, 'notify = ["other"]\n');
  const both2 = [...set.slice(0, -1), "claude,codex"];
  const codexOnly = (await runCli(both2, { env, cwd: home })).out.join("\n");
  assert.match(codexOnly, /codex: skipped: .* already has a notify command/);
  assert.doesNotMatch(codexOnly, /--force/);
  // The same run with a Claude conflict as well: the advice is shown, with the Codex clause.
  await writeFile(claudeFile, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: "https://other.example.org/v1/logs" } }));
  const both = (await runCli(both2, { env, cwd: home })).out.join("\n");
  assert.match(both, /Run again with --force.*does not change a Codex notify command/);
});

test("setup --remove: a settings file with comments does not stop the removal from the other agents", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-removecontinue-"));
  const env = homeEnv(home);
  for (const d of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, join(home, ".gemini")]) await mkdir(d, { recursive: true });
  await runCli(["setup", "--endpoint", urls.base, "--token", "tok", "--match", "x", "--no-check", "--tools", "claude,codex,gemini"], { env, cwd: home });
  const configFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  const before = JSON.parse(await readFile(configFile, "utf8"));
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  const plain = await readFile(claudeFile, "utf8");
  const withComment = `// a comment\n${plain}`;
  await writeFile(claudeFile, withComment);
  const remove = () => removeIn(env, home);
  const first = await remove();
  assert.equal(first.status, 1);
  assert.doesNotMatch(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), /notify/);
  assert.doesNotMatch(await readFile(join(home, ".gemini", "settings.json"), "utf8"), /otlpEndpoint/);
  assert.equal(await readFile(claudeFile, "utf8"), withComment);
  assert.deepEqual(JSON.parse(await readFile(configFile, "utf8")), before);
  assert.ok(first.err.includes(claudeFile) && /run the same command again/.test(first.err), first.err);
  assert.match(first.out, /claude: skipped: .* is not valid JSON \(line 1, column 1\)\. Correct the file, then run the same command again\.\n/);
  assert.doesNotMatch(first.out, /Make the change manually/);
  assert.match(first.out, /codex: removed notify/);
  assert.match(first.out, /gemini: removed telemetry/);
  assert.match(first.out, /config\.json was not changed, because removal failed for/);
  assert.doesNotMatch(first.out, /token removed/);
  await writeFile(claudeFile, plain);
  const second = await remove();
  assert.equal(second.status, 0, second.err);
  assert.doesNotMatch(await readFile(claudeFile, "utf8"), /OTEL_EXPORTER_OTLP_LOGS_ENDPOINT/);
  assert.deepEqual(JSON.parse(await readFile(configFile, "utf8")), { match: "x", removed_endpoint: urls.base });
});

const cannotChmod = process.platform === "win32" || process.getuid?.() === 0;

/** Run `setup --remove` in a child process, so the exit code is checked. */
const removeIn = async (env, home, ...args) => {
  const child = spawn(process.execPath, [cli, "setup", "--remove", ...args], { env: { PATH: process.env.PATH, ...env }, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const status = await new Promise((done) => child.once("close", done));
  return { status, out, err };
};

test("setup --remove: a Claude settings folder that cannot be searched keeps the token, and the other agents are removed", { skip: cannotChmod }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-removeeacces-"));
  const env = homeEnv(home);
  for (const d of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) await mkdir(d, { recursive: true });
  await runCli(["setup", "--endpoint", urls.base, "--token", "tok53", "--match", "x", "--no-check", "--tools", "claude,codex"], { env, cwd: home });
  const configFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  const before = await readFile(configFile, "utf8");
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  await chmod(env.CLAUDE_CONFIG_DIR, 0o000);
  try {
    const first = await removeIn(env, home);
    assert.equal(first.status, 1, first.out + first.err);
    assert.match(first.out, /claude: skipped: EACCES/);
    assert.match(first.out, /codex: removed notify/);
    assert.doesNotMatch(first.out, /claude: nothing to remove/);
    assert.doesNotMatch(first.out, /token removed/);
    assert.doesNotMatch(first.out + first.err, /tok53/);
    assert.ok(first.err.includes(claudeFile), first.err);
    assert.equal(await readFile(configFile, "utf8"), before);
  } finally {
    await chmod(env.CLAUDE_CONFIG_DIR, 0o700);
  }
  assert.match(await readFile(claudeFile, "utf8"), /OTEL_EXPORTER_OTLP_HEADERS/);
  const second = await removeIn(env, home);
  assert.equal(second.status, 0, second.out + second.err);
  assert.doesNotMatch(await readFile(claudeFile, "utf8"), /OTEL_EXPORTER_OTLP_HEADERS/);
  assert.doesNotMatch(await readFile(configFile, "utf8"), /tok53/);
});

test("setup and setup --remove: a .gemini folder that cannot be searched is reported for Gemini CLI and Antigravity, and the token is kept", { skip: cannotChmod }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-removegemini-"));
  const env = homeEnv(home);
  const gemini = join(home, ".gemini");
  for (const d of [env.CLAUDE_CONFIG_DIR, gemini]) await mkdir(d, { recursive: true });
  await runCli(["setup", "--endpoint", urls.base, "--token", "tok53", "--match", "x", "--no-check", "--tools", "claude,gemini"], { env, cwd: home });
  const configFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  await chmod(gemini, 0o000);
  let before;
  try {
    const set = await runCli(["setup", "--endpoint", urls.base, "--token", "tok53", "--match", "x", "--no-check"], { env, cwd: home });
    const setOut = set.out.join("\n");
    assert.match(setOut, /gemini: skipped: EACCES/);
    assert.match(setOut, /antigravity: skipped: EACCES/);
    assert.match(setOut, /claude: /);
    assert.doesNotMatch(setOut + set.err.join("\n"), /tok53/);
    before = await readFile(configFile, "utf8");
    const run = await removeIn(env, home);
    assert.equal(run.status, 1, run.out + run.err);
    assert.match(run.out, /gemini: skipped: EACCES/);
    assert.match(run.out, /antigravity: skipped: EACCES/);
    assert.match(run.out, /claude: removed/);
    assert.doesNotMatch(run.out, /token removed/);
    assert.doesNotMatch(run.out + run.err, /tok53/);
    assert.equal(await readFile(configFile, "utf8"), before);
  } finally {
    await chmod(gemini, 0o700);
  }
  assert.match(before, /tok53/);
  assert.match(await readFile(join(gemini, "settings.json"), "utf8"), /otlpEndpoint/);
});

test("setup and setup --remove: a Gemini folder with a tmp link that loops is skipped with ELOOP, and nothing is written or the token kept", { skip: process.platform === "win32" }, async () => {
  const home = await mkdtemp(join(tmpdir(), "el-geminiloop-"));
  const env = homeEnv(home);
  const gemini = join(home, ".gemini");
  await mkdir(gemini, { recursive: true });
  await symlink("tmp", join(gemini, "tmp"));
  const set = await runCli(["setup", "--endpoint", urls.base, "--token", "tok53", "--match", "x", "--no-check"], { env, cwd: home });
  assert.match(set.out.join("\n"), /gemini: skipped: ELOOP/);
  assert.doesNotMatch(set.out.join("\n") + set.err.join("\n"), /tok53/);
  await assert.rejects(stat(join(gemini, "settings.json")), { code: "ENOENT" });
  const configFile = join(env.EMISSIONS_TRACKER_HOME, "config.json");
  const before = await readFile(configFile, "utf8");
  const run = await removeIn(env, home);
  assert.equal(run.status, 1, run.out + run.err);
  assert.match(run.out, /gemini: skipped: ELOOP/);
  assert.doesNotMatch(run.out, /token removed/);
  assert.equal(await readFile(configFile, "utf8"), before);
});

test("setup --remove: a settings folder under a regular file is nothing to remove", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-removenotdir-"));
  const env = homeEnv(home);
  await writeFile(join(home, "plainfile"), "x");
  env.CLAUDE_CONFIG_DIR = join(home, "plainfile", "claude");
  await mkdir(env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(join(env.EMISSIONS_TRACKER_HOME, "config.json"), JSON.stringify({ endpoint: urls.base, token: "tok53", match: "x" }));
  const run = await removeIn(env, home, "--tools", "claude");
  assert.equal(run.status, 0, run.out + run.err);
  assert.match(run.out, /claude: nothing to remove/);
  assert.match(run.out, /token kept/);
});

test("setup: an address that differs only in scheme case, host case, a default port or a final slash is the same collector", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-sameaddr-"));
  const env = homeEnv(home);
  const claudeFile = join(env.CLAUDE_CONFIG_DIR, "settings.json");
  const geminiFile = join(home, ".gemini", "settings.json");
  for (const d of [env.CLAUDE_CONFIG_DIR, join(home, ".gemini")]) await mkdir(d, { recursive: true });
  const run = async (endpoint, token, ...more) =>
    (await runCli(["setup", "--endpoint", endpoint, "--token", token, "--match", "x", "--no-check", "--tools", "claude,gemini", ...more], { env, cwd: home })).out.join("\n");
  const removeAll = async () => (await runCli(["setup", "--remove"], { env, cwd: home })).out.join("\n");
  const both = async () => (await readFile(claudeFile, "utf8")) + (await readFile(geminiFile, "utf8"));

  // A second setup with the lower-case address updates both files, and --remove then takes out both tokens.
  await run("HTTPS://Collector.Example.org:443/ai-use/", "tok1");
  const second = await run("https://collector.example.org/ai-use", "tok2");
  assert.match(second, /claude: telemetry set/);
  assert.match(second, /gemini: telemetry set/);
  assert.doesNotMatch(second, /skipped|--force/);
  assert.ok((await both()).includes("tok2") && !(await both()).includes("tok1"));
  assert.equal(JSON.parse(await readFile(claudeFile, "utf8")).env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, "https://collector.example.org/ai-use/v1/logs");
  const removed = await removeAll();
  assert.match(removed, /claude: removed/);
  assert.match(removed, /gemini: removed/);
  assert.doesNotMatch(await both(), /tok1|tok2|OTEL_EXPORTER_OTLP_HEADERS|otlpHeaders/);

  // The case in the issue: files with another spelling, written by hand, and a saved lower-case address.
  const handWritten = async (logs, base) => {
    await writeFile(claudeFile, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: logs, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok3" } }));
    await writeFile(geminiFile, JSON.stringify({ telemetry: { otlpEndpoint: base, otlpHeaders: { Authorization: "Bearer tok3" } } }));
  };
  for (const [saved, logs, base] of [
    ["http://collector.example.org/ai-use", "HTTP://COLLECTOR.example.org/ai-use/v1/logs", "HTTP://COLLECTOR.example.org/ai-use"],
    ["https://collector.example.org/ai-use", "https://collector.example.org:443/ai-use/v1/logs", "https://collector.example.org:443/ai-use"],
    ["https://collector.example.org/ai-use", "https://collector.example.org/ai-use/v1/logs/", "https://collector.example.org/ai-use/"],
  ]) {
    await run(saved, "tok4", "--tools", "codex");
    await handWritten(logs, base);
    const out = await removeAll();
    assert.match(out, /claude: removed/, out);
    assert.match(out, /gemini: removed/, out);
    assert.doesNotMatch(await both(), /tok3|tok4|OTEL_EXPORTER_OTLP_HEADERS|otlpHeaders/);
  }

  // A different path case, scheme, host or non-default port is another collector: setup skips it and --remove leaves it.
  for (const other of ["https://collector.example.org/AI-use", "http://collector.example.org/ai-use", "https://other.example.org/ai-use", "https://collector.example.org:8443/ai-use"]) {
    await run("https://collector.example.org/ai-use", "tok5", "--tools", "codex");
    await handWritten(`${other}/v1/logs`, other);
    const skipped = await run("https://collector.example.org/ai-use", "tok6");
    assert.match(skipped, /claude: skipped: .* already sets OTEL_EXPORTER_OTLP_LOGS_ENDPOINT/, other);
    assert.match(skipped, /gemini: skipped/, other);
    const before = await both();
    const out = await removeAll();
    assert.doesNotMatch(out, /claude: removed|gemini: removed/, other);
    assert.equal(await both(), before, other);
    assert.ok(before.includes("tok3") && !before.includes("tok6"), other);
  }
});

/* ---------- Codex hook and the /v1/calls check (issue 42), against a local server ---------- */

const TOKEN = "tok-secret-42";

/** A server on 127.0.0.1 that records each request. `calls(req, res)` answers /v1/calls; /v1/logs answers 200 (or `logsStatus`). */
async function stand({ calls, logsStatus = 200 }) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, path: req.url, auth: req.headers.authorization, body });
      if (req.url.endsWith("/v1/logs")) {
        res.writeHead(logsStatus, { "content-type": "application/json" }).end('{"partialSuccess":{}}');
      } else if (req.url.endsWith("/v1/calls")) calls(req, res);
      else res.writeHead(500).end("followed a redirect");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

const collectorReply = (req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"received":0,"accepted":0,"stored":0,"refused":[]}');

/** A temporary home with Claude Code, Codex and Gemini CLI folders. */
async function homeWithAgents() {
  const home = await mkdtemp(join(tmpdir(), "el-calls-"));
  const env = homeEnv(home);
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await mkdir(env.CODEX_HOME, { recursive: true });
  await mkdir(join(home, ".gemini", "tmp"), { recursive: true });
  return { home, env, toml: join(env.CODEX_HOME, "config.toml"), claude: join(env.CLAUDE_CONFIG_DIR, "settings.json") };
}

const runSetup = (args, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "setup", "--token", TOKEN, "--match", "x", ...args], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });

const gone = (f) => stat(f).then(() => false, () => true);
const names = async (dir) => (await readdir(dir)).sort();

test("setup: Codex is skipped when /v1/calls does not take an empty batch, and nothing else changes", async () => {
  const answers = {
    "404": [(req, res) => res.writeHead(404).end("no such route"), /codex: skipped: POST \/v1\/calls returned 404\. Run `emissions-tracker collect --tools codex` in the repository and commit the AI use file\./],
    "405": [(req, res) => res.writeHead(405).end(), /codex: skipped: POST \/v1\/calls returned 405\./],
    "401": [(req, res) => res.writeHead(401).end(), /codex: skipped: POST \/v1\/calls returned 401\. Check access/],
    "403": [(req, res) => res.writeHead(403).end(), /codex: skipped: POST \/v1\/calls returned 403\. Check access/],
    "503": [(req, res) => res.writeHead(503).end(), /codex: skipped: POST \/v1\/calls returned 503\. Run setup again later/],
    redirect: [(req, res) => res.writeHead(302, { location: "/elsewhere/v1/calls" }).end(), /codex: skipped: POST \/v1\/calls returned 302\. Give the final address/],
    login: [(req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<html>login</html>"), /codex: skipped: The reply from \/v1\/calls does not show/],
    wrongCount: [(req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"accepted":2}'), /codex: skipped: The reply from \/v1\/calls does not show/],
    closed: [(req, res) => req.socket.destroy(), /codex: skipped: No response from \/v1\/calls\./],
  };
  for (const [name, [calls, expected]] of Object.entries(answers)) {
    const h = await homeWithAgents();
    const server = await stand({ calls });
    try {
      for (const tools of [["--tools", "codex"], []]) {
        const { code, out } = await runSetup(["--endpoint", server.base, ...tools], h.env);
        assert.equal(code, 0, `${name}: ${out}`);
        assert.match(out, expected, name);
        assert.match(out, /The collector accepted the token\./, name);
        assert.doesNotMatch(out, /--force|elsewhere|no such route|login/, name);
        assert.ok(!out.includes(TOKEN), `${name}: the token is in the output`);
        assert.ok(await gone(h.toml), `${name}: config.toml was written`);
        assert.deepEqual(await names(h.env.CODEX_HOME), [], name);
        const config = JSON.parse(await readFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8"));
        assert.equal(config.endpoint, server.base, name);
      }
      assert.deepEqual(server.seen.map((r) => r.path), ["/v1/logs", "/v1/calls", "/v1/logs", "/v1/calls"], `${name}: no redirect was followed`);
      // With no --tools, Claude Code and Gemini CLI are set up in the same run.
      assert.ok(JSON.parse(await readFile(h.claude, "utf8")).env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, name);
      assert.ok(JSON.parse(await readFile(join(h.home, ".gemini", "settings.json"), "utf8")).telemetry.otlpEndpoint, name);
    } finally {
      await server.close();
    }
  }
});

test("setup: Codex is set up when /v1/calls takes an empty batch, and the probe stores nothing", async () => {
  const h = await homeWithAgents();
  const server = await stand({ calls: collectorReply });
  try {
    const { code, out } = await runSetup(["--endpoint", `${server.base}/ai-use`, "--tools", "codex"], h.env);
    assert.equal(code, 0, out);
    assert.match(out, /codex: notify hook set in /);
    assert.deepEqual(server.seen.map((r) => [r.method, r.path, r.auth, r.body]), [
      ["POST", "/ai-use/v1/logs", `Bearer ${TOKEN}`, '{"resourceLogs":[]}'],
      ["POST", "/ai-use/v1/calls", `Bearer ${TOKEN}`, '{"calls":[]}'],
    ]);
    assert.match(await readFile(h.toml, "utf8"), /notify = \[.*"push"/);
    assert.deepEqual(await names(h.env.EMISSIONS_TRACKER_HOME), ["config.json"], "no pushed.json or other state");
    assert.ok(!out.includes(TOKEN));
  } finally {
    await server.close();
  }
});

test("setup: an earlier Codex hook stays as it is, with advice to remove it; another notify command is left alone", async () => {
  const h = await homeWithAgents();
  const good = await stand({ calls: collectorReply });
  const bad = await stand({ calls: (req, res) => res.writeHead(404).end() });
  const down = await stand({ calls: (req, res) => res.writeHead(503).end() });
  try {
    assert.equal((await runSetup(["--endpoint", good.base, "--tools", "codex"], h.env)).code, 0);
    const before = await readFile(h.toml, "utf8");
    const files = await names(h.env.CODEX_HOME);
    const { code, out } = await runSetup(["--endpoint", bad.base, "--tools", "codex", "--force"], h.env);
    assert.equal(code, 0, out);
    assert.match(out, /codex: skipped: POST \/v1\/calls returned 404\..* The existing emissions-tracker hook was left unchanged\. To remove it, run `emissions-tracker setup --remove --tools codex`\./);
    assert.equal(await readFile(h.toml, "utf8"), before);
    assert.deepEqual(await names(h.env.CODEX_HOME), files, "no backup was made");
    assert.ok(!out.includes(TOKEN));

    // When the answer does not show that push is impossible (503), the earlier hook may still work: no removal command.
    const busy = await runSetup(["--endpoint", down.base, "--tools", "codex"], h.env);
    assert.match(busy.out, /codex: skipped: POST \/v1\/calls returned 503\..* The existing emissions-tracker hook was left unchanged\./);
    assert.doesNotMatch(busy.out, /--remove|To remove it/);
    assert.equal(await readFile(h.toml, "utf8"), before);

    const own = 'notify = ["my-script"]\n';
    await writeFile(h.toml, own);
    const other = await runSetup(["--endpoint", bad.base, "--tools", "codex"], h.env);
    assert.equal(other.code, 0, other.out);
    assert.match(other.out, /codex: skipped: POST \/v1\/calls returned 404\./);
    assert.doesNotMatch(other.out, /remove it|add `emissions-tracker push|manually/);
    assert.equal(await readFile(h.toml, "utf8"), own);

    // A comment that names this package does not make the command ours: no advice, and setup and --remove leave it.
    const commented = 'notify = ["my-script"] # replaces emissions-tracker\n';
    await writeFile(h.toml, commented);
    const named = await runSetup(["--endpoint", bad.base, "--tools", "codex"], h.env);
    assert.match(named.out, /codex: skipped: POST \/v1\/calls returned 404\./);
    assert.doesNotMatch(named.out, /remove it|--remove/);
  } finally {
    await good.close();
    await bad.close();
    await down.close();
  }
});

test("setup: --no-check sends no request, Claude Code alone sends one, a refused token stops before the calls check, --remove stays offline", async () => {
  const refuse = (req, res) => res.writeHead(404).end();
  let h = await homeWithAgents();
  let server = await stand({ calls: refuse });
  try {
    const skipped = await runSetup(["--endpoint", server.base, "--tools", "codex", "--no-check"], h.env);
    assert.equal(skipped.code, 0, skipped.out);
    assert.match(skipped.out, /codex: notify hook set in /);
    assert.deepEqual(server.seen, []);

    const claudeOnly = await runSetup(["--endpoint", server.base, "--tools", "claude"], h.env);
    assert.equal(claudeOnly.code, 0, claudeOnly.out);
    assert.deepEqual(server.seen.map((r) => r.path), ["/v1/logs"]);

    server.seen.length = 0;
    const removed = await runSetup(["--endpoint", server.base, "--remove"], h.env);
    assert.equal(removed.code, 0, removed.out);
    assert.deepEqual(server.seen, []);
  } finally {
    await server.close();
  }

  h = await homeWithAgents();
  server = await stand({ calls: collectorReply, logsStatus: 401 });
  try {
    const { code, out } = await runSetup(["--endpoint", server.base, "--tools", "codex"], h.env);
    assert.equal(code, 1, out);
    assert.match(out, /answered 401\. The collector rejected the token\. Nothing was changed\./);
    assert.deepEqual(server.seen.map((r) => r.path), ["/v1/logs"]);
    assert.deepEqual(await names(h.env.CODEX_HOME), []);
    assert.ok(await gone(join(h.env.EMISSIONS_TRACKER_HOME, "config.json")));
  } finally {
    await server.close();
  }
});

test("setup: a notify command is ours only when its array names emissions-tracker, whatever a comment says", async () => {
  const h = await homeWithAgents();
  const set = () => runSetup(["--endpoint", "http://127.0.0.1:9", "--tools", "codex", "--no-check"], h.env);
  const remove = () => runSetup(["--remove", "--tools", "codex"], h.env);
  for (const line of ['notify = ["my-script"] # replaces emissions-tracker', 'notify = ["my-script"] # see [emissions-tracker]', 'notify = ["/home/me/emissions-tracker-wrapper.sh"]', 'notify = ["/home/u/bin/emissions-tracker-wrapper.sh", "push"]', 'notify = ["my-notify", "--tag", "emissions-tracker", "push"] # mine']) {
    const text = `${line}\n`;
    await writeFile(h.toml, text);
    const kept = await set();
    assert.equal(kept.code, 0, kept.out);
    assert.match(kept.out, /codex: skipped: .* already has a notify command/, line);
    assert.equal(await readFile(h.toml, "utf8"), text, line);
    assert.deepEqual(await names(h.env.CODEX_HOME), ["config.toml"], `${line}: no backup was made`);
    const removed = await remove();
    assert.equal(removed.code, 0, removed.out);
    assert.match(removed.out, /codex: nothing to remove/, line);
    assert.equal(await readFile(h.toml, "utf8"), text, line);
  }

  // A hook of this package with a `]` inside a quoted value is still ours: setup rewrites it and --remove takes it out.
  await writeFile(h.toml, 'notify = ["emissions-tracker", "push", "--x=]"]\n');
  const rewritten = await set();
  assert.match(rewritten.out, /codex: notify hook set in /, rewritten.out);
  const now = await readFile(h.toml, "utf8");
  assert.match(now, /notify = \[.*"push", "--quiet"/);
  assert.doesNotMatch(now, /--x=/);
  const gone2 = await remove();
  assert.match(gone2.out, /codex: removed notify from /, gone2.out);
  assert.doesNotMatch(await readFile(h.toml, "utf8"), /notify/);
});

/* ---------- Stable collector addresses (issue 55) ---------- */

const runSetupWith = (token, args, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, "setup", "--token", token, "--match", "x", ...args], { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });

/** The saved base, the Claude Code logs address and the Gemini CLI address in a home made by homeWithAgents. */
async function savedAddresses(h) {
  const read = (f) => readFile(f, "utf8").then(JSON.parse, () => null);
  const config = await read(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"));
  const claude = await read(h.claude);
  const gemini = await read(join(h.home, ".gemini", "settings.json"));
  return { saved: config?.endpoint, claude: claude?.env?.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, gemini: gemini?.telemetry?.otlpEndpoint };
}

/** All text the setup can write for a home, to look for a token. */
async function allText(h) {
  const files = [join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), h.claude, join(h.home, ".gemini", "settings.json")];
  return (await Promise.all(files.map((f) => readFile(f, "utf8").catch(() => "")))).join("\n");
}

test("setup: a base with final slashes or a single suffix gives one saved base, and a repeat or a removal finds every value", async () => {
  // A slash before a suffix is refused (see the refusal test), so these inputs have none.
  const cases = [
    ["/ai///", "/ai"],
    ["/ai/v1/logs/", "/ai"],
    ["/ai//", "/ai"],
    ["/ai/", "/ai"],
    ["/ai/v1/logs", "/ai"],
    ["", ""],
  ];
  for (const [input, base] of cases) {
    const h = await homeWithAgents();
    const server = await stand({ calls: collectorReply });
    try {
      const address = server.base + input;
      const want = server.base + base;
      const first = await runSetupWith("tok-one", ["--endpoint", address, "--tools", "claude,gemini"], h.env);
      assert.equal(first.code, 0, `${input}: ${first.out}`);
      assert.deepEqual(await savedAddresses(h), { saved: want, claude: `${want}/v1/logs`, gemini: want }, input);
      // Setup again with each of the three saved addresses and a new token: the same settings, the old token gone.
      for (const [n, again] of [`${want}`, `${want}/v1/logs`, `${want}`].entries()) {
        const r = await runSetupWith(`tok-${n + 2}`, ["--endpoint", again, "--tools", "claude,gemini"], h.env);
        assert.equal(r.code, 0, `${input}: ${r.out}`);
        assert.doesNotMatch(r.out, /another collector|--force/, input);
      }
      assert.deepEqual(await savedAddresses(h), { saved: want, claude: `${want}/v1/logs`, gemini: want }, input);
      const text = await allText(h);
      assert.ok(text.includes("tok-4") && !/tok-one|tok-2|tok-3/.test(text), input);
      for (const round of [1, 2]) {
        const r = await runSetupWith("unused", ["--remove"], h.env);
        assert.equal(r.code, 0, `${input} removal ${round}: ${r.out}`);
        assert.ok(!(await allText(h)).includes("tok-"), `${input} removal ${round}: a token is left`);
      }
      const addresses = await savedAddresses(h);
      assert.equal(addresses.saved, undefined, input);
      assert.equal(addresses.claude, undefined, input);
      assert.equal(addresses.gemini, undefined, input);
      assert.equal(JSON.parse(await readFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8")).removed_endpoint, want, input);
    } finally {
      await server.close();
    }
  }
});

test("setup: a spelling kept as it is: host case, port, path case, a double slash inside the path", async () => {
  const h = await homeWithAgents();
  const server = await stand({ calls: collectorReply });
  try {
    const port = server.base.split(":")[2];
    const input = ` HTTP://127.0.0.1:${port}/Ai//x/V1/LOGS `;
    const r = await runSetupWith("tok-a", ["--endpoint", input, "--tools", "claude,gemini", "--no-check"], h.env);
    assert.equal(r.code, 0, r.out);
    const want = `HTTP://127.0.0.1:${port}/Ai//x/V1/LOGS`;
    assert.deepEqual(await savedAddresses(h), { saved: want, claude: `${want}/v1/logs`, gemini: want });
  } finally {
    await server.close();
  }
});

test("setup: an address that is not a collector address stops with exit 1 and the exact message, before any request or file change", async () => {
  const suffix = "Not a collector URL. Give the base URL with at most one /v1/logs or /v1/calls suffix.";
  const valid = "Not a collector URL. Give a valid HTTP or HTTPS base URL, for example https://example.org/ai-use.";
  const query = "Not a collector URL. A collector URL has no query and no fragment.";
  const slash = "Not a collector URL. Remove the slash before /v1/logs or /v1/calls, or give the base URL, for example https://example.org/ai-use.";
  const h = await homeWithAgents();
  const server = await stand({ calls: collectorReply });
  const settings = await runSetupWith("tok-start", ["--endpoint", `${server.base}/ok`, "--tools", "claude,gemini", "--no-check"], h.env);
  assert.equal(settings.code, 0, settings.out);
  const before = await allText(h);
  const dirs = [h.env.EMISSIONS_TRACKER_HOME, h.env.CLAUDE_CONFIG_DIR, join(h.home, ".gemini")];
  const listing = async () => Promise.all(dirs.map(names));
  const filesBefore = await listing();
  try {
    // The fourth value is true when `--remove --endpoint` refuses the address too: an earlier version refused it, so no setting of it can exist.
    const table = [
      [`${server.base}/ai//v1/logs`, slash],
      [`${server.base}/ai///v1/calls/`, slash],
      [`${server.base}/ai//v1/logs///`, slash],
      [`${server.base}/ai/v1/logs/v1/logs`, suffix],
      [`${server.base}/ai/v1/calls/v1/calls`, suffix],
      [`${server.base}/ai/v1/logs/v1/calls`, suffix],
      [`${server.base}/ai/v1/calls//v1/logs`, suffix],
      [`${server.base}/ai/v1/logs///v1/logs//`, suffix],
      ["http://[bad", valid],
      ["http://127.0.0.1:99999/x", valid],
      ["http://127.0.0.1:80x/x", valid],
      [`${server.base}/a /v1/logs`, valid],
      ["ftp://host/x", valid, true],
      ["not a url", valid, true],
      [`${server.base}/ai?x=1`, query, true],
      [`${server.base}/ai#top`, query, true],
      [`${server.base}/ai?`, query, true],
    ];
    for (const [address, message, alsoOnRemove] of table) {
      for (const extra of [[], ["--no-check"], ["--no-check", "--force"], ...(alsoOnRemove ? [["--remove"]] : [])]) {
        const r = await runSetupWith("tok-new", ["--endpoint", address, "--tools", "claude,gemini", ...extra], h.env);
        const label = `${address} ${extra.join(" ")}`;
        assert.equal(r.code, 1, `${label}: ${r.out}`);
        assert.ok(r.out.includes(message), `${label}: ${r.out}`);
        assert.ok(!r.out.includes("tok-"), label);
        assert.equal(await allText(h), before, `${label}: a file changed`);
        assert.deepEqual(await listing(), filesBefore, `${label}: a file was added`);
      }
    }
    assert.deepEqual(server.seen, [], "no request was sent");
  } finally {
    await server.close();
  }
});

test("setup --remove: an install made by the earlier version is removed from the saved text as it is", async () => {
  // The earlier version saved the base with a slash left before the suffix, and wrote Claude Code the address plus /v1/logs.
  for (const [base, claude] of [["http://127.0.0.1:9/ai/", "http://127.0.0.1:9/ai//v1/logs"], ["http://[bad", "http://[bad/v1/logs"], ["http://127.0.0.1:9/ai/v1/logs", "http://127.0.0.1:9/ai/v1/logs/v1/logs"]]) {
    const h = await homeWithAgents();
    await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
    await writeFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), JSON.stringify({ endpoint: base, token: "tok-old", match: "x" }));
    await writeFile(h.claude, JSON.stringify({ env: { OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: claude, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old", KEEP: "1" } }));
    await writeFile(join(h.home, ".gemini", "settings.json"), JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: base, otlpHeaders: { Authorization: "Bearer tok-old" } } }));
    const r = await runSetupWith("unused", ["--remove"], h.env);
    assert.equal(r.code, 0, `${base}: ${r.out}`);
    assert.match(r.out, /claude: removed/, base);
    assert.match(r.out, /gemini: removed/, base);
    const text = await allText(h);
    assert.ok(!text.includes("tok-old"), `${base}: a token is left`);
    assert.equal(JSON.parse(await readFile(h.claude, "utf8")).env.KEEP, "1", base);
    // A second removal finds the same settings from removed_endpoint and has nothing left to remove.
    assert.equal(JSON.parse(await readFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8")).removed_endpoint, base);
    const again = await runSetupWith("unused", ["--remove"], h.env);
    assert.equal(again.code, 0, `${base}: ${again.out}`);
    assert.match(again.out, /claude: nothing to remove/, base);
    assert.ok(!(await allText(h)).includes("tok-old"), `${base}: a token is left after the second removal`);
  }
});

test("setup: Codex is checked at the same /v1/calls path that push sends to with the saved address", async () => {
  const h = await homeWithAgents();
  const server = await stand({
    calls: (req, res) => {
      const n = JSON.parse(server.seen.at(-1).body).calls.length;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ received: n, accepted: n, stored: n, refused: [] }));
    },
  });
  try {
    const r = await runSetupWith("tok-c", ["--endpoint", `${server.base}/p//`, "--tools", "codex"], h.env);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(server.seen.map((q) => q.path), ["/p/v1/logs", "/p/v1/calls"]);
    assert.equal(JSON.parse(await readFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8")).endpoint, `${server.base}/p`);
    assert.match(await readFile(h.toml, "utf8"), /notify = \[.*"push"/);
    // push with the saved address and the saved token
    const proj = await mkdtemp(join(tmpdir(), "el-proj-"));
    await writeFile(join(proj, "emissions-tracker.json"), "{}");
    server.seen.length = 0;
    const fixtures = fileURLToPath(new URL("fixtures/ai/", import.meta.url));
    const p = await runIn(proj, ["push", "--match", "my-project", "--tools", "claude"], { ...h.env, CLAUDE_CONFIG_DIR: fixtures });
    assert.equal(p.code, 0, p.out);
    assert.ok(server.seen.length > 0);
    assert.ok(server.seen.every((q) => q.path === "/p/v1/calls" && q.auth === "Bearer tok-c"), JSON.stringify(server.seen.map((q) => [q.path, q.auth])));
  } finally {
    await server.close();
  }
});

const runIn = (cwd, args, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });

/** Write the files that the earlier version made for a saved address `saved`, Claude Code value `claude` and Gemini CLI value `gemini`. */
async function earlierInstall(h, { saved, claude, gemini, token = "tok-old" }) {
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  if (saved !== null) await writeFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), JSON.stringify({ endpoint: saved, token, match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: claude, OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer ${token}`, KEEP: "1" } }));
  await writeFile(join(h.home, ".gemini", "settings.json"), JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: gemini, otlpHeaders: { Authorization: `Bearer ${token}` } } }));
}

test("setup --remove --endpoint: an address that an earlier version wrote is removed, with and without saved settings, and another service stays", async () => {
  for (const [given, claude, gemini] of [
    ["/p//v1/logs", "/p//v1/logs", "/p/"],
    ["/ai/v1/logs/v1/logs", "/ai/v1/logs/v1/logs", "/ai/v1/logs"],
  ]) {
    for (const withConfig of [true, false]) {
      const h = await homeWithAgents();
      const label = `${given} ${withConfig}`;
      const base = "http://127.0.0.1:9";
      await earlierInstall(h, { saved: withConfig ? base + gemini : null, claude: base + claude, gemini: base + gemini });
      const r = await runSetupWith("unused", ["--remove", "--endpoint", base + given], h.env);
      assert.equal(r.code, 0, `${label}: ${r.out}`);
      assert.match(r.out, /claude: removed/, label);
      assert.ok(!(await allText(h)).includes("tok-old"), `${label}: a token is left`);
      if (!withConfig) assert.ok(await gone(join(h.env.EMISSIONS_TRACKER_HOME, "config.json")));
    }
  }
  // A Claude setting for another service at the single-slash path is not ours when the address has the double slash.
  const h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: "http://127.0.0.1:9/p/v1/logs", gemini: "http://127.0.0.1:9/other" });
  const before = await readFile(h.claude, "utf8");
  const r = await runSetupWith("unused", ["--remove", "--endpoint", "http://127.0.0.1:9/p//v1/logs"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.equal(await readFile(h.claude, "utf8"), before);
  assert.deepEqual(await names(h.env.CLAUDE_CONFIG_DIR), ["settings.json"], "no backup");
});

const STOP = "An earlier version saved the collector address in a form that setup no longer writes. Run `emissions-tracker setup --remove` first, then run setup again. Nothing was changed.";
const BASE = "http://127.0.0.1:9";

/** The text of every agent file and its folder listing, to show that a run changed nothing. */
async function snapshot(h) {
  return JSON.stringify([await allText(h), await names(h.env.CLAUDE_CONFIG_DIR), await names(join(h.home, ".gemini")), await names(h.env.EMISSIONS_TRACKER_HOME)]);
}

test("setup: an address saved by an earlier version stops setup, and a removal then lets the new setup write it", async () => {
  const h = await homeWithAgents();
  await earlierInstall(h, { saved: `${BASE}/p/`, claude: `${BASE}/p//v1/logs`, gemini: `${BASE}/p/` });
  const before = await snapshot(h);
  // Whatever --endpoint and --tools say, setup stops and changes nothing.
  for (const args of [["--endpoint", `${BASE}/p`, "--tools", "claude,gemini"], ["--endpoint", `${BASE}/p`, "--tools", "gemini"], ["--endpoint", `${BASE}/other`, "--tools", "claude"], ["--tools", "gemini"]]) {
    const r = await runSetupWith("tok-new", [...args, "--no-check"], h.env);
    assert.equal(r.code, 1, `${args}: ${r.out}`);
    assert.ok(r.out.includes(STOP), `${args}: ${r.out}`);
    assert.ok(!r.out.includes(BASE), "the message names an address");
    assert.equal(await snapshot(h), before, `${args}: a file changed`);
  }
  // A saved address that cannot be parsed gives the same instruction, not the URL error.
  const bad = await homeWithAgents();
  await earlierInstall(bad, { saved: "http://[bad", claude: "http://[bad/v1/logs", gemini: "http://[bad" });
  const badBefore = await snapshot(bad);
  const stopped = await runSetupWith("tok-new", ["--no-check"], bad.env);
  assert.equal(stopped.code, 1, stopped.out);
  assert.ok(stopped.out.includes(STOP), stopped.out);
  assert.equal(await snapshot(bad), badBefore);
  const removed = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(removed.code, 0, removed.out);
  assert.ok(!(await allText(h)).includes("tok-old"));
  const again = await runSetupWith("tok-new", ["--endpoint", `${BASE}/p`, "--tools", "claude,gemini", "--no-check"], h.env);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(await savedAddresses(h), { saved: `${BASE}/p`, claude: `${BASE}/p/v1/logs`, gemini: `${BASE}/p` });
  assert.ok((await allText(h)).includes("tok-new"));
});

test("setup: a saved address that ends in /v1/logs stops a setup with no --endpoint, and a removal takes both tokens", async () => {
  const h = await homeWithAgents();
  await earlierInstall(h, { saved: `${BASE}/p/v1/logs`, claude: `${BASE}/p/v1/logs/v1/logs`, gemini: `${BASE}/p/v1/logs` });
  const before = await snapshot(h);
  const r = await runSetupWith("tok-new", ["--no-check"], h.env);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(STOP), r.out);
  assert.equal(await snapshot(h), before);
  const removed = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(removed.code, 0, removed.out);
  assert.match(removed.out, /claude: removed/);
  assert.match(removed.out, /gemini: removed/);
  assert.ok(!(await allText(h)).includes("tok-old"));
});

test("setup: an address that a removal kept is not read as ours, so a value of another service is a conflict", async () => {
  const h = await homeWithAgents();
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(join(h.env.EMISSIONS_TRACKER_HOME, "config.json"), JSON.stringify({ removed_endpoint: `${BASE}/p/`, match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${BASE}/p//v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-other" } }));
  const before = await readFile(h.claude, "utf8");
  const r = await runSetupWith("tok-new", ["--endpoint", `${BASE}/p`, "--no-check", "--tools", "claude"], h.env);
  assert.match(r.out, /claude: skipped: .*already sets OTEL_EXPORTER_OTLP_LOGS_ENDPOINT/);
  assert.equal(await readFile(h.claude, "utf8"), before);
  assert.deepEqual(await names(h.env.CLAUDE_CONFIG_DIR), ["settings.json"], "no backup");
});

test("setup --remove with no saved address: the printed command takes out exactly the value that it names", async () => {
  const printed = (out, agent) => out.match(new RegExp(`${agent}: left alone: .* Run setup --remove --endpoint (.+) to remove it`))?.[1];
  // Gemini CLI has an address from a doubled suffix, and Claude Code has another service at the same text.
  let h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: `${BASE}/p/v1/logs`, gemini: `${BASE}/p/v1/logs`, token: "tok-g" });
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${BASE}/p/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-c" } }));
  const claudeBefore = await readFile(h.claude, "utf8");
  let r = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(r.code, 0, r.out);
  const command = printed(r.out, "gemini");
  assert.ok(command, r.out);
  r = await runPrinted(command, h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /gemini: removed/);
  assert.ok(!(await allText(h)).includes("tok-g"));
  assert.equal(await readFile(h.claude, "utf8"), claudeBefore, "the other service changed");
  // Gemini CLI at /p and another service in Claude Code at /p/v1/logs: the printed Gemini command names its tool, so Claude Code is not touched.
  h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: `${BASE}/p/v1/logs`, gemini: `${BASE}/p`, token: "tok-g" });
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${BASE}/p/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-c" } }));
  const claudeSame = await readFile(h.claude, "utf8");
  r = await runSetupWith("unused", ["--remove"], h.env);
  const named = printed(r.out, "gemini");
  assert.match(named, /--tools gemini$/);
  r = await runPrinted(named, h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /gemini: removed/);
  assert.ok(!(await allText(h)).includes("tok-g"));
  assert.equal(await readFile(h.claude, "utf8"), claudeSame, "Claude Code changed");
  // Both settings are ours, written for a saved address with a final slash.
  h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: `${BASE}/p//v1/logs`, gemini: `${BASE}/p/` });
  r = await runSetupWith("unused", ["--remove"], h.env);
  for (const agent of ["claude", "gemini"]) {
    const cmd = printed(r.out, agent);
    assert.ok(cmd, `${agent}: ${r.out}`);
    const run = await runPrinted(cmd, h.env);
    assert.equal(run.code, 0, run.out);
  }
  assert.ok(!(await allText(h)).includes("tok-old"));
  // An address with a space: the printed command goes through a shell as one word.
  h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: `${BASE}/p/v1/logs`, gemini: `${BASE}/p extra`, token: "tok-g" });
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${BASE}/p/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-c" } }));
  const claudeBefore2 = await readFile(h.claude, "utf8");
  r = await runSetupWith("unused", ["--remove"], h.env);
  const spaced = printed(r.out, "gemini");
  assert.ok(spaced, r.out);
  const run = await runPrinted(spaced, h.env);
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /gemini: removed/);
  assert.ok(!(await allText(h)).includes("tok-g"), "the Gemini token is left");
  assert.equal(await readFile(h.claude, "utf8"), claudeBefore2, "the other service changed");
});

test("setup --remove with no saved address: a settings value that is not text is named without a failure", async () => {
  // A value that is not text (a JSON object) is named without a failure, and no file changes.
  const h = await homeWithAgents();
  await earlierInstall(h, { saved: null, claude: `${BASE}/x`, gemini: `${BASE}/x` });
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: { a: 1 }, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-c" } }));
  const objectBefore = await snapshot(h);
  const r = await runSetupWith("unused", ["--remove", "--tools", "claude"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: left alone: .* has a telemetry address that is not text, and no collector address is saved\. To remove it, edit the telemetry settings in that file \(docs\/agents\.md\)\./);
  assert.ok(!r.out.includes("--endpoint"), r.out);
  assert.equal(await snapshot(h), objectBefore);
});

/** Run the text after `setup --remove --endpoint` as a POSIX shell does, with the CLI in front. */
const runPrinted = (argText, env) =>
  new Promise((resolve) => {
    const line = `"$NODE" "$CLI" setup --remove --endpoint ${argText}`;
    const child = spawn("sh", ["-c", line], { env: { PATH: process.env.PATH, NODE: process.execPath, CLI: cli, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });

test("setup --remove: a saved address with a query is refused as before, and no agent file changes", async () => {
  const h = await homeWithAgents();
  const base = "http://127.0.0.1:9";
  await earlierInstall(h, { saved: `${base}/p?key=sample`, claude: `${base}/p?key=sample/v1/logs`, gemini: `${base}/p?key=sample` });
  const before = await allText(h);
  const claudeDir = await names(h.env.CLAUDE_CONFIG_DIR);
  const r = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Not a collector URL\. A collector URL has no query and no fragment\./);
  assert.equal(await allText(h), before);
  assert.deepEqual(await names(h.env.CLAUDE_CONFIG_DIR), claudeDir, "no backup");
  assert.ok(!r.out.includes("sample"), "the message repeats the address");
});

test("setup: a value of the user's own in the Claude Code telemetry settings still stops a repeated setup", async () => {
  const h = await homeWithAgents();
  const base = "http://127.0.0.1:9/ai";
  const first = await runSetupWith("t1", ["--endpoint", base, "--tools", "claude", "--no-check"], h.env);
  assert.equal(first.code, 0, first.out);
  const edited = JSON.parse(await readFile(h.claude, "utf8"));
  edited.env.OTEL_LOGS_EXPORTER = "otlp,console";
  await writeFile(h.claude, JSON.stringify(edited));
  const before = await readFile(h.claude, "utf8");
  const second = await runSetupWith("t2", ["--endpoint", base, "--tools", "claude", "--no-check"], h.env);
  assert.match(second.out, /skipped: .*already sets OTEL_LOGS_EXPORTER/);
  const after = await readFile(h.claude, "utf8");
  assert.equal(after, before);
  assert.ok(after.includes("t1") && after.includes("otlp,console") && !after.includes("t2"));
});

/* ---------- Records stay while an agent file still sends (issue 64) ---------- */

const configOf = (h) => join(h.env.EMISSIONS_TRACKER_HOME, "config.json");
const geminiOf = (h) => join(h.home, ".gemini", "settings.json");
const readConfig = async (h) => JSON.parse(await readFile(configOf(h), "utf8"));

test("setup --remove --endpoint with another address keeps the token while agent files still send to the saved address", async () => {
  const h = await homeWithAgents();
  const E = `${BASE}/ai`;
  const set = await runSetupWith("tokA", ["--endpoint", E, "--tools", "claude,gemini", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  const before = await readFile(configOf(h), "utf8");
  const r = await runSetupWith("unused", ["--remove", "--endpoint", "http://127.0.0.1:9/other"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: nothing to remove/);
  assert.match(r.out, /gemini: nothing to remove/);
  assert.ok(r.out.includes("was not changed, because a Claude Code or Gemini CLI settings file can still send telemetry to a collector address saved there."), r.out);
  assert.ok(r.out.includes(`${h.claude} still names a saved collector address. Run setup --remove with no --endpoint to remove those settings.`), r.out);
  assert.ok(r.out.includes(`${geminiOf(h)} still names a saved collector address. Run setup --remove with no --endpoint`), r.out);
  assert.ok(!r.out.includes("token removed"), r.out);
  assert.ok(!r.out.includes("tokA"), r.out);
  assert.equal(await readFile(configOf(h), "utf8"), before, "config.json changed");
  const plain = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /claude: removed/);
  assert.match(plain.out, /gemini: removed/);
  assert.match(plain.out, /token removed from /);
  assert.ok(!(await allText(h)).includes("tokA"), "a token is left");
  assert.deepEqual(await readConfig(h), { match: "x", removed_endpoint: E });
  // With the agent values deleted by hand, a removal for another address deletes the token, as the issue asks.
  const h2 = await homeWithAgents();
  await runSetupWith("tokB", ["--endpoint", E, "--tools", "claude,gemini", "--no-check"], h2.env);
  await writeFile(h2.claude, "{}");
  await writeFile(geminiOf(h2), "{}");
  const gone2 = await runSetupWith("unused", ["--remove", "--endpoint", "http://127.0.0.1:9/other"], h2.env);
  assert.equal(gone2.code, 0, gone2.out);
  assert.match(gone2.out, /token removed from /);
  assert.deepEqual(await readConfig(h2), { match: "x", removed_endpoint: E });
});

test("setup --remove never strips /v1/logs from a saved address, so another service at the shorter path stays", async () => {
  for (const args of [["--remove", "--endpoint", `${BASE}/svc/v1/logs`], ["--remove"]]) {
    const h = await homeWithAgents();
    await earlierInstall(h, { saved: `${BASE}/svc/v1/logs`, claude: `${BASE}/svc/v1/logs/v1/logs`, gemini: `${BASE}/svc`, token: "tok-old" });
    await writeFile(geminiOf(h), JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: `${BASE}/svc`, otlpHeaders: { Authorization: "Bearer tok-other" } } }));
    const geminiBefore = await readFile(geminiOf(h), "utf8");
    const r = await runSetupWith("unused", args, h.env);
    assert.equal(r.code, 0, `${args}: ${r.out}`);
    assert.match(r.out, /claude: removed/, args.join(" "));
    assert.match(r.out, /gemini: nothing to remove/, args.join(" "));
    assert.equal(await readFile(geminiOf(h), "utf8"), geminiBefore, `${args}: another service changed`);
    assert.deepEqual(await names(join(h.home, ".gemini")), ["settings.json", "tmp"], `${args}: gemini backup`);
    const text = await allText(h);
    assert.ok(!text.includes("tok-old") && text.includes("tok-other"), args.join(" "));
  }
});

test("setup keeps an earlier address while a skipped agent file still sends to it", async () => {
  const h = await homeWithAgents();
  const OLD = `${BASE}/old`;
  const NEW = `${BASE}/new`;
  assert.equal((await runSetupWith("tok-old", ["--endpoint", OLD, "--tools", "claude,gemini", "--no-check"], h.env)).code, 0);
  const r = await runSetupWith("tok-new", ["--endpoint", NEW, "--tools", "claude,gemini", "--no-check"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: skipped: /);
  assert.match(r.out, /gemini: skipped: /);
  assert.ok(r.out.includes(`keeps the earlier collector address as removed_endpoint, because ${h.claude}, ${geminiOf(h)} can still send telemetry to it. setup --remove removes those settings.`), r.out);
  const config = await readConfig(h);
  assert.equal(config.endpoint, NEW);
  assert.equal(config.removed_endpoint, OLD);
  const plain = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /claude: removed/);
  assert.match(plain.out, /gemini: removed/);
  const text = await allText(h);
  assert.ok(!text.includes("tok-old") && !text.includes("tok-new"), "a token is left");
});

test("setup --remove in another CLAUDE_CONFIG_DIR keeps the token while the recorded file still sends", async () => {
  const h = await homeWithAgents();
  const E = `${BASE}/ai`;
  assert.equal((await runSetupWith("tokA", ["--endpoint", E, "--tools", "claude", "--no-check"], h.env)).code, 0);
  const before = await readFile(configOf(h), "utf8");
  const other = join(h.home, "c2");
  await mkdir(other, { recursive: true });
  const r = await runSetupWith("unused", ["--remove"], { ...h.env, CLAUDE_CONFIG_DIR: other });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: nothing to remove/);
  assert.ok(r.out.includes(`${h.claude} still names a saved collector address. It is outside the settings folders of this run. Run setup --remove with CLAUDE_CONFIG_DIR set to ${h.env.CLAUDE_CONFIG_DIR} to remove those settings.`), r.out);
  assert.ok(!r.out.includes("token removed") && !r.out.includes("tokA"), r.out);
  assert.equal(await readFile(configOf(h), "utf8"), before, "config.json changed");
  const back = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(back.code, 0, back.out);
  assert.match(back.out, /claude: removed/);
  assert.match(back.out, /token removed from /);
  assert.deepEqual(await readConfig(h), { match: "x", removed_endpoint: E });
  assert.ok(!(await allText(h)).includes("tokA"), "a token is left");
});

test("setup keeps an earlier address while a Gemini value of another program sits at it, and says which file", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  const B = `${BASE}/b`;
  assert.equal((await runSetupWith("tok-a", ["--endpoint", A, "--tools", "claude", "--no-check"], h.env)).code, 0);
  assert.equal((await runSetupWith("unused", ["--remove"], h.env)).code, 0);
  await writeFile(geminiOf(h), JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: A, otlpHeaders: { Authorization: "Bearer tok-other" } } }));
  const set = await runSetupWith("tok-b", ["--endpoint", B, "--tools", "claude", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  assert.ok(set.out.includes(`keeps the earlier collector address as removed_endpoint, because ${geminiOf(h)} can still send telemetry to it.`), set.out);
  assert.equal((await readConfig(h)).removed_endpoint, A);
});

/** The text of every file under `dir`, backups included. */
async function everyFile(dir) {
  let all = "";
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    all += entry.isDirectory() ? await everyFile(path) : `\n== ${path}\n${await readFile(path, "utf8")}`;
  }
  return all;
}

test("setup --remove keeps the token when Claude Code and Gemini CLI share one settings path, and no backup keeps a token", async () => {
  const h = await homeWithAgents();
  const shared = join(h.home, ".gemini");
  const env = { ...h.env, CLAUDE_CONFIG_DIR: shared };
  const set = await runSetupWith("tok-shared", ["--endpoint", `${BASE}/ai`, "--tools", "claude,gemini", "--no-check"], env);
  assert.equal(set.code, 0, set.out);
  const before = await readFile(configOf(h), "utf8");
  const r = await runSetupWith("unused", ["--remove", "--endpoint", `${BASE}/other`], env);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("was not changed, because"), r.out);
  assert.ok(!r.out.includes("token removed") && !r.out.includes("tok-shared"), r.out);
  assert.equal(await readFile(configOf(h), "utf8"), before, "config.json changed");
  const plain = await runSetupWith("unused", ["--remove"], env);
  assert.equal(plain.code, 0, plain.out);
  assert.ok(!plain.out.includes("tok-shared"), plain.out);
  assert.ok(!(await everyFile(h.home)).includes("tok-shared"), "a file or backup keeps the token");
});

test("setup keeps an earlier address while a recorded file cannot be read", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  const B = `${BASE}/b`;
  assert.equal((await runSetupWith("tok-old", ["--endpoint", A, "--tools", "claude", "--no-check"], h.env)).code, 0);
  const good = await readFile(h.claude, "utf8");
  await writeFile(h.claude, `// c\n${good}`);
  const set = await runSetupWith("tok-new", ["--endpoint", B, "--tools", "claude", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  assert.equal((await readConfig(h)).removed_endpoint, A);
  await writeFile(h.claude, good);
  const r = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: removed/);
  assert.ok(!(await allText(h)).includes("tok-old"), "a token is left");
});

test("setup records a file that already sends to the saved address, so a removal from another folder keeps the token", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(configOf(h), JSON.stringify({ endpoint: A, token: "tok-old", match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${A}/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } }));
  const set = await runSetupWith("tok-old", ["--endpoint", A, "--tools", "gemini", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  assert.ok((await readConfig(h)).agent_files.some((r) => r.tool === "claude" && r.file === h.claude), JSON.stringify(await readConfig(h)));
  const other = join(h.home, "c2");
  await mkdir(other, { recursive: true });
  const before = await readFile(configOf(h), "utf8");
  const r = await runSetupWith("unused", ["--remove"], { ...h.env, CLAUDE_CONFIG_DIR: other });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("It is outside the settings folders of this run."), r.out);
  assert.equal(await readFile(configOf(h), "utf8"), before, "config.json changed");
});

test("setup keeps the only saved address while Claude Code still sends to it and the new setup skips Claude Code", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(configOf(h), JSON.stringify({ removed_endpoint: A, match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${A}/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } }));
  const set = await runSetupWith("tok-new", ["--endpoint", `${BASE}/b`, "--tools", "claude", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  assert.equal((await readConfig(h)).removed_endpoint, A);
  const r = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: removed/);
  assert.ok(!(await allText(h)).includes("tok-old"), "a token is left");
});

test("setup records the file of an install that has no agent_files, so a later setup from another folder keeps the address", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  const B = `${BASE}/b`;
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(configOf(h), JSON.stringify({ endpoint: A, token: "tok-old", match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${A}/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } }));
  const first = await runSetupWith("tok-new", ["--endpoint", B, "--tools", "claude", "--no-check"], h.env);
  assert.equal(first.code, 0, first.out);
  let config = await readConfig(h);
  assert.equal(config.removed_endpoint, A);
  assert.deepEqual(config.agent_files, [{ tool: "claude", file: h.claude }]);
  const other = join(h.home, "c2");
  await mkdir(other, { recursive: true });
  const second = await runSetupWith("tok-new", ["--endpoint", B, "--tools", "claude", "--no-check"], { ...h.env, CLAUDE_CONFIG_DIR: other });
  assert.equal(second.code, 0, second.out);
  config = await readConfig(h);
  assert.equal(config.removed_endpoint, A);
  const back = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(back.code, 0, back.out);
  assert.match(back.out, /claude: removed/);
  assert.ok(!(await allText(h)).includes("tok-old"), "a token is left");
});

test("setup --remove finishes for addresses that earlier versions saved as https://v1/logs", async () => {
  const h = await homeWithAgents();
  await earlierInstall(h, { saved: "https://v1/logs", claude: "https://v1/logs/v1/logs", gemini: "https://v1/logs" });
  const r = await runSetupWith("unused", ["--remove"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: removed/);
  assert.match(r.out, /gemini: removed/);
  assert.ok(!(await allText(h)).includes("tok-old"), "a token is left");
  const h2 = await homeWithAgents();
  await earlierInstall(h2, { saved: "https://v1/logs", claude: "https://v1/logs/v1/logs", gemini: "https://v1/logs" });
  const before = await readFile(configOf(h2), "utf8");
  const other = await runSetupWith("unused", ["--remove", "--endpoint", `${BASE}/other`], h2.env);
  assert.equal(other.code, 0, other.out);
  assert.equal(await readFile(configOf(h2), "utf8"), before, "config.json changed");
});

test("setup records a Claude file that cannot be read, so a removal from another folder keeps the token", async () => {
  const h = await homeWithAgents();
  const A = `${BASE}/a`;
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(configOf(h), JSON.stringify({ endpoint: A, token: "tok-old", match: "x" }));
  await writeFile(h.claude, `// c\n${JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${A}/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } })}`);
  const set = await runSetupWith("tok-old", ["--endpoint", A, "--tools", "gemini", "--no-check"], h.env);
  assert.equal(set.code, 0, set.out);
  assert.ok((await readConfig(h)).agent_files.some((r) => r.tool === "claude" && r.file === h.claude), JSON.stringify(await readConfig(h)));
  const other = join(h.home, "c2");
  await mkdir(other, { recursive: true });
  const before = await readFile(configOf(h), "utf8");
  const r = await runSetupWith("unused", ["--remove"], { ...h.env, CLAUDE_CONFIG_DIR: other });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(`${h.claude} could not be read`), r.out);
  assert.equal(await readFile(configOf(h), "utf8"), before, "config.json changed");
});

test("setup --remove --endpoint picks the saved address with the exact same text first", async () => {
  const h = await homeWithAgents();
  const P = "http://127.0.0.1:9/p";
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(configOf(h), JSON.stringify({ endpoint: P, token: "tok-old", match: "x", removed_endpoint: `${P}/` }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${P}//v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } }));
  const r = await runSetupWith("unused", ["--remove", "--endpoint", `${P}/`], h.env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /claude: removed/);
  assert.ok(!(await readFile(h.claude, "utf8")).includes("tok-old"), "the token is left");
});
