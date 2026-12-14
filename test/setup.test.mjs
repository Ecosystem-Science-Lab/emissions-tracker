import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
  const set = (token, tools) => setupMachine({ endpoint: urls.base, token, match: "my-project", tools, env, fetchImpl, log: () => {} });
  const read = async (f) => JSON.parse(await readFile(f, "utf8"));
  await set("secret-A", ["claude", "codex"]);
  const claude = await read(claudeFile);
  assert.equal(claude.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, urls.logs);
  assert.equal(claude.model, "opus");
  assert.match(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), /notify = \[.*"push"/);
  assert.deepEqual(await read(configFile), { endpoint: urls.base, token: "secret-A", match: "my-project" });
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
  assert.deepEqual(await read(configFile), { endpoint: urls.base, token: "secret-D", match: "my-project" });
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
  const remove = async () => {
    const child = spawn(process.execPath, [cli, "setup", "--remove"], { env: { PATH: process.env.PATH, ...env }, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const status = await new Promise((done) => child.once("close", done));
    return { status, out, err };
  };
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
