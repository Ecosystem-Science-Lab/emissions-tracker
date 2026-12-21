import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCollector, fileStore, memoryStore, startServer } from "../src/collector/index.mjs";
import { dedupeCalls } from "../src/index.mjs";

const fx = (name) => fileURLToPath(new URL(join("fixtures", "ai", name), import.meta.url));
const quiet = () => {};
const post = (path, body, { token = "secret", type = "application/json" } = {}) =>
  new Request(`https://collector.example.org/ai-use${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": type },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("collector: telemetry is stored once, with token, type and size checks", async () => {
  const store = memoryStore();
  const c = createCollector({ token: "secret", store, project: "my-project", log: quiet });
  const body = JSON.parse(await readFile(fx("otlp-claude-code-2.1.339.json"), "utf8"));
  const res = await c.handle(post("/v1/logs", body));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { partialSuccess: {} });
  await c.handle(post("/v1/logs", body));
  const rows = await store.read();
  assert.equal(rows.length, 1, "a repeated batch is stored once");
  assert.equal(rows[0].request_id, "req_fixture_0001");
  assert.equal((await c.handle(post("/v1/logs", body, { token: "wrong" }))).status, 401);
  assert.equal((await c.handle(post("/v1/logs", "x", { type: "application/x-protobuf" }))).status, 415);
  assert.equal((await c.handle(post("/v1/logs", "{not json"))).status, 400);
  assert.equal((await c.handle(post("/v1/metrics", {}))).status, 200);
  assert.equal((await createCollector({ token: "", store, project: "x", log: quiet }).handle(post("/v1/metrics", {}))).status, 503);
  assert.equal((await createCollector({ token: "secret", store: null, project: "x", log: quiet }).handle(post("/v1/traces", {}))).status, 503);
  assert.equal((await c.handle(post("/v1/other", {}))).status, 404);
  assert.equal((await createCollector({ token: "", store, project: "x", log: quiet }).handle(post("/v1/logs", {}))).status, 503);
});

test("collector: /v1/metrics and /v1/traces need the token, answer as /v1/logs does, and keep nothing", async () => {
  const lines = [];
  const dir = await mkdtemp(join(tmpdir(), "el-discard-"));
  const server = startServer({ port: 0, token: "secret", storeDir: dir, project: ["my-project"], log: (l) => lines.push(l) });
  await new Promise((r) => server.once("listening", r));
  const body = await readFile(fx("otlp-claude-code-2.1.339.json"), "utf8");
  const send = (path, auth) =>
    fetch(`http://127.0.0.1:${server.address().port}/ai-use${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
      body,
    });
  try {
    const refusedLogs = await send("/v1/logs", "Bearer wrong");
    assert.equal(refusedLogs.status, 401);
    const refusedText = await refusedLogs.text();
    assert.equal(refusedText, "");
    for (const path of ["/v1/metrics", "/v1/traces"]) {
      for (const auth of [undefined, "Bearer wrong"]) {
        const res = await send(path, auth);
        assert.equal(res.status, 401, `${path} with ${auth ?? "no token"}`);
        assert.equal(res.headers.get("content-type"), null);
        assert.equal(await res.text(), refusedText);
      }
      const ok = await send(path, "Bearer secret");
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { partialSuccess: {} });
    }
    const get = await fetch(`http://127.0.0.1:${server.address().port}/ai-use/v1/metrics`, { headers: { authorization: "Bearer secret" } });
    assert.equal(get.status, 405);
    assert.equal(await get.text(), "");
    assert.equal((await fileStore(dir).read()).length, 0, "nothing is stored from these paths");
    assert.deepEqual(lines.filter((l) => l.includes("secret") || l.includes("wrong")), [], "no token in the log");
  } finally {
    server.close();
  }
});

test("collector: pushed rows are cleaned before they are stored", async () => {
  const store = memoryStore();
  const c = createCollector({ token: "secret", store, project: "my-project", log: quiet });
  const row = { id: "codex-resp:r1", model: "gpt-5.4", tool: "codex", ts: "2026-12-09T10:00:00.000Z", session: "s", input: 3, output: 1, cwd: "/home/dev/x" };
  const res = await c.handle(post("/v1/calls", { calls: [row, { ...row, id: "bad", tool: "nope" }] }));
  assert.deepEqual(await res.json(), { received: 2, accepted: 1, stored: 1, refused: [1] });
  assert.equal((await store.read())[0].cwd, undefined);
  assert.equal((await c.handle(post("/v1/calls", { nope: 1 }))).status, 400);
});

test("collector: a re-sent row that differs only in collected_at is stored once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-resent-"));
  const row = { id: "claude-code-unlogged:s1", model: "claude-opus-4-1", tool: "claude-code", ts: "2026-12-09T10:00:00.000Z", session: "s1", input: 5, output: 2, unlogged: true, collected_at: "2026-12-09T11:00:00.000Z" };
  const send = async (c, r) => (await (await c.handle(post("/v1/calls", { calls: [r] }))).json()).stored;
  const c = createCollector({ token: "secret", store: fileStore(dir), project: "my-project", log: quiet });
  assert.equal(await send(c, row), 1);
  assert.equal(await send(c, { ...row, collected_at: "2026-12-09T12:00:00.000Z" }), 0, "a new collected_at alone is not a change");
  const changed = { ...row, input: 6, collected_at: "2026-12-09T13:00:00.000Z" };
  assert.equal(await send(c, changed), 1, "changed counts are stored");
  assert.equal((await fileStore(dir).read()).length, 2);
  const restarted = createCollector({ token: "secret", store: fileStore(dir), project: "my-project", log: quiet });
  assert.equal(await send(restarted, { ...changed, collected_at: "2026-12-09T14:00:00.000Z" }), 0, "the rule holds after a restart");
});

test("fileStore: appends survive a restart and repeated content is not written twice", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-store-"));
  const a = fileStore(dir);
  const row = { id: "x", model: "m", input: 1 };
  assert.equal(await a.append([row]), 1);
  assert.equal(await fileStore(dir).append([row]), 0);
  assert.equal(await fileStore(dir).append([{ ...row, input: 2 }]), 1, "changed counts are written");
  assert.equal((await a.read()).length, 2);
});

test("node server: receives telemetry and serves the public report", async () => {
  const store = await mkdtemp(join(tmpdir(), "el-srv-"));
  const server = startServer({ port: 0, token: "secret", storeDir: store, project: ["my-project"], report: { sources: [{ module: "ai-use", dir: null, liveStore: store }], baseDir: store }, log: quiet });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}/ai-use`;
  try {
    const body = await readFile(fx("otlp-claude-code-2.1.339.json"), "utf8");
    const res = await fetch(`${base}/v1/logs`, { method: "POST", headers: { authorization: "Bearer secret", "content-type": "application/json" }, body });
    assert.equal(res.status, 200);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    const report = await (await fetch(`${base}/report.json`)).json();
    assert.equal(report.info.ai_use.model_requests, 1);
    assert.equal(report.info.ai_use.tokens, 2 + 17995 + 13958 + 158);
    assert.ok("ai_use" in report.totals, "AI use is a source of the report");
    const html = await (await fetch(`${base}/report`)).text();
    assert.match(html, /<h1>Greenhouse Gas Emissions<\/h1>/);
    const big = await fetch(`${base}/v1/logs`, { method: "POST", headers: { authorization: "Bearer secret", "content-type": "application/json" }, body: "x".repeat(4 * 1024 * 1024 + 1) });
    assert.equal(big.status, 413);
  } finally {
    server.close();
  }
});

// Sends the bodies to a new server in the given order. Returns the report's AI use summary and the stored rows merged as the report merges them.
async function aiUseAfter(bodies, path = "/v1/logs") {
  const store = await mkdtemp(join(tmpdir(), "el-merge-"));
  const server = startServer({ port: 0, token: "secret", storeDir: store, project: ["my-project"], report: { sources: [{ module: "ai-use", dir: null, liveStore: store }], baseDir: store }, log: quiet });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}/ai-use`;
  try {
    for (const body of bodies) {
      const res = await fetch(`${base}${path}`, { method: "POST", headers: { authorization: "Bearer secret", "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(res.status, 200);
    }
    const use = (await (await fetch(`${base}/report.json`)).json()).info.ai_use;
    return { ...use, rows: dedupeCalls(await fileStore(store).read()) };
  } finally {
    server.close();
  }
}

// A copy of a fixture with one attribute removed or set in every log record.
function withAttr(body, key, value) {
  const copy = JSON.parse(JSON.stringify(body));
  for (const rl of copy.resourceLogs) for (const sl of rl.scopeLogs) for (const rec of sl.logRecords) {
    rec.attributes = rec.attributes.filter((a) => a.key !== key);
    if (value !== undefined) rec.attributes.push({ key, value: { intValue: value } });
  }
  return copy;
}

test("collector: Gemini CLI and Codex telemetry sent first without the cache count and then complete counts the request once", async () => {
  const gemini = JSON.parse(await readFile(fx("otlp-gemini-cli-0.73.0.json"), "utf8"));
  const codex = JSON.parse(await readFile(fx("otlp-codex-0.175.0.json"), "utf8"));
  const cases = [
    [gemini, "cached_content_token_count", 2001 + 3000 + 100, [2001, 3000]],
    [codex, "cached_token_count", 3003 + 6000 + 300, [3003, 6000]],
  ];
  for (const [full, key, tokens, split] of cases) {
    const partial = withAttr(full, key);
    for (const order of [[partial, full], [full, partial]]) {
      const use = await aiUseAfter(order);
      assert.equal(use.model_requests, 1);
      assert.equal(use.tokens, tokens, `${key}: the prompt is counted once`);
      assert.deepEqual([use.rows.length, use.rows[0].input, use.rows[0].cache_read], [1, ...split], `${key}: the cached tokens are cache reads`);
    }
  }
});

test("collector: a version with more output and no cache count and a complete version with less output give the larger output and the complete prompt", async () => {
  const full = JSON.parse(await readFile(fx("otlp-gemini-cli-0.73.0.json"), "utf8"));
  // The total stays 5101, so both versions have one key. Output is 390 + 60 thinking = 450 here and 440 + 60 = 500 there.
  const complete = withAttr(full, "output_token_count", 390);
  const partial = withAttr(withAttr(full, "output_token_count", 440), "cached_content_token_count");
  for (const order of [[partial, complete], [complete, partial]]) {
    const use = await aiUseAfter(order);
    assert.equal(use.model_requests, 1);
    assert.equal(use.tokens, 2001 + 3000 + 500);
  }
});

test("collector: two Claude Code copies of one request, each without a different cache count, give the whole prompt", async () => {
  const full = JSON.parse(await readFile(fx("otlp-claude-code-2.1.339.json"), "utf8"));
  const noReads = withAttr(full, "cache_read_tokens");
  const noWrites = ["cache_creation_tokens", "cache_creation_5m_tokens", "cache_creation_1h_tokens"].reduce((b, k) => withAttr(b, k), full);
  for (const order of [[noReads, noWrites], [noWrites, noReads]]) {
    const use = await aiUseAfter(order);
    assert.equal(use.tokens, 2 + 17995 + 13958 + 158);
    const r = use.rows[0];
    assert.deepEqual([use.rows.length, r.input, r.cache_write, r.cache_write_1h, r.cache_read], [1, 2, 17995, 17995, 13958]);
  }
});

test("collector: two Codex copies of one request, each without a different cache count, give one split in either order", async () => {
  const fixture = JSON.parse(await readFile(fx("otlp-codex-0.175.0.json"), "utf8"));
  // 9003 prompt tokens: 3003 fresh, 3000 cache writes, 3000 cache reads. The total stays 9303, so both copies have one key.
  const full = withAttr(withAttr(fixture, "cached_token_count", 3000), "cache_write_token_count", 3000);
  const noReads = withAttr(full, "cached_token_count");
  const noWrites = withAttr(full, "cache_write_token_count");
  const kwh = (await aiUseAfter([full])).kwh;
  for (const order of [[noReads, noWrites], [noWrites, noReads]]) {
    const use = await aiUseAfter(order);
    assert.equal(use.tokens, 9303);
    const r = use.rows[0];
    assert.deepEqual([use.rows.length, r.input, r.cache_write, r.cache_read], [1, 3003, 3000, 3000]);
    assert.deepEqual(use.kwh, kwh, "the energy of the complete record");
  }
});

test("collector: two pushed versions of one request count its prompt once and keep the 1-hour cache writes", async () => {
  const base = { id: "codex-resp:r1", model: "gpt-5.4", tool: "codex", ts: "2026-12-09T10:00:00.000Z", session: "s1" };
  // Without the cache-read count, input still has the 15000 cached tokens. Output 100 was written while streaming.
  const partial = { ...base, input: 20000, cache_read: 0, output: 100 };
  const complete = { ...base, input: 5000, cache_read: 15000, output: 450 };
  const claude = { id: "req_1", request_id: "req_1", model: "claude-opus-5-5", tool: "claude-code", ts: base.ts, session: "s2", input: 2, cache_write: 17995, cache_read: 13958, output: 158 };
  const no1h = { ...claude, cache_write_1h: 0 };
  const with1h = { ...claude, cache_write_1h: 17995 };
  for (const order of [[partial, complete, no1h, with1h], [with1h, no1h, complete, partial]]) {
    const use = await aiUseAfter(order.map((r) => ({ calls: [r] })), "/v1/calls");
    assert.equal(use.tokens, 20450 + 2 + 17995 + 13958 + 158);
    const [c, k] = ["codex-resp:r1", "req_1"].map((id) => use.rows.find((r) => r.id === id));
    assert.deepEqual([use.rows.length, c.input, c.cache_read, c.output], [2, 5000, 15000, 450]);
    assert.equal(k.cache_write_1h, 17995);
  }
});

test("collector: pushed Claude Code copies with equal prompt totals keep fresh input, and Codex copies that disagree on the cache type count the prompt once", async () => {
  const ts = "2026-12-09T10:00:00.000Z";
  // Claude Code reports fresh input apart from the cache counts: 5000 fresh, 3000 cache writes, 3000 cache reads.
  const claude = { id: "req_2", request_id: "req_2", model: "claude-opus-5-5", tool: "claude-code", ts, session: "s2", input: 5000, output: 158 };
  const noReads = { ...claude, cache_write: 3000 };
  const noWrites = { ...claude, cache_read: 3000 };
  // A Codex prompt of 9003 tokens. The same 6000 cached tokens are writes in one copy and reads in the other.
  const codex = { id: "codex-resp:r2", model: "gpt-5.4", tool: "codex", ts, session: "s1", input: 3003, output: 300 };
  const asWrites = { ...codex, cache_write: 6000 };
  const asReads = { ...codex, cache_read: 6000 };
  const results = [];
  for (const order of [[noReads, noWrites, asWrites, asReads], [asReads, asWrites, noWrites, noReads]]) {
    const use = await aiUseAfter(order.map((r) => ({ calls: [r] })), "/v1/calls");
    assert.equal(use.tokens, 11158 + 9303);
    const k = use.rows.find((r) => r.id === "req_2");
    assert.deepEqual([use.rows.length, k.input, k.cache_write, k.cache_read], [2, 5000, 3000, 3000]);
    results.push(use.rows.find((r) => r.id === "codex-resp:r2"));
  }
  assert.deepEqual(results[0], results[1], "the Codex row is the same in both orders");
});

test("collector: three Gemini CLI versions of one request, without the cache and tool counts, without the tool count, and complete, count it once in every order", async () => {
  const full = withAttr(JSON.parse(await readFile(fx("otlp-gemini-cli-0.73.0.json"), "utf8")), "tool_token_count", 100);
  // 5001 input tokens of which 3000 cached, 100 tool tokens, 100 output tokens with thinking. The total stays 5101, so all three have one key.
  const noTool = withAttr(full, "tool_token_count");
  const neither = withAttr(noTool, "cached_content_token_count");
  const v = [neither, noTool, full];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const use = await aiUseAfter(order.map((i) => v[i]));
    assert.equal(use.tokens, 2001 + 100 + 3000 + 100, `order ${order}`);
    assert.deepEqual([use.rows.length, use.rows[0].input, use.rows[0].cache_read], [1, 2101, 3000], `order ${order}`);
  }
});

test("collector: a path of very many slashes is answered with 404 at once, before any token check", async () => {
  const c = createCollector({ token: "secret", store: memoryStore(), project: "my-project", log: quiet });
  const started = Date.now();
  const res = await c.handle(new Request(`http://x/${"/".repeat(200_000)}x`));
  assert.equal(res.status, 404);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test("collector: Antigravity telemetry is stored once per response, with tokens in the package convention", async () => {
  const body = JSON.parse(await readFile(fx("otlp-antigravity-1.6.1.json"), "utf8"));
  const dir = await mkdtemp(join(tmpdir(), "el-agy-store-"));
  const make = () => createCollector({ token: "secret", store: fileStore(dir), project: "my-project", log: quiet });
  assert.equal((await make().handle(post("/v1/logs", body))).status, 200);
  await make().handle(post("/v1/logs", body)); // the batch sent again, and the collector restarted
  const rows = await fileStore(dir).read();
  assert.equal(rows.length, 2, "one row for each response ID; the other agy events are ignored");
  const [one, two] = rows;
  assert.deepEqual([one.request_id, one.input, one.cache_read, one.cache_write, one.output, one.thinking], ["resp-fixture-0001", 15978, 0, 0, 2, 0]);
  assert.deepEqual([two.request_id, two.input, two.cache_read, two.cache_write, two.output, two.thinking], ["resp-fixture-0002", 4000, 15000, 1000, 450, 300]);
  assert.deepEqual([two.tool, two.session, two.model, two.ts], ["antigravity", "conv-fixture-0001", "gemini-4-carbon", "2026-12-20T17:03:36.989Z"]);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes("traj-fixture") && !text.includes("MODEL_PLACEHOLDER"), "no other attribute is stored");

  const attrs = (b) => b.resourceLogs[0].resource.attributes;
  const usage = (b) => b.resourceLogs[0].scopeLogs[0].logRecords.filter((r) => r.body.stringValue === "antigravity.gen_ai.usage");
  const stored = async (change) => {
    const copy = JSON.parse(JSON.stringify(body));
    change(copy);
    const store = memoryStore();
    await createCollector({ token: "secret", store, project: "my-project", log: quiet }).handle(post("/v1/logs", copy));
    return (await store.read()).length;
  };
  assert.equal(await stored((b) => (b.resourceLogs[0].resource.attributes = attrs(b).filter((a) => a.key !== "project"))), 0, "no project tag");
  assert.equal(await stored((b) => usage(b).forEach((r) => r.attributes.forEach((a) => (a.key = a.key.replace("gen_ai.usage.", "gen_ai.tokens."))))), 0, "renamed counts store nothing");
  assert.equal(await stored((b) => usage(b).forEach((r) => r.attributes.forEach((a) => a.key === "gen_ai.response.id" && (a.value.stringValue = "")))), 0, "no response ID");
  const set = (b, n, key, value) => usage(b)[n].attributes.forEach((a) => a.key === key && (a.value = value));
  const counts = ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.usage.cache_read.input_tokens", "gen_ai.usage.cache_creation.input_tokens", "antigravity.usage.thinking_output_tokens", "antigravity.usage.response_output_tokens"];
  for (const key of counts.slice(0, 5)) {
    assert.equal(await stored((b) => usage(b).forEach((r) => (r.attributes = r.attributes.filter((a) => a.key !== key)))), 0, `no ${key}: the record is left out`);
    assert.equal(await stored((b) => usage(b).forEach((r) => set(b, usage(b).indexOf(r), key, { intValue: "-1" }))), 0, `negative ${key}`);
  }
  assert.equal(await stored((b) => usage(b).forEach((r) => ((r.timeUnixNano = "0"), (r.observedTimeUnixNano = "0")))), 0, "no valid time");
  assert.equal(await stored((b) => usage(b).forEach((r) => (r.attributes = r.attributes.filter((a) => a.key !== "gen_ai.usage.response_output_tokens" && a.key !== "antigravity.usage.response_output_tokens")))), 2, "the response output count is optional");

  // A record without its cache read count is left out, then the complete record arrives (an agy
  // retry or a collector restart): the row has the right counts, with no count doubled.
  const incomplete = JSON.parse(JSON.stringify(body));
  usage(incomplete)[1].attributes = usage(incomplete)[1].attributes.filter((a) => a.key !== "gen_ai.usage.cache_read.input_tokens");
  const seq = fileStore(await mkdtemp(join(tmpdir(), "el-agy-seq-")));
  const feed = async (b) => createCollector({ token: "secret", store: seq, project: "my-project", log: quiet }).handle(post("/v1/logs", b));
  await feed(incomplete);
  assert.deepEqual((await seq.read()).map((r) => r.request_id), ["resp-fixture-0001"], "the incomplete record is not stored");
  await feed(body);
  const after = await seq.read();
  assert.equal(after.length, 2);
  assert.deepEqual([after[1].input, after[1].cache_read, after[1].cache_write, after[1].output], [4000, 15000, 1000, 450]);

  // Two response IDs with equal values in every raw count are two requests.
  assert.equal(await stored((b) => {
    for (const key of counts) set(b, 1, key, usage(b)[0].attributes.find((a) => a.key === key).value);
    set(b, 1, "gen_ai.response.id", { stringValue: "resp-fixture-0003" });
  }), 2, "two response IDs with the same counts are two requests");
});
