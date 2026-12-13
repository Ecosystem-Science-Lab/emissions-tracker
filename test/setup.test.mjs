import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  antigravityCommand, codexNotify, geminiTelemetry, mergeAntigravity, mergeCodexToml, mergeGemini, mergeRepoClaude,
  mergeRepoGeminiEnv, mergeSettings, removeAntigravity, removeCodexToml, removeGemini, removeSettings, setupMachine,
  telemetryEnv, withProjectAttribute,
} from "../src/ai/setup.mjs";
import { endpoints } from "../src/config.mjs";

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

test("setupMachine: configures the agents found, keeps the token private, and removes cleanly", async () => {
  const home = await mkdtemp(join(tmpdir(), "el-home-"));
  const env = { CLAUDE_CONFIG_DIR: join(home, ".claude"), CODEX_HOME: join(home, ".codex"), EMISSIONS_TRACKER_HOME: join(home, ".el") };
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await mkdir(env.CODEX_HOME, { recursive: true });
  await writeFile(join(env.CLAUDE_CONFIG_DIR, "settings.json"), '{"model":"opus"}\n');
  const lines = [];
  const fetchImpl = async () => new Response('{"partialSuccess":{}}', { status: 200 });
  await setupMachine({ endpoint: urls.base, token: "secret-one", match: "my-project", tools: ["claude", "codex"], env, fetchImpl, log: (s) => lines.push(s) });
  const claude = JSON.parse(await readFile(join(env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8"));
  assert.equal(claude.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, urls.logs);
  assert.equal(claude.model, "opus");
  assert.match(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), /notify = \[.*"push"/);
  const config = JSON.parse(await readFile(join(env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8"));
  assert.deepEqual(config, { endpoint: urls.base, token: "secret-one", match: "my-project" });
  await assert.rejects(
    setupMachine({ endpoint: urls.base, token: "tok", match: "x", tools: [], env, fetchImpl: async () => new Response(null, { status: 401 }), log: () => {} }),
    /answered 401\. The collector rejected the token\. Nothing was changed\./,
  );
  await setupMachine({ endpoint: urls.base, token: "secret-two", match: "my-project", tools: ["claude", "codex"], env, fetchImpl, log: () => {} });
  await setupMachine({ remove: true, tools: ["claude", "codex"], env, log: () => {} });
  const files = [];
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(dir, e.name));
      else files.push(join(dir, e.name));
    }
  };
  await walk(home);
  assert.ok(files.some((f) => f.includes(".bak-")), "the settings files were backed up");
  assert.ok(!files.some((f) => f.includes("config.json.bak-")), "the package's own settings file is not backed up");
  for (const f of files) assert.ok(!/secret-(one|two)/.test(await readFile(f, "utf8")), `${f} holds a token`);
  assert.deepEqual(JSON.parse(await readFile(join(env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8")), { model: "opus" });
  assert.equal(await readFile(join(env.CODEX_HOME, "config.toml"), "utf8"), "");
  assert.equal(JSON.parse(await readFile(join(env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8")).token, undefined);
  assert.equal(JSON.parse(await readFile(join(env.EMISSIONS_TRACKER_HOME, "config.json"), "utf8")).endpoint, undefined);
});
