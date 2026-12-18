import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOOK_MARK, cloudHookCommand, cloudLabel, folderPattern, isCloudSession, mergeRepoCloudHook, removeRepoCloudHook } from "../src/ai/cloud.mjs";
import { blankCall, dedupeCalls } from "../src/ai/calls.mjs";
import { pushCalls } from "../src/ai/collect.mjs";
import { fileStore, startServer } from "../src/collector/index.mjs";
import { Readable } from "node:stream";
import { main } from "../bin/emissions-tracker.mjs";
import { cli, homeEnv } from "./helpers.mjs";

const aiFixtures = fileURLToPath(new URL("fixtures/ai/", import.meta.url));
const quiet = () => {};

/** Run `hook` as Claude Code does: the options as flags, the hook input as JSON on standard input. */
async function hook(opts, say, env, input) {
  const argv = ["hook"];
  for (const [key, value] of Object.entries(opts)) argv.push(`--${key}`, ...(value === true ? [] : [String(value)]));
  const { out } = await cli(argv, { env, cwd: env.CLAUDE_PROJECT_DIR ?? tmpdir(), stdin: Readable.from([JSON.stringify(input)]) });
  out.forEach(say);
}

async function cloudProject() {
  const root = await mkdtemp(join(tmpdir(), "et-cloud-"));
  const dir = join(root, "my-project");
  await mkdir(dir);
  const env = { ...homeEnv(join(root, "process-home")), CLAUDE_CODE_REMOTE: "true", CLAUDE_PROJECT_DIR: dir, CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_HOME: join(root, "home") };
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
  // Another session finds the same requests, which are already in the first file, so it writes no file.
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, { session_id: "sess-0009-zzzz" });
  assert.match(lines.join("\n"), /All [1-9]\d* records are already in other files of .*requests, so no file was written\./);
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

test("hook: a factors option that is not text is printed after the AI use file is written", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", factors: true }] }));
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, { session_id: "sess-0006-abcd" });
  assert.ok(lines.join("\n").includes(`emissions-tracker hook: The first "ai-use" source in ${join(dir, "emissions-tracker.json")} has "factors": true. "factors" must be the path of a file, as text.`), lines.join("\n"));
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0006abcd.jsonl"]);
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

test("hook: an invalid collector address is printed, and the AI use file is written", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: "http://127.0.0.1:9/?x=1" } }));
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, { session_id: "sess-0003-abcd" });
  assert.match(lines.join("\n"), /Not a collector URL/);
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0003abcd.jsonl"]);
});

test("hook: the settings list no ai-use source, so it prints one line, writes no file and does not fail", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: ["entries"] }));
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, { session_id: "sess-0005-abcd" });
  const own = lines.filter((l) => l.startsWith("emissions-tracker hook:"));
  assert.equal(own.length, 1);
  assert.match(own[0], /^emissions-tracker hook: .*emissions-tracker\.json lists no "ai-use" source, so `report` reads no AI use files and collect has no folder to write to\. Add \{ "module": "ai-use" \} to "sources", or give --dir <path>\.$/);
  assert.deepEqual(await readdir(dir), ["emissions-tracker.json"], "no file or folder is written");
});

test("hook: the first ai-use source reads no folder, so it prints one line, writes no file and does not fail", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", dir: false }] }));
  const lines = [];
  await hook({ tools: "claude" }, (s) => lines.push(s), env, { session_id: "sess-0004-abcd" });
  const own = lines.filter((l) => l.startsWith("emissions-tracker hook:"));
  assert.equal(own.length, 1);
  assert.match(own[0], /^emissions-tracker hook: The first "ai-use" source in .* has "dir": false, so it reads no folder and collect has no folder to write to\. Give --dir/);
  assert.deepEqual(await readdir(dir), ["emissions-tracker.json"], "no file or folder is written");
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

test("hook: a collector that never answers is stopped after --send-timeout, and the AI use file is written", { timeout: 15_000 }, async () => {
  const { dir, env } = await cloudProject();
  const silent = createServer(() => {}); // takes each request and never answers
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: `http://127.0.0.1:${silent.address().port}/ai-use` } }));
  const lines = [];
  const start = Date.now();
  try {
    await hook({ tools: "claude", "send-timeout": "1" }, (s) => lines.push(s), env, { session_id: "sess-0004-abcd" });
  } finally {
    silent.closeAllConnections();
    await new Promise((r) => silent.close(r));
  }
  assert.ok(Date.now() - start < 10_000);
  assert.match(lines.join("\n"), /no answer in time/);
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0004abcd.jsonl"]);
});

test("hook: a collector that sends its headers and then stops is stopped too", { timeout: 15_000 }, async () => {
  const { dir, env } = await cloudProject();
  const stalled = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"accepted":'); // and never ends the reply
  });
  await new Promise((r) => stalled.listen(0, "127.0.0.1", r));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: `http://127.0.0.1:${stalled.address().port}/ai-use` } }));
  const lines = [];
  try {
    await hook({ tools: "claude", "send-timeout": "1" }, (s) => lines.push(s), env, { session_id: "sess-0005-abcd" });
  } finally {
    stalled.closeAllConnections();
    await new Promise((r) => stalled.close(r));
  }
  assert.match(lines.join("\n"), /Could not send/);
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0005abcd.jsonl"]);
});

test("hook: a --send-timeout outside 1 to 80 seconds is printed, nothing is sent, and the AI use file is written", async () => {
  const { dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: "http://127.0.0.1:9/ai-use" } }));
  const lines = [];
  await hook({ tools: "claude", "send-timeout": "81" }, (s) => lines.push(s), env, { session_id: "sess-0006-abcd" });
  assert.match(lines.join("\n"), /Could not send to the collector \(--send-timeout must be/);
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["cloud-sess0006abcd.jsonl"]);
});

/** A local server that records the Authorization header of each request and answers 200 with the reply of a collector. */
async function recordingServer() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => res.end(JSON.stringify({ accepted: JSON.parse(body).calls.length })));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}/ai-use`, close: () => new Promise((r) => server.close(r)) };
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
    await assert.rejects(main(["push", "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: shell, cwd: dir }), /saved token was not sent/);
    assert.deepEqual(collector.seen, ["Bearer set-by-proxy"], "the push sent nothing");
    // A doubled suffix is not a collector address, even when the saved endpoint is the collector itself (same host and port).
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: collector.url, token: "saved-secret" }));
    await assert.rejects(main(["push", "--endpoint", `${collector.url}/v1/calls/v1/calls`, "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: shell, cwd: dir }), /Not a collector URL\. Give the base URL with at most one \/v1\/logs or \/v1\/calls suffix\./);
    assert.deepEqual(collector.seen, ["Bearer set-by-proxy"], "the push with a doubled suffix sent nothing");
    // An address with a query is not a collector address, so the saved token cannot be sent with it.
    await assert.rejects(main(["push", "--endpoint", `${collector.url}?x=1`, "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: shell, cwd: dir }), /Not a collector URL/);
    assert.deepEqual(collector.seen, ["Bearer set-by-proxy"], "the push with a query sent nothing");

    await rm(join(home, "pushed.json")); // the hook above recorded its send
    // With the saved endpoint equal to the collector (even with a final slash), the saved token is sent.
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: `${collector.url}/`, token: "saved-secret" }));
    await main(["push", "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: shell, cwd: dir });
    assert.deepEqual(collector.seen.slice(1), ["Bearer saved-secret"]);
    // An upper-case scheme names the same address.
    await rm(join(home, "pushed.json"));
    await main(["push", "--endpoint", collector.url.replace("http", "HTTP"), "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: shell, cwd: dir });
    assert.deepEqual(collector.seen.slice(2), ["Bearer saved-secret"]);
  } finally {
    await collector.close();
  }
});

test("push: a new collector address gets every record, and an old address gets only new ones", async () => {
  const { root, dir } = await cloudProject();
  const env = { ...homeEnv(join(root, "sh")), CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_TOKEN: "t" };
  const stateFile = join(env.EMISSIONS_TRACKER_HOME, "pushed.json");
  await writeFile(join(dir, "emissions-tracker.json"), "{}");
  const start = async (name) => {
    const storeDir = join(root, name);
    const server = startServer({ port: 0, token: "t", storeDir, project: ["*"], log: quiet });
    await new Promise((r) => server.once("listening", r));
    return { server, storeDir, url: `http://127.0.0.1:${server.address().port}` };
  };
  const a = await start("store-a");
  const b = await start("store-b");
  const push = async (endpoint) => {
    const lines = [];
    lines.push(...(await cli(["push", "--endpoint", endpoint, "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: env, cwd: dir })).out);
    return Number(lines.join("\n").match(/Sent ([\d,]+) new or changed records/)[1].replace(/,/g, ""));
  };
  const stored = async (c) => dedupeCalls(await fileStore(c.storeDir).read()).length;
  try {
    const first = await push(a.url);
    assert.ok(first > 0);
    assert.equal(await stored(a), first);
    // Another collector address starts with an empty list.
    assert.equal(await push(b.url), first);
    assert.equal(await stored(b), first);
    assert.equal(await push(a.url), 0);
    assert.equal(await push(b.url), 0);
    // The same address with an upper-case scheme and a final slash is not a new address.
    assert.equal(await push(`${a.url.replace("http", "HTTP")}/`), 0);
    // A file from an earlier version is one flat list with no address: the next push sends everything again.
    const flat = Object.values(JSON.parse(await readFile(stateFile, "utf8")).collectors)[0];
    await writeFile(stateFile, JSON.stringify(flat));
    assert.equal(await push(a.url), first);
    assert.equal(await stored(a), first, "the report counts each record once");
  } finally {
    await new Promise((r) => a.server.close(r));
    await new Promise((r) => b.server.close(r));
  }
});

test("a damaged machine settings file is an error that does not quote the file", async () => {
  const { root, dir } = await cloudProject();
  const home = join(root, "damaged-home");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "config.json"), '{"endpoint":"http://127.0.0.1:9","token":SECRETTOKEN123}');
  const shell = { ...homeEnv(join(root, "damaged-shell")), EMISSIONS_TRACKER_HOME: home, CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none") };
  let message = "";
  await main(["push", "--config", join(dir, "emissions-tracker.json"), "--match", "my-project"], { env: shell, cwd: dir }).catch((err) => (message = err.message));
  assert.match(message, /config\.json is not valid JSON/);
  const secret = "SECRETTOKEN123";
  for (let i = 0; i + 6 <= secret.length; i++) assert.ok(!message.includes(secret.slice(i, i + 6)), `the message quotes "${secret.slice(i, i + 6)}"`);
});

test("a redirect from the collector is an error, and the token is not sent again", async () => {
  const target = await recordingServer();
  const redirecting = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(307, { location: target.url.replace(/\/ai-use$/, "/ai-use/v1/calls") });
      res.end();
    });
  });
  await new Promise((r) => redirecting.listen(0, "127.0.0.1", r));
  try {
    const stateFile = join(await mkdtemp(join(tmpdir(), "et-redirect-")), "pushed.json");
    const row = { ...blankCall(), id: "x1", request_id: "r1", ts: "2026-03-01T00:00:00Z", model: "m1", tool: "claude-code", source: "claude-code", session: "s1", input: 1, output: 1 };
    await assert.rejects(
      pushCalls(new Map([["x1", row]]), { url: `http://127.0.0.1:${redirecting.address().port}/v1/calls`, token: "t", stateFile }),
      /answered with a redirect \(307\) to another address\. Nothing more was sent/,
    );
    assert.deepEqual(target.seen, []);
  } finally {
    await new Promise((r) => redirecting.close(r));
    await target.close();
  }
});

test("collect: a second label finds every record already saved and writes no file", async () => {
  const { root, dir, env } = await cloudProject();
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ match: "my-project" }));
  const shell = { ...homeEnv(join(root, "shell-home")), CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none") };
  const run = async (label) => (await cli(["collect", "--config", join(dir, "emissions-tracker.json"), "--tools", "claude", "--label", label], { env: shell, cwd: dir })).out.join("\n");
  assert.match(await run("a"), /Wrote .*a\.jsonl/);
  assert.match(await run("b"), /already in other files of .*requests, so no file was written\./);
  assert.deepEqual(await readdir(join(dir, "data", "ai-use", "requests")), ["a.jsonl"]);
});

test("tag --cloud writes the hook; --remove-cloud takes it out", async () => {
  const { root, dir } = await cloudProject();
  const tag = (...args) => main(["tag", ...args, "--dir", dir], { env: homeEnv(join(root, "tag-home")), cwd: dir });
  await tag("--cloud");
  const { readFile } = await import("node:fs/promises");
  const settings = JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8"));
  assert.ok(settings.hooks.Stop[0].hooks[0].command.includes(HOOK_MARK));
  await tag("--remove-cloud");
  assert.deepEqual(JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8")), {});
});

test("hook: an empty EMISSIONS_TRACKER_ENDPOINT does not hide the collector in the project settings", async () => {
  const { root, dir, env } = await cloudProject();
  const storeDir = join(root, "store");
  const lines = [];
  const server = startServer({ port: 0, token: "right", storeDir, project: ["my-project"], log: quiet });
  await new Promise((r) => server.once("listening", r));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: `http://127.0.0.1:${server.address().port}/ai-use` } }));
  try {
    await hook({ tools: "claude" }, (s) => lines.push(s), { ...env, EMISSIONS_TRACKER_ENDPOINT: "", EMISSIONS_TRACKER_TOKEN: "right" }, {});
    assert.match(lines.join("\n"), /Sent [1-9]/);
    assert.ok((await fileStore(storeDir).read()).length > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("push: an empty EMISSIONS_TRACKER_ENDPOINT does not hide the collector in the project settings, and a bare --endpoint still sends nothing", async () => {
  const { root, dir } = await cloudProject();
  const storeDir = join(root, "store");
  const server = startServer({ port: 0, token: "right", storeDir, project: ["my-project"], log: quiet });
  await new Promise((r) => server.once("listening", r));
  const file = join(dir, "emissions-tracker.json");
  await writeFile(file, JSON.stringify({ collector: { endpoint: `http://127.0.0.1:${server.address().port}/ai-use` } }));
  const shell = { ...homeEnv(join(root, "sh")), CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_ENDPOINT: "", EMISSIONS_TRACKER_TOKEN: "right" };
  const args = ["--config", file, "--match", "my-project", "--tools", "claude"];
  try {
    await assert.rejects(main(["push", "--endpoint", ...args], { env: shell, cwd: dir }), /--endpoint needs a value/);
    assert.equal((await fileStore(storeDir).read()).length, 0, "a bare --endpoint sent nothing");
    await assert.rejects(main(["push", "--endpoint", "", ...args], { env: shell, cwd: dir }), /No collector address/);
    assert.equal((await fileStore(storeDir).read()).length, 0, "a blank --endpoint sent nothing");
    await main(["push", ...args], { env: shell, cwd: dir });
    assert.ok((await fileStore(storeDir).read()).length > 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

/** A server that records the path and Authorization header of each request and answers as a collector does. */
async function pathServer() {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push([req.url, req.headers.authorization]);
      res.end(JSON.stringify({ accepted: JSON.parse(body).calls.length }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("push: an explicit address with a double slash before /v1/calls still sends to that exact path, with its own send history", async () => {
  const { root, dir } = await cloudProject();
  const home = join(root, "sh-home");
  const env = { ...homeEnv(join(root, "sh")), EMISSIONS_TRACKER_HOME: home, CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none") };
  await mkdir(home, { recursive: true });
  await writeFile(join(dir, "emissions-tracker.json"), "{}");
  const server = await pathServer();
  const push = (endpoint, extra = {}) => cli(["push", "--endpoint", endpoint, "--config", join(dir, "emissions-tracker.json"), "--match", "my-project", "--tools", "claude"], { env: { ...env, ...extra }, cwd: dir });
  try {
    // The saved token is for /p. The address with a double slash is another path, so the saved token stays back.
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: `${server.base}/p`, token: "saved-secret" }));
    await assert.rejects(push(`${server.base}/p//v1/calls`), /saved token was not sent/);
    assert.deepEqual(server.seen, []);
    // With a token of the user's own, the request goes to the path as written.
    await push(`${server.base}/p//v1/calls`, { EMISSIONS_TRACKER_TOKEN: "mine" });
    await push(`${server.base}/p/v1/calls`, { EMISSIONS_TRACKER_TOKEN: "mine" });
    assert.deepEqual([...new Set(server.seen.map((r) => r[0]))], ["/p//v1/calls", "/p/v1/calls"]);
    assert.ok(server.seen.every((r) => r[1] === "Bearer mine"));
    const sentTo = Object.keys(JSON.parse(await readFile(join(home, "pushed.json"), "utf8")).collectors);
    assert.deepEqual(sentTo.sort(), [`${server.base}/p//v1/calls`, `${server.base}/p/v1/calls`]);
    // The saved token goes to the saved address, whatever slashes follow it.
    server.seen.length = 0;
    await rm(join(home, "pushed.json"));
    await push(`${server.base}/p/`);
    assert.deepEqual([...new Set(server.seen.map((r) => r.join(" ")))], ["/p/v1/calls Bearer saved-secret"]);
  } finally {
    await server.close();
  }
});

test("push and hook: a repeated suffix is refused before any request, and the hook still writes the local file and exits 0", async () => {
  const { dir, env } = await cloudProject();
  const server = await pathServer();
  const withToken = { ...env, EMISSIONS_TRACKER_TOKEN: "mine" };
  try {
    for (const bad of [`${server.base}/p/v1/logs/v1/logs`, `${server.base}/p//v1/calls//v1/logs`, "http://[bad"]) {
      await rm(join(dir, "data"), { recursive: true, force: true }); // each run has to write the file itself
      await assert.rejects(cli(["push", "--endpoint", bad, "--match", "my-project", "--tools", "claude"], { env: withToken, cwd: dir }), /^Error: Not a collector URL\./);
      const lines = [];
      await hook({ tools: "claude", endpoint: bad }, (s) => lines.push(s), withToken, { session_id: "sess-0001-abcd" });
      assert.match(lines.join("\n"), /Not a collector URL\./);
      assert.ok((await readdir(join(dir, "data", "ai-use", "requests"))).length > 0, "the local AI use file was written");
    }
    assert.deepEqual(server.seen, []);
  } finally {
    await server.close();
  }
});

test("push: an address with a space before /v1/calls still sends, to the same path as before, with a token of the user's own", async () => {
  const { dir, env } = await cloudProject();
  const server = await pathServer();
  try {
    await cli(["push", "--endpoint", `${server.base}/a /v1/calls`, "--match", "my-project", "--tools", "claude"], { env: { ...env, EMISSIONS_TRACKER_TOKEN: "mine" }, cwd: dir });
    assert.deepEqual([...new Set(server.seen.map((r) => r.join(" ")))], ["/a%20/v1/calls Bearer mine"]);
  } finally {
    await server.close();
  }
});
