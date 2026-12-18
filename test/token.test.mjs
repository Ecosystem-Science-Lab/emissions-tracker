// A collector token with a control character (issue 87). The tokens in these tests are made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankCall, pushCalls } from "../src/index.mjs";
import { createCollector } from "../src/collector/index.mjs";
import { homeEnv } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/emissions-tracker.mjs", import.meta.url));
const aiFixtures = fileURLToPath(new URL("fixtures/ai/", import.meta.url));
const CHARS = { LF: "\n", CR: "\r", NUL: "\u0000", SOH: "\u0001", TAB: "\t", DEL: "\u007f", NEL: "\u0085" };
const bad = (c) => `tok-SECRET${c}x`;
const ENV_MSG = "EMISSIONS_TRACKER_TOKEN has a line break or another control character, so it was not sent. Set it to the token alone.";
const SETUP_MSG = "Give a token that has no spaces, line breaks or other control characters (--token, EMISSIONS_TRACKER_TOKEN or the prompt).";
const SERVE_MSG = "EMISSIONS_TRACKER_TOKEN has a line break or another control character. Set a token without them (for example: openssl rand -hex 32).";

const run = (args, env, input = null, timeout = 30_000) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, ...env }, stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    if (input !== null) child.stdin.end(input);
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });

const noToken = (r, label) => {
  assert.ok(!r.out.includes("SECRET"), `${label}: stdout shows the token`);
  assert.ok(!r.err.includes("SECRET"), `${label}: stderr shows the token`);
};

async function collector() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url.endsWith("/v1/calls") ? '{"accepted":0}' : "{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/p`;
  return { seen, base, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

async function home() {
  const root = await mkdtemp(join(tmpdir(), "et-token-"));
  const env = homeEnv(root);
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await mkdir(env.CODEX_HOME, { recursive: true });
  await mkdir(env.EMISSIONS_TRACKER_HOME, { recursive: true });
  const project = join(root, "my-project");
  await mkdir(project);
  return { root, env, project, config: join(env.EMISSIONS_TRACKER_HOME, "config.json") };
}

const exists = (p) => access(p).then(() => true, () => false);

test("push refuses the token from each source without showing it", async () => {
  const c = await collector();
  try {
    for (const [name, ch] of Object.entries(CHARS)) {
      if (name !== "NUL") {
        const h = await home();
        const r = await run(["push", "--endpoint", c.base, "--match", "my-project"], { ...h.env, CLAUDE_CONFIG_DIR: aiFixtures, EMISSIONS_TRACKER_TOKEN: bad(ch) });
        assert.equal(r.code, 1, `env ${name}`);
        assert.equal(r.err, `${ENV_MSG}\n`, `env ${name}`);
        assert.equal(r.out, "", `env ${name}`);
        noToken(r, `env ${name}`);
      }
      const h = await home();
      await writeFile(h.config, JSON.stringify({ endpoint: c.base, token: bad(ch), match: "my-project" }));
      const r = await run(["push"], { ...h.env, CLAUDE_CONFIG_DIR: aiFixtures });
      assert.equal(r.code, 1, `config ${name}`);
      assert.equal(r.err, `The token in ${h.config} has a line break or another control character, so it was not sent. Run \`emissions-tracker setup\` again with the right token.\n`, `config ${name}`);
      assert.equal(r.out, "", `config ${name}`);
      noToken(r, `config ${name}`);
    }
    assert.deepEqual(c.seen, [], "the collector got no request");
  } finally {
    await c.close();
  }
});

test("the hook refuses the token from each source without showing it, and writes the AI use file", async () => {
  const c = await collector();
  try {
    for (const [name, ch] of Object.entries(CHARS)) {
      for (const source of ["env", "config"]) {
        if (source === "env" && name === "NUL") continue;
        const h = await home();
        const env = { ...h.env, CLAUDE_PROJECT_DIR: h.project, CLAUDE_CONFIG_DIR: aiFixtures };
        let msg;
        if (source === "env") {
          env.EMISSIONS_TRACKER_TOKEN = bad(ch);
          env.EMISSIONS_TRACKER_ENDPOINT = c.base;
          msg = ENV_MSG;
        } else {
          await writeFile(h.config, JSON.stringify({ endpoint: c.base, token: bad(ch) }));
          await writeFile(join(h.project, "emissions-tracker.json"), JSON.stringify({ collector: { endpoint: c.base } }));
          msg = `The token in ${h.config} has a line break or another control character, so it was not sent. Run \`emissions-tracker setup\` again with the right token.`;
        }
        const r = await run(["hook", "--always", "--tools", "claude"], env, JSON.stringify({ session_id: "sess-0001-abcd" }));
        const label = `${source} ${name}`;
        assert.equal(r.code, 0, label);
        assert.ok(r.out.includes(`Could not send to the collector (${msg}). Writing the AI use file instead.`), `${label}: ${r.out}`);
        noToken(r, label);
        assert.deepEqual(await readdir(join(h.project, "data", "ai-use", "requests")), ["cloud-sess0001abcd.jsonl"], label);
      }
    }
    assert.deepEqual(c.seen, [], "the collector got no request");
  } finally {
    await c.close();
  }
});

test("setup refuses the token from the flag, the environment and the prompt, with or without the check, and changes nothing", async () => {
  const c = await collector();
  try {
    const cases = [];
    for (const name of ["SOH", "DEL", "NEL", "LF", "TAB"]) {
      cases.push(["flag", name, ["--token", bad(CHARS[name])], {}, null]);
      cases.push(["env", name, [], { EMISSIONS_TRACKER_TOKEN: bad(CHARS[name]) }, null]);
    }
    for (const name of ["SOH", "DEL", "NEL"]) cases.push(["prompt", name, [], {}, `${bad(CHARS[name])}\n`]);
    cases.push(["flag, no check", "SOH", ["--token", bad("\u0001"), "--no-check"], {}, null]);
    cases.push(["flag, no check", "DEL", ["--token", bad("\u007f"), "--no-check"], {}, null]);
    for (const [how, name, extra, extraEnv, input] of cases) {
      const h = await home();
      const r = await run(["setup", "--endpoint", c.base, "--match", "x", ...extra], { ...h.env, ...extraEnv }, input ?? "");
      const label = `${how} ${name}`;
      assert.equal(r.code, 1, `${label}: ${r.out}${r.err}`);
      assert.equal(r.err, `${SETUP_MSG}\n`, label);
      noToken(r, label);
      assert.equal(await exists(h.config), false, `${label}: config.json written`);
      assert.equal(await exists(join(h.env.CLAUDE_CONFIG_DIR, "settings.json")), false, `${label}: settings.json written`);
    }
    const h = await home();
    const r = await run(["setup", "--endpoint", c.base, "--match", "x", "--token", "--no-check"], h.env, "");
    assert.equal(r.code, 1, `${r.out}${r.err}`);
    assert.equal(r.err, "--token needs a value. Give --token <token>, or set EMISSIONS_TRACKER_TOKEN. Give a token that starts with -- as --token=<token>, in EMISSIONS_TRACKER_TOKEN or at the prompt.\n");
    assert.equal(await exists(h.config), false, "config.json written");
    // A token that starts with -- after a bare --token is not read as an option, so no message shows it.
    const dashed = await run(["setup", "--endpoint", c.base, "--match", "x", "--token", "--Zq9-dashed-token", "--no-check"], h.env, "");
    assert.equal(dashed.code, 1, `${dashed.out}${dashed.err}`);
    assert.equal(dashed.err, r.err);
    assert.ok(!`${dashed.out}${dashed.err}`.includes("Zq9"), "the token is not shown");
    assert.equal(await exists(h.config), false, "config.json written");
    assert.deepEqual(c.seen, [], "the collector got no request");
  } finally {
    await c.close();
  }
});

test("serve and createCollector refuse the token", async () => {
  const h = await home();
  const r = await run(["serve", "--store", join(h.root, "store"), "--project", "*", "--port", "0"], { ...h.env, EMISSIONS_TRACKER_TOKEN: bad("\u0001") }, null, 5000);
  assert.equal(r.code, 1, `serve did not exit with 1: ${r.out}${r.err}`);
  assert.equal(r.err, `${SERVE_MSG}\n`);
  noToken(r, "serve");
  const store = { append: async () => 0 };
  for (const ch of Object.values(CHARS)) {
    assert.throws(() => createCollector({ token: bad(ch), store, project: "*" }), (e) => /^The collector token has a line break or another control character\./.test(e.message) && !e.message.includes("SECRET"));
  }
  assert.ok(createCollector({ token: "tok-ok", store, project: "*" }), "a good token is accepted");
  // The white space around the token is removed, so a client that sends the bare token is accepted.
  const padded = createCollector({ token: " tok-ok\n", store, project: "*" });
  const res = await padded.handle(new Request("http://localhost/v1/calls", { method: "POST", headers: { authorization: "Bearer tok-ok", "content-type": "application/json" }, body: '{"calls":[]}' }));
  assert.equal(res.status, 200);
});

test("a request error never shows Node's message", async () => {
  const h = await home();
  const dead = createServer();
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  const port = dead.address().port;
  await new Promise((r) => dead.close(r));
  let r = await run(["push", "--endpoint", `http://127.0.0.1:${port}/p`, "--match", "my-project"], { ...h.env, CLAUDE_CONFIG_DIR: aiFixtures, EMISSIONS_TRACKER_TOKEN: "tok-ok" });
  assert.equal(r.code, 1);
  assert.equal(r.err, `No answer from http://127.0.0.1:${port}/p/v1/calls (ECONNREFUSED). 0 records were sent before this.\n`);

  const c = await collector();
  try {
    r = await run(["push", "--endpoint", c.base, "--match", "my-project"], { ...h.env, CLAUDE_CONFIG_DIR: aiFixtures, EMISSIONS_TRACKER_TOKEN: "tok-SECRET€x" });
    assert.equal(r.code, 1);
    assert.equal(r.err, `The request to ${c.base}/v1/calls failed before an answer came. 0 records were sent before this.\n`);
    noToken(r, "push, euro sign");

    const row = { ...blankCall(), id: "x1", request_id: "r1", ts: "2026-03-01T00:00:00Z", model: "m1", tool: "claude-code", source: "claude-code", session: "s1", input: 1, output: 1 };
    const stateFile = join(h.root, "pushed.json");
    const found = new Map([["x1", row]]);
    for (const ch of ["\n", "\t"]) {
      await assert.rejects(
        pushCalls(found, { url: `${c.base}/v1/calls`, token: `tok-SECRET${ch}x`, stateFile }),
        (e) => !e.message.includes("SECRET") && /^The collector token has a line break or another control character, so it was not sent\./.test(e.message),
      );
    }
    const url = `${c.base}/v1/calls`;
    await assert.rejects(
      pushCalls(found, { url, token: "tok-ok", stateFile, fetchImpl: async () => { throw Object.assign(new Error("Bearer tok-SECRET"), { name: "TimeoutError", code: "TOKSECRET" }); } }),
      (e) => e.name === "TimeoutError" && !e.message.includes("SECRET"),
    );
    await assert.rejects(
      pushCalls(found, { url, token: "tok-ok", stateFile, fetchImpl: async () => { throw Object.assign(new Error("Bearer tok-SECRET"), { name: "AbortError" }); } }),
      (e) => e.name === "AbortError" && !e.message.includes("SECRET"),
    );
    await assert.rejects(
      pushCalls(found, { url, token: "tok-ok", stateFile, fetchImpl: async () => { throw Object.assign(new TypeError("Bearer tok-SECRET"), { cause: { code: "TOKSECRET" } }); } }),
      (e) => e.message === `The request to ${url} failed before an answer came. 0 records were sent before this.`,
    );

    r = await run(["setup", "--endpoint", c.base, "--match", "x", "--token", "tok-SECRET€x"], h.env, "");
    assert.equal(r.code, 1);
    assert.equal(r.err, `${c.base}/v1/logs gave no response. Nothing was changed.\n`);
    noToken(r, "setup, euro sign");
    assert.deepEqual(c.seen, [], "the collector got no request");
  } finally {
    await c.close();
  }
});

test("white space around a token is removed and the token works", async () => {
  const c = await collector();
  try {
    const a = await home();
    let r = await run(["push", "--endpoint", c.base, "--match", "my-project"], { ...a.env, CLAUDE_CONFIG_DIR: aiFixtures, EMISSIONS_TRACKER_TOKEN: "\ntok-ok\n" });
    assert.equal(r.code, 0, r.err);
    const b = await home();
    await writeFile(b.config, JSON.stringify({ endpoint: c.base, token: " tok-ok\n", match: "my-project" }));
    r = await run(["push"], { ...b.env, CLAUDE_CONFIG_DIR: aiFixtures });
    assert.equal(r.code, 0, r.err);
    assert.ok(c.seen.length >= 2 && c.seen.every((s) => s.auth === "Bearer tok-ok"), JSON.stringify(c.seen));
  } finally {
    await c.close();
  }
});
