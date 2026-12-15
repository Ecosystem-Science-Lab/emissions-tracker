// A collector address with a user name, a password, a query or a fragment (issues 56 and 57).
// The passwords and query secrets in these tests are made up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { blankCall } from "../src/ai/calls.mjs";
import { pushCalls } from "../src/ai/collect.mjs";
import { cli, homeEnv } from "./helpers.mjs";

const bin = fileURLToPath(new URL("../bin/emissions-tracker.mjs", import.meta.url));
const aiFixtures = fileURLToPath(new URL("fixtures/ai/", import.meta.url));
const PW = "pw-SECRET-9";
const QS = "q-SECRET-9";
const NO_USER_INFO = "Not a collector URL. A collector URL has no user name or password. Give the address without them, and give the collector token to setup with --token or in EMISSIONS_TRACKER_TOKEN.";
const STOP = "An earlier version saved the collector address in a form that setup no longer writes. Run `emissions-tracker setup --remove` first, then run setup again. Nothing was changed.";

const run = (args, env, input = null) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, ...env }, stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    if (input !== null) child.stdin.end(input);
    child.on("close", (code) => resolve({ code, out }));
  });
const setup = (args, env, input) => run(["setup", "--token", "tok-new", "--match", "x", ...args], env, input);

async function home() {
  const root = await mkdtemp(join(tmpdir(), "et-cred-"));
  const env = homeEnv(root);
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  await mkdir(env.CODEX_HOME, { recursive: true });
  await mkdir(join(root, ".gemini", "tmp"), { recursive: true });
  return { root, env, claude: join(env.CLAUDE_CONFIG_DIR, "settings.json"), gemini: join(root, ".gemini", "settings.json"), config: join(env.EMISSIONS_TRACKER_HOME, "config.json") };
}

/** Every file under `dir` as one text, with its name, so a test can look for a secret in settings, config and backup copies. */
async function everything(dir) {
  let all = "";
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    all += entry.isDirectory() ? await everything(path) : `\n== ${path}\n${await readFile(path, "utf8")}`;
  }
  return all;
}

async function install(h, { saved, claude, gemini, token = "tok-old" }) {
  if (saved !== null) {
    await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
    await writeFile(h.config, JSON.stringify({ endpoint: saved, token, match: "x" }));
  }
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_LOGS_EXPORTER: "otlp", OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: claude, OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer ${token}`, KEEP: "1" } }));
  await writeFile(h.gemini, JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: gemini, otlpHeaders: { Authorization: `Bearer ${token}` } } }));
}

const U = "http://user:" + PW + "@127.0.0.1:9/p";

test("setup --remove with no saved address: another service's address is shown without user name, password, query and fragment", async () => {
  const h = await home();
  await install(h, { saved: null, claude: `https://user:${PW}@other.example/v1/logs?api_key=${QS}`, gemini: `https://other.example/g?token=${QS}#frag` });
  const before = await everything(h.root);
  const r = await run(["setup", "--remove", "--tools", "claude,gemini"], h.env);
  assert.equal(r.code, 0, r.out);
  assert.ok(!r.out.includes("SECRET") && !r.out.includes("user:") && !r.out.includes("#frag") && !r.out.includes("api_key"), r.out);
  assert.match(r.out, /claude: left alone: .* sends telemetry to https:\/\/other\.example\/v1\/logs, /);
  assert.match(r.out, /gemini: left alone: .* sends telemetry to https:\/\/other\.example\/g, /);
  assert.ok(!r.out.includes("Run setup --remove --endpoint"), "no command for an address with a query or fragment");
  assert.equal(await everything(h.root), before, "no file changed and no backup copy was made");

  // A value with no scheme loses its user info too.
  await install(h, { saved: null, claude: `user:${PW}@other.example/v1/logs`, gemini: `https://other.example/g` });
  const bare = await run(["setup", "--remove", "--tools", "claude"], h.env);
  assert.ok(!bare.out.includes("SECRET") && !bare.out.includes("user:"), bare.out);
  assert.match(bare.out, /claude: left alone: .* sends telemetry to other\.example\/v1\/logs, /);

  // An address with user info only: no command, and no request to type the address again.
  await install(h, { saved: null, claude: `${U}/v1/logs`, gemini: U });
  const info = await run(["setup", "--remove", "--tools", "claude,gemini"], h.env);
  assert.equal(info.code, 0, info.out);
  assert.ok(!info.out.includes("SECRET") && !info.out.includes("user:"), info.out);
  assert.match(info.out, /claude: left alone: .* sends telemetry to http:\/\/127\.0\.0\.1:9\/p\/v1\/logs, and no collector address is saved\. The address has a user name or password, so it is not shown\. To remove it, edit the telemetry settings in that file/);
  assert.ok(!info.out.includes("--endpoint"), "no --endpoint advice");
  // The user can still remove it with the full address, as an earlier version wrote it.
  const gone = await run(["setup", "--remove", "--tools", "claude", "--endpoint", `${U}/v1/logs`], h.env);
  assert.equal(gone.code, 0, gone.out);
  assert.match(gone.out, /claude: removed/);
  assert.ok(!(await readFile(h.claude, "utf8")).includes("tok-old"));
});

test("setup: an address with a user name or password is refused, and nothing is sent or written", async () => {
  const h = await home();
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200).end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${server.address().port}/p`;
  const ok = await setup(["--endpoint", `http://${base}`, "--tools", "claude,gemini", "--no-check"], h.env);
  assert.equal(ok.code, 0, ok.out);
  const before = await everything(h.root);
  try {
    for (const [prefix, info] of [["http://", `user:${PW}@`], ["http://", "user@"], ["http://", `:${PW}@`], ["http://\\/", `user:${PW}@`], ["http://\\\\", `user:${PW}@`]]) {
      const address = `${prefix}${info}${base}`;
      for (const extra of [[], ["--no-check"], ["--no-check", "--force"]]) {
        const r = await setup(["--endpoint", address, "--tools", "claude,gemini", ...extra], h.env);
        const label = `${address} ${extra}`;
        assert.equal(r.code, 1, `${label}: ${r.out}`);
        assert.ok(r.out.includes(NO_USER_INFO), `${label}: ${r.out}`);
        assert.ok(!r.out.includes("SECRET") && !r.out.includes("tok-"), label);
        assert.equal(await everything(h.root), before, `${label}: a file changed or was added`);
      }
      // The same address as the answer to the question for the address.
      const fresh = await home();
      const asked = await run(["setup", "--match", "x", "--no-check", "--tools", "claude"], fresh.env, `${address}\nsecret-piped\n`);
      assert.equal(asked.code, 1, asked.out);
      assert.ok(asked.out.includes(NO_USER_INFO), asked.out);
      assert.ok(!asked.out.includes("SECRET") && !asked.out.includes("secret-piped"), asked.out);
      assert.ok(!(await everything(fresh.root)).includes("secret-piped"), "a token was written");
    }
    assert.deepEqual(seen, [], "no request was sent");
    // An @ in the path is not user info.
    const path = await setup(["--endpoint", `http://${base}/a@b`, "--tools", "claude", "--no-check", "--force"], h.env);
    assert.equal(path.code, 0, path.out);
    assert.ok((await readFile(h.claude, "utf8")).includes("/p/a@b/v1/logs"));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("an earlier install with user info: setup stops, removal clears every file, and setup works again", async () => {
  const h = await home();
  await install(h, { saved: U, claude: `${U}/v1/logs`, gemini: U });
  const before = await everything(h.root);
  for (const args of [["--no-check"], ["--endpoint", "http://127.0.0.1:9/p", "--no-check"]]) {
    const r = await setup(args, h.env);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(STOP), r.out);
    assert.ok(!r.out.includes("SECRET"), r.out);
    assert.equal(await everything(h.root), before, `${args}: a file changed`);
  }
  const removed = await run(["setup", "--remove"], h.env);
  assert.equal(removed.code, 0, removed.out);
  assert.match(removed.out, /claude: removed/);
  assert.match(removed.out, /gemini: removed/);
  assert.ok(!removed.out.includes("SECRET"), removed.out);
  const after = await everything(h.root);
  assert.ok(!after.includes(PW), "the password is in a file or a backup copy");
  assert.ok(!after.includes("tok-old"), "the old token is left");
  assert.ok(!JSON.parse(await readFile(h.config, "utf8")).removed_endpoint, "removed_endpoint is kept");
  assert.ok(after.includes("<removed>@127.0.0.1:9/p"), "a backup copy hides only the user info");
  assert.equal((await run(["setup", "--remove"], h.env)).code, 0);
  const again = await setup(["--endpoint", "http://127.0.0.1:9/p", "--no-check"], h.env);
  assert.equal(again.code, 0, again.out);
});

test("setup --remove deletes a removed_endpoint with user info that an earlier version kept, and keeps the rest of config.json", async () => {
  const h = await home();
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(h.config, JSON.stringify({ removed_endpoint: U, match: "x" }));
  const r = await run(["setup", "--remove"], h.env);
  assert.equal(r.code, 0, r.out);
  const config = JSON.parse(await readFile(h.config, "utf8"));
  assert.deepEqual(config, { match: "x" });
  assert.ok(!(await everything(h.root)).includes(PW));
});

/** A server that records each request. */
async function recorder(reply) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    req.resume();
    req.on("end", () => reply(req, res));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { seen, port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test("push and the hook refuse an address with user info without showing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "et-cred-push-"));
  const dir = join(root, "my-project");
  await mkdir(dir);
  const home = join(root, "home");
  await mkdir(home);
  const collector = await recorder((req, res) => res.writeHead(200).end('{"accepted":0}'));
  const withInfo = `http://user:${PW}@127.0.0.1:${collector.port}/p`;
  const shell = { ...homeEnv(join(root, "shell")), CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_HOME: home };
  const push = (args, env = shell) => cli(["push", "--match", "my-project", "--tools", "claude", ...args], { env, cwd: dir }).then(() => null, (err) => err.message);
  try {
    await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: withInfo, token: "tok-old", match: "x" }));
    for (const [label, args, env] of [["saved", [], shell], ["flag", ["--endpoint", withInfo], shell]]) {
      const message = await push(args, env);
      assert.ok(message?.includes(NO_USER_INFO), `${label}: ${message}`);
      assert.ok(!message.includes("SECRET"), label);
    }
    // Another address is chosen: the notice about the withheld token names the saved address without its user info.
    const other = await push([], { ...shell, EMISSIONS_TRACKER_ENDPOINT: `http://127.0.0.1:${collector.port}/q` });
    assert.match(other, /The saved token was not sent\. It is for http:\/\/127\.0\.0\.1:\d+\/p, and this command sends to /);
    assert.ok(!other.includes("SECRET"), other);

    // The hook, run as in a cloud session, with the address in the environment.
    const env = { ...shell, CLAUDE_CODE_REMOTE: "true", CLAUDE_PROJECT_DIR: dir, EMISSIONS_TRACKER_ENDPOINT: withInfo };
    const { out } = await cli(["hook", "--always", "--tools", "claude"], { env, cwd: dir, stdin: Readable.from([JSON.stringify({ session_id: "sess-0001-abcd" })]) });
    const text = out.join("\n");
    assert.match(text, /Could not send to the collector \(/);
    assert.ok(!text.includes("SECRET"), text);
    assert.deepEqual(collector.seen, [], "no request was sent");
  } finally {
    await collector.close();
  }
});

test("a redirect error shows the new address without user info, query or fragment", async () => {
  const target = await recorder((req, res) => res.writeHead(200).end("{}"));
  const redirecting = await recorder((req, res) => res.writeHead(307, { location: `http://user:${PW}@127.0.0.1:${target.port}/x?token=${QS}#f` }).end());
  const stateFile = join(await mkdtemp(join(tmpdir(), "et-cred-redirect-")), "pushed.json");
  const row = { ...blankCall(), id: "x1", request_id: "r1", ts: "2026-03-01T00:00:00Z", model: "m1", tool: "claude-code", source: "claude-code", session: "s1", input: 1, output: 1 };
  try {
    const message = await pushCalls(new Map([["x1", row]]), { url: `http://127.0.0.1:${redirecting.port}/v1/calls`, token: "t", stateFile }).then(() => "", (err) => err.message);
    assert.match(message, new RegExp(`answered with a redirect \\(307\\) to http://127\\.0\\.0\\.1:${target.port}/x\\. Nothing more was sent`));
    assert.ok(!message.includes("SECRET") && !message.includes("user:") && !message.includes("token="), message);
    assert.equal(redirecting.seen.length, 1);
    assert.deepEqual(target.seen, []);
  } finally {
    await redirecting.close();
    await target.close();
  }
});

test("a redirect to an address that is not HTTP is shown as another address", async () => {
  const redirecting = await recorder((req, res) => res.writeHead(302, { location: `javascript:user:${PW}@x` }).end());
  const stateFile = join(await mkdtemp(join(tmpdir(), "et-cred-redirect-")), "pushed.json");
  const row = { ...blankCall(), id: "x1", request_id: "r1", ts: "2026-03-01T00:00:00Z", model: "m1", tool: "claude-code", source: "claude-code", session: "s1", input: 1, output: 1 };
  try {
    const message = await pushCalls(new Map([["x1", row]]), { url: `http://127.0.0.1:${redirecting.port}/v1/calls`, token: "t", stateFile }).then(() => "", (err) => err.message);
    assert.match(message, /answered with a redirect \(302\) to another address\./);
    assert.ok(!message.includes("SECRET"), message);
  } finally {
    await redirecting.close();
  }
});
