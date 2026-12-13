import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOOK_MARK, cloudHookCommand, cloudLabel, folderPattern, isCloudSession, mergeRepoCloudHook, removeRepoCloudHook } from "../src/ai/cloud.mjs";
import { fileStore, startServer } from "../src/collector/index.mjs";
import { hook, main } from "../bin/emissions-tracker.mjs";

const aiFixtures = fileURLToPath(new URL("fixtures/ai/", import.meta.url));
const quiet = () => {};

async function cloudProject() {
  const root = await mkdtemp(join(tmpdir(), "et-cloud-"));
  const dir = join(root, "my-project");
  await mkdir(dir);
  const env = { CLAUDE_CODE_REMOTE: "true", CLAUDE_PROJECT_DIR: dir, CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_HOME: join(root, "home") };
  return { root, dir, env };
}

test("cloud hook settings: added once, kept beside other hooks, removed cleanly", () => {
  const other = { type: "command", command: "echo other" };
  const start = { model: "opus", hooks: { Stop: [{ hooks: [other] }], SessionStart: [{ hooks: [other] }] } };
  const once = mergeRepoCloudHook(start);
  const twice = mergeRepoCloudHook(once);
  assert.deepEqual(twice, once, "running tag --cloud again changes nothing");
  assert.equal(once.hooks.Stop.length, 2);
  assert.ok(once.hooks.Stop[1].hooks[0].command.endsWith(HOOK_MARK));
  const custom = mergeRepoCloudHook(once, "npm run -s ai-use:collect");
  assert.equal(custom.hooks.Stop.length, 2, "a custom command replaces the default one");
  assert.equal(custom.hooks.Stop[1].hooks[0].command, `npm run -s ai-use:collect ${HOOK_MARK}`);
  assert.deepEqual(removeRepoCloudHook(custom), start);
  assert.deepEqual(removeRepoCloudHook(mergeRepoCloudHook({})), {});
});

test("cloud hook command: exits outside a cloud session and falls back to npx", () => {
  const cmd = cloudHookCommand();
  assert.match(cmd, /^\[ "\$CLAUDE_CODE_REMOTE" = true \] \|\| exit 0;/);
  assert.match(cmd, /npx --yes github:Ecosystem-Science-Lab\/emissions-tracker hook; fi$/);
  assert.equal(isCloudSession({ CLAUDE_CODE_REMOTE: "true" }), true);
  assert.equal(isCloudSession({}), false);
  assert.equal(cloudLabel("a2860912-b189-5b85"), "cloud-a2860912b189");
  assert.equal(cloudLabel(undefined), "cloud");
  const re = new RegExp(folderPattern("my.project"));
  assert.ok(re.test("/home/user/my.project/src") && !re.test("/home/user/myXproject") && !re.test("/home/user/my.project-old"));
});

test("hook: does nothing outside a cloud session", async () => {
  const { dir, env } = await cloudProject();
  await hook({}, quiet, { ...env, CLAUDE_CODE_REMOTE: "" }, {});
  await assert.rejects(readdir(join(dir, "data")));
});

test("hook: without a collector, writes the session's AI use file in the repository", async () => {
  const { dir, env } = await cloudProject();
  await hook({ tools: "claude" }, quiet, env, { session_id: "sess-0001-abcd" });
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0001abcd.jsonl"]);
});

test("hook: an unknown ai-use option is printed, and no file is written", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", folder: "private-ai" }] }));
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, {});
  assert.match(lines.join("\n"), /does not accept/);
  await assert.rejects(readdir(join(dir, "data")));
});

test("hook: sends to the collector, and writes the AI use file when the collector refuses", async () => {
  const { root, dir, env } = await cloudProject();
  const storeDir = join(root, "store");
  const lines = [];
  const server = startServer({ port: 0, token: "right", storeDir, project: ["my-project"], log: quiet });
  await new Promise((r) => server.once("listening", r));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: `http://127.0.0.1:${server.address().port}/ai-use` } }));
  try {
    await hook({ tools: "claude" }, (s) => lines.push(s), env, {});
    assert.match(lines.join("\n"), /Could not send/, "the placeholder token is refused here, since no proxy adds the real one");
    assert.equal((await readdir(join(dir, "data", "ai-use", "requests"))).length, 1);
    lines.length = 0;
    await hook({ tools: "claude" }, (s) => lines.push(s), { ...env, EMISSIONS_TRACKER_TOKEN: "right" }, {});
    assert.match(lines.join("\n"), /Sent [1-9]/);
    assert.ok((await fileStore(storeDir).read()).length > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("tag --cloud writes the hook; --remove-cloud takes it out", async () => {
  const { dir } = await cloudProject();
  await main(["tag", "--cloud", "--dir", dir], quiet);
  const { readFile } = await import("node:fs/promises");
  const settings = JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8"));
  assert.ok(settings.hooks.Stop[0].hooks[0].command.includes(HOOK_MARK));
  await main(["tag", "--remove-cloud", "--dir", dir], quiet);
  assert.deepEqual(JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8")), {});
});
