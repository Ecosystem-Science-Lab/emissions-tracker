import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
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

test("hook: an absolute dir is where the file is written", async () => {
  const { root, env } = await cloudProject();
  const elsewhere = join(root, "elsewhere", "ai");
  await writeFile(join(env.CLAUDE_PROJECT_DIR, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", dir: elsewhere }] }));
  await hook({ tools: "claude" }, quiet, env, { session_id: "sess-0002-abcd" });
  assert.deepEqual(await readdir(join(elsewhere, "requests")), ["cloud-sess0002abcd.jsonl"]);
  await assert.rejects(readdir(join(env.CLAUDE_PROJECT_DIR, "data")));
});

test("hook: a pattern that matches no session writes no file and says so", async () => {
  const { dir, env } = await cloudProject();
  const lines = [];
  await hook({ tools: "claude", match: "no-project-has-this-name" }, (s) => lines.push(s), env, {});
  assert.match(lines.join("\n"), /No session matched no-project-has-this-name\. --match is a regular expression for project folder paths\./);
  assert.match(lines.join("\n"), /No records, so no file was written\./);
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

/** A local server that records the Authorization header of each request and answers 200. */
async function recordingServer() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    req.resume();
    req.on("end", () => res.end("{}"));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/ai-use`, close: () => new Promise((r) => server.close(r)) };
}

/** Run `fn` with this process's home-related variables pointed at a temporary folder, since `main` reads them. */
async function withEnv(env, fn) {
  const keys = ["HOME", "EMISSIONS_TRACKER_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "EMISSIONS_TRACKER_TOKEN", "EMISSIONS_TRACKER_ENDPOINT"];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
}

test("the saved token goes only to the saved endpoint", async () => {
  const { root, dir, env } = await cloudProject();
  const collector = await recordingServer();
  const home = env.EMISSIONS_TRACKER_HOME;
  await mkdir(home, { recursive: true });
  try {
    // The saved endpoint is another address, so the project file's collector must not get the saved token.
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: "http://127.0.0.1:9/ai-use", token: "saved-secret" }));
    await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: collector.url } }));
    const lines = [];
    await hook({ tools: "claude" }, (s) => lines.push(s), env, {});
    assert.match(lines.join("\n"), /The saved token was not sent\. It is for http:\/\/127\.0\.0\.1:9\/ai-use, and this command sends to /);
    assert.deepEqual(collector.seen, ["Bearer set-by-proxy"]);

    const shell = { HOME: root, EMISSIONS_TRACKER_HOME: home, CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none") };
    await withEnv(shell, () =>
      assert.rejects(main(["push", "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], quiet), /saved token was not sent/),
    );
    assert.deepEqual(collector.seen, ["Bearer set-by-proxy"], "the push sent nothing");

    await rm(join(home, "pushed.json")); // the hook above recorded its send
    // With the saved endpoint equal to the collector (even with a final slash), the saved token is sent.
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: `${collector.url}/`, token: "saved-secret" }));
    await withEnv(shell, () => main(["push", "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], quiet));
    assert.deepEqual(collector.seen.slice(1), ["Bearer saved-secret"]);
  } finally {
    await collector.close();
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
