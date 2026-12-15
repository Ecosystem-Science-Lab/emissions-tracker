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

const run = (args, env, input = null, cwd = undefined) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: { PATH: process.env.PATH, ...env }, stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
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
  assert.match(bare.out, /claude: left alone: .* sends telemetry to an address that this message does not show, /);
  assert.ok(!bare.out.includes("--endpoint"), bare.out);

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
  assert.ok(after.includes('"http://127.0.0.1:9/p/v1/logs"'), "a backup copy has the address without user info");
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

const NO_SECRET = (text, label) => {
  for (const bad of ["SECRET", "p@w", "tok-"]) assert.ok(!text.includes(bad), `${label}: the output has ${bad}: ${text}`);
};

/** A project folder with the Claude Code fixtures, for push and the hook. */
async function pushProject() {
  const root = await mkdtemp(join(tmpdir(), "et-cred-push-"));
  const dir = join(root, "my-project");
  await mkdir(dir);
  const home = join(root, "home");
  await mkdir(home);
  const shell = { ...homeEnv(join(root, "shell")), CLAUDE_CONFIG_DIR: aiFixtures, CODEX_HOME: join(root, "none"), EMISSIONS_TRACKER_HOME: home };
  return { root, dir, home, shell };
}

test("push and the hook refuse an address with user info without showing it, in either stream", async () => {
  const { dir, home, shell } = await pushProject();
  const collector = await recorder((req, res) => res.writeHead(200).end('{"accepted":0}'));
  const withInfo = `http://user:${PW}@127.0.0.1:${collector.port}/p`;
  const push = (args, env = shell) => run(["push", "--match", "my-project", "--tools", "claude", ...args], env, null, dir);
  try {
    for (const saved of [withInfo, `https://\\/user:${PW}@127.0.0.1:${collector.port}/p`]) {
      await writeFile(join(home, "config.json"), JSON.stringify({ endpoint: saved, token: "tok-old", match: "x" }));
      for (const [label, args, env] of [["saved", [], shell], ["flag", ["--endpoint", saved], shell]]) {
        const r = await push(args, env);
        assert.equal(r.code, 1, r.out);
        assert.ok(r.out.includes(NO_USER_INFO), `${label}: ${r.out}`);
        NO_SECRET(r.out, label);
      }
      // Another address is chosen: the notice about the withheld token names the saved address without its user info.
      const other = await push([], { ...shell, EMISSIONS_TRACKER_ENDPOINT: `http://127.0.0.1:${collector.port}/q` });
      assert.equal(other.code, 1, other.out);
      assert.match(other.out, /The saved token was not sent\. It is for https?:\/\/127\.0\.0\.1:\d+\/p, and this command sends to /);
      NO_SECRET(other.out, "withheld");

      // The hook, run as in a cloud session, with the address in the environment.
      const env = { ...shell, CLAUDE_CODE_REMOTE: "true", CLAUDE_PROJECT_DIR: dir, EMISSIONS_TRACKER_ENDPOINT: saved };
      const hook = await run(["hook", "--always", "--tools", "claude"], env, JSON.stringify({ session_id: "sess-0001-abcd" }), dir);
      assert.equal(hook.code, 0, hook.out);
      assert.match(hook.out, /Could not send to the collector \(/);
      NO_SECRET(hook.out, "hook");
    }
    assert.deepEqual(collector.seen, [], "no request was sent");
  } finally {
    await collector.close();
  }
});

test("a redirect shown by push names the new address without user info, query or fragment", async () => {
  const { dir, shell } = await pushProject();
  const target = await recorder((req, res) => res.writeHead(200).end("{}"));
  let location = "";
  const redirecting = await recorder((req, res) => res.writeHead(307, { location }).end());
  try {
    for (const [value, shown] of [
      [`https://u:${PW}@h/p?t=${QS}`, "https://h/p"],
      [`//user:${PW}@h/x`, "http://h/x"],
      [`user:${PW}@h/x`, "another address"],
      [`http://127.0.0.1:${target.port}/ok?token=${QS}#f`, `http://127.0.0.1:${target.port}/ok`],
    ]) {
      location = value;
      const r = await run(["push", "--match", "my-project", "--tools", "claude", "--endpoint", `http://127.0.0.1:${redirecting.port}`], { ...shell, EMISSIONS_TRACKER_TOKEN: "t" }, null, dir);
      assert.equal(r.code, 1, r.out);
      assert.ok(r.out.includes(`answered with a redirect (307) to ${shown}. `), `${value}: ${r.out}`);
      NO_SECRET(r.out, value);
      assert.ok(!r.out.includes("token=") && !r.out.includes("#f"), r.out);
    }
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

test("setup refuses every spelling of user info that the URL parser reads, and changes nothing", async () => {
  const h = await home();
  const server = await recorder((req, res) => res.writeHead(200).end("{}"));
  const before = await everything(h.root);
  try {
    for (const address of [`https://\\/u:${PW}@h/p`, `https:\\\\u:${PW}@h/p`, `https:u:${PW}@h/p`, `HTTPS://u:${PW}@h/p`, `https://u:p@w-SECRET@h/p`]) {
      for (const extra of [[], ["--no-check"], ["--no-check", "--force"]]) {
        const r = await setup(["--endpoint", address, "--tools", "claude,gemini", ...extra], h.env);
        assert.equal(r.code, 1, `${address} ${extra}: ${r.out}`);
        assert.ok(r.out.includes(NO_USER_INFO), `${address}: ${r.out}`);
        NO_SECRET(r.out, address);
        assert.equal(await everything(h.root), before, `${address}: a file changed`);
      }
    }
    assert.deepEqual(server.seen, []);
  } finally {
    await server.close();
  }
});

test("an earlier install saved with a backslash address: setup stops, nothing shows the password, and removal clears it", async () => {
  const h = await home();
  const saved = `https://\\/user:${PW}@127.0.0.1:9/p`;
  await install(h, { saved, claude: `${saved}/v1/logs`, gemini: saved });
  const before = await everything(h.root);
  const stop = await setup(["--no-check"], h.env);
  assert.equal(stop.code, 1, stop.out);
  assert.ok(stop.out.includes(STOP), stop.out);
  NO_SECRET(stop.out, "setup");
  assert.equal(await everything(h.root), before);
  const removed = await run(["setup", "--remove"], h.env);
  assert.equal(removed.code, 0, removed.out);
  assert.match(removed.out, /claude: removed/);
  assert.match(removed.out, /gemini: removed/);
  NO_SECRET(removed.out, "removal");
  const after = await everything(h.root);
  NO_SECRET(after, "files");
  assert.ok(!JSON.parse(await readFile(h.config, "utf8")).removed_endpoint);
});

test("setup --remove shows no secret and no command for these values of another service", async () => {
  const h = await home();
  for (const value of [`//user:${PW}@host/path`, `https://u:p@w-SECRET@h/p/v1/logs`, `user:p@w-SECRET@host/x`, `https:\\\\u:${PW}@h/p`, `https://\\/u:${PW}@h/p`]) {
    await install(h, { saved: null, claude: value, gemini: "https://other.example/g" });
    const r = await run(["setup", "--remove", "--tools", "claude"], h.env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /claude: left alone: /, value);
    NO_SECRET(r.out, value);
    assert.ok(!r.out.includes("--endpoint"), `${value}: ${r.out}`);
  }
});

test("an @ in the path is not user info: setup saves it, and the printed command removes it", async () => {
  const h = await home();
  const server = await recorder((req, res) => res.writeHead(200).end("{}"));
  try {
    const ok = await setup(["--endpoint", `http://127.0.0.1:${server.port}/a@b`, "--no-check", "--tools", "claude"], h.env);
    assert.equal(ok.code, 0, ok.out);
    assert.equal(JSON.parse(await readFile(h.config, "utf8")).endpoint, `http://127.0.0.1:${server.port}/a@b`);
  } finally {
    await server.close();
  }
  const h2 = await home();
  await install(h2, { saved: null, claude: "http://h.example/a@b/v1/logs", gemini: "https://other.example/g" });
  const r = await run(["setup", "--remove", "--tools", "claude"], h2.env);
  const command = r.out.match(/Run setup --remove --endpoint (\S+) --tools claude to remove it/);
  assert.ok(command, r.out);
  assert.equal(command[1], "http://h.example/a@b/v1/logs");
  const removed = await run(["setup", "--remove", "--endpoint", command[1], "--tools", "claude"], h2.env);
  assert.match(removed.out, /claude: removed/);
  assert.ok(!(await readFile(h2.claude, "utf8")).includes("tok-old"));
});

test("--force over another service: backup copies drop its user info and query, and a note says so", async () => {
  const h = await home();
  const other = `https://u:${PW}@other.example/v1/logs?api_key=${QS}`;
  await install(h, { saved: null, claude: other, gemini: other });
  const server = await recorder((req, res) => res.writeHead(200).end("{}"));
  try {
    const r = await setup(["--endpoint", `http://127.0.0.1:${server.port}/p`, "--no-check", "--force", "--tools", "claude,gemini"], h.env);
    assert.equal(r.code, 0, r.out);
    NO_SECRET(r.out, "setup");
    assert.ok(r.out.includes("the user name, password, query and fragment of the earlier address are not in the backup copy"), r.out);
    const text = await everything(h.root);
    NO_SECRET(text.replace(/tok-[\w-]*/g, ""), "files and backups");
    assert.ok(text.includes("https://other.example/v1/logs"), "the backup keeps scheme, host and path");
  } finally {
    await server.close();
  }
});

test("a full removal keeps no address when the saved address has user info, and the next removal leaves another service alone", async () => {
  const h = await home();
  const clean = "http://127.0.0.1:9/c";
  await mkdir(h.env.EMISSIONS_TRACKER_HOME, { recursive: true });
  await writeFile(h.config, JSON.stringify({ endpoint: U, removed_endpoint: clean, token: "tok-old", match: "x" }));
  await writeFile(h.claude, JSON.stringify({ env: { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `${U}/v1/logs`, OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer tok-old" } }));
  await writeFile(h.gemini, JSON.stringify({ telemetry: { enabled: true, otlpEndpoint: clean, otlpHeaders: { Authorization: "Bearer other-token" } } }));
  const geminiBefore = await readFile(h.gemini, "utf8");
  const first = await run(["setup", "--remove"], h.env);
  assert.equal(first.code, 0, first.out);
  const config = JSON.parse(await readFile(h.config, "utf8"));
  assert.ok(!("endpoint" in config) && !("removed_endpoint" in config) && !("token" in config), JSON.stringify(config));
  const second = await run(["setup", "--remove"], h.env);
  assert.equal(second.code, 0, second.out);
  assert.equal(await readFile(h.gemini, "utf8"), geminiBefore, "another service's setting changed");
  NO_SECRET(await everything(h.root), "files");
});

test("a removal with another --endpoint leaves config.json alone when the saved address has user info", async () => {
  const h = await home();
  await install(h, { saved: U, claude: `${U}/v1/logs`, gemini: U });
  const configBefore = await readFile(h.config, "utf8");
  const first = await run(["setup", "--remove", "--endpoint", "http://127.0.0.1:9/other"], h.env);
  assert.equal(first.code, 0, first.out);
  assert.ok(first.out.includes("was not changed, because the saved address has a user name or password and --endpoint names another address. Run setup --remove with no --endpoint to remove the settings for the saved address."), first.out);
  NO_SECRET(first.out, "first");
  assert.equal(await readFile(h.config, "utf8"), configBefore);
  const second = await run(["setup", "--remove"], h.env);
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /claude: removed/);
  assert.ok(!(await everything(h.root)).includes("tok-old"));
});
