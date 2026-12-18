import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { homeEnv } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/emissions-tracker.mjs", import.meta.url));
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(), "et-estimate-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = homeEnv(cwd);
  const run = (...args) => spawnSync(process.execPath, [bin, "estimate", ...args], { cwd, env, encoding: "utf8" });
  return { cwd, env, run };
}

test("estimate counts only recent local requests once, without loading settings or writing records", async (t) => {
  const { cwd, env, run } = await setup(t);
  await writeFile(join(cwd, "emissions-tracker.json"), "invalid project settings");
  await mkdir(env.EMISSIONS_TRACKER_HOME);
  await writeFile(join(env.EMISSIONS_TRACKER_HOME, "config.json"), "invalid machine settings");
  const dir = join(env.CODEX_HOME, "sessions");
  await mkdir(dir, { recursive: true });
  const request = (id, timestamp) => ({
    type: "token_usage_record", timestamp,
    payload: { model: "gpt-5", response_id: id, usage: { input_tokens: 900, output_tokens: 100 } },
  });
  const rows = [
    { type: "session_meta", payload: { cwd: "/private/orchard" } },
    request("old", ago(8)), request("recent", ago(2)), request("future", ago(-1)), request("bad", null),
  ];
  await writeFile(join(dir, "rollout-one.jsonl"), jsonl(rows));
  await writeFile(join(dir, "rollout-fork.jsonl"), jsonl(rows));
  const projects = join(env.CLAUDE_CONFIG_DIR, "projects", "other");
  await mkdir(projects, { recursive: true });
  await writeFile(join(projects, "session.jsonl"), jsonl([{
    type: "assistant", timestamp: ago(0.5), cwd: "/private/other", sessionId: "hidden-session",
    message: { id: "hidden-id", model: "claude-opus-4-6", content: "private text", usage: { output_tokens: 1000000 } },
  }]));
  const before = await readdir(cwd, { recursive: true });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /last 7 days/i);
  assert.match(result.stdout, /2 model requests.*1,001,000 tokens/);
  assert.match(result.stdout, /claude-code.*1 model request/);
  assert.match(result.stdout, /codex.*1 model request/);
  assert.match(result.stdout, /[\d.]+ kg CO2e \([\d.]+ to [\d.]+\)/);
  assert.match(result.stdout, /[\d.]+ kWh/);
  assert.doesNotMatch(result.stdout + result.stderr, /hidden|private|orchard|rollout/);
  assert.match(run("--days", "1").stdout, /1 model request.*1,000,000 tokens/);
  assert.match(run("--days", "10", "--tools", "codex").stdout, /2 model requests.*2,000 tokens/);
  assert.match(run("--match", "orchard").stdout, /1 model request.*1,000 tokens/);
  assert.deepEqual(await readdir(cwd, { recursive: true }), before);
});

test("estimate reports missing data separately from zero emissions and rejects invalid filters", async (t) => {
  const { run } = await setup(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No .*requests/);
  assert.doesNotMatch(result.stdout, /kg CO2e/);
  for (const args of [["--days"], ["--days", "0"], ["--days", "1.5"], ["--tools", "typo"], ["--match"], ["--config", "other.json"]]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 1);
    assert.ok(invalid.stderr.includes(args[0]), invalid.stderr);
  }
});
