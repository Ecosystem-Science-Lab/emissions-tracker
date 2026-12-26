import assert from "node:assert/strict";
import { test } from "node:test";
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cli, homeEnv, withEnv } from "./helpers.mjs";
import { blankCall, cleanPushedCall, dedupeCalls, toolOf } from "../src/ai/calls.mjs";
import { fileStore, startServer } from "../src/collector/index.mjs";
import { otlpToCalls } from "../src/ai/otlp.mjs";
import { callEstimate, classify, summarize } from "../src/ai/energy.mjs";
import { collectCalls, unloggedCalls } from "../src/ai/readers/claude-code.mjs";
import { collectCodex, parseRollout } from "../src/ai/readers/codex.mjs";
import { collectGemini } from "../src/ai/readers/gemini-cli.mjs";
import { collectAntigravity, runStatusline, usageLine } from "../src/ai/readers/antigravity.mjs";
import { gather, pushCalls, writeRecords } from "../src/ai/collect.mjs";
import { loadAiFactors } from "../src/ai/factors.mjs";
import { parseArgs } from "../bin/emissions-tracker.mjs";

const fx = (...p) => fileURLToPath(new URL(join("fixtures", "ai", ...p), import.meta.url));
const projects = fx("projects");
const factors = await loadAiFactors();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const match = /my-project/i;

async function runCollector(projectsDir, dir) {
  const { found } = await gather({ match, tools: ["claude"], paths: { claudeProjects: projectsDir } });
  const { added, file } = await writeRecords(found, { dir, label: "test" });
  const rows = (await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  return { added, file, rows, summary: summarize(dedupeCalls(rows), factors) };
}

test("Claude Code: each model call is counted once, subagents included, other projects excluded", async () => {
  const { calls } = await collectCalls(projects, match);
  assert.deepEqual([...calls.keys()].sort(), ["msg_A", "msg_B", "msg_C"]);
  const a = calls.get("msg_A"); // logged as four lines that repeat the same usage
  assert.deepEqual([a.input, a.cache_write, a.cache_write_1h, a.cache_read, a.output, a.web_search], [1000, 2000, 2000, 100000, 500, 1]);
  assert.equal(calls.get("msg_C").agent, "agent1");
});

test("Claude Code: tokens in the session total that are missing from the logs are recovered", async () => {
  const { calls } = await collectCalls(projects, match);
  const gaps = await unloggedCalls(projects, match, calls);
  // Opus matches its logged call. Haiku is short by 300 input and 40 output tokens.
  assert.equal(gaps.length, 1);
  assert.deepEqual([gaps[0].model, gaps[0].input, gaps[0].output, gaps[0].cache_read, gaps[0].unlogged], ["claude-haiku-5-5", 300, 40, 0, true]);
});

test("energy: each model name takes the class that the dataset or the factor file gives it", async () => {
  const cls = (m) => classify(m, factors).class;
  assert.deepEqual(
    ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "us.anthropic.claude-sonnet-4-5-20250929-v1:0", "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5.6-terra", "gemini-3.1-pro-preview", "gemini-3-flash-preview", "gemini-4-carbon", "Gemini 4 Argon (Medium)", "Gemini 4 Neon", "Gemini 3.6 Flash"].map(cls),
    ["frontier", "frontier", "mid", "small", "mid", "frontier", "frontier", "small", "frontier", "small", "mid", "small", "frontier", "frontier", "mid", "small"],
  );
  // The longest text before the first * decides: "gpt-5*-mini" is used before "gpt-5".
  assert.equal(classify("gpt-5.4-mini", factors).pattern, "gpt-5*-mini");
  // A name that no pattern matches, and an image model, take the highest class and are reported.
  assert.deepEqual([classify("unknown-model", factors).class, classify("unknown-model", factors).placed], ["frontier", false]);
  assert.equal(classify("gemini-2.5-flash-image", factors).placed, false);
  // An audio model whose name starts like a text model: the out-of-scope pattern wins over the longer "gpt-4o-mini".
  assert.deepEqual([classify("gpt-4o-mini-transcribe", factors).class, classify("gpt-4o-mini-transcribe", factors).placed], ["frontier", false]);
  assert.equal(classify("gpt-4o-mini", factors).class, "small");
  // Order: the settings' modelClasses, then out-of-scope patterns, then the factor file's model_classes, then the dataset patterns.
  assert.deepEqual([classify("gemini-4-neon-tts", factors).class, classify("gemini-4-neon-tts", factors).placed], ["frontier", false]);
  assert.equal(classify("gemini-4-neon", factors).class, "mid");
  assert.deepEqual([classify("gemini-4-neon-tts", await loadAiFactors(null, [{ match: "^gemini-4-neon-tts", class: "small" }])).class], ["small"]);
});

test("energy: one request matches a hand calculation", () => {
  const e = callEstimate({ model: "claude-opus-5-5", input: 1000, cache_write: 2000, cache_read: 100000, output: 500 }, factors);
  // Effective tokens: (500 output + 0.30 x 3,000 input and cache write + W x 100,000 cache read) / 1.339
  // W of the frontier class for a reply of 500 tokens: low 0.0004, central 0.0023 + 0.000026 x 500 = 0.0153, high 0.011 + 0.000125 x 500 = 0.0735
  near(e.effective_tokens.low, (1400 + 0.0004 * 100000) / 1.339);
  near(e.effective_tokens.central, (1400 + 0.0153 * 100000) / 1.339);
  near(e.effective_tokens.high, (1400 + 0.0735 * 100000) / 1.339);
  // Frontier class: 0.87767 kWh per million effective tokens; world grid 0.4832 kg CO2e per kWh
  const eff = 2930 / 1.339 / 1e6;
  near(e.kwh.central, eff * 0.87767);
  near(e.parts.electricity, eff * 0.87767 * 0.4832);
  near(e.parts.hardware, eff * 0.0128425);
  near(e.parts.construction, eff * 0.00560246);
  // Training is charged on all 103,500 tokens.
  near(e.parts.training, 0.1035 * 0.0128445);
  near(e.kg_co2e.central, eff * (0.87767 * 0.4832 + 0.0128425 + 0.00560246) + 0.1035 * 0.0128445);
  // Low: the measured model with the lowest footprint. High: the conservative high case.
  near(e.kg_co2e.low, (1440 / 1.339 / 1e6) * (0.291163 * 0.4832 + 0.00513659 + 0.00185859) + 0.1035 * 0.0128445);
  near(e.kg_co2e.high, (8750 / 1.339 / 1e6) * (1.45002 * 0.4832 + 0.0160531 + 0.0076601) + 0.1035 * 0.0128445);
  // The example of docs/method-ai.md: 100 output tokens of a frontier model are 0.034 g CO2e.
  near(Math.round(callEstimate({ model: "claude-opus-5-5", output: 100 }, factors).kg_co2e.central * 1e6), 34);
  // The printed factors of Llopis-Garcia (2026), Table 6: kg CO2e per million tokens at 85% input.
  const perMillion = (model) => Math.round(callEstimate({ model, input: 850000, output: 150000 }, factors).kg_co2e.central * 1e4) / 1e4;
  assert.deepEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"].map(perMillion), [0.0115, 0.0388, 0.1467]);
});

test("energy: the summary groups by UTC day, month and class, and its parts add up", async () => {
  const { calls } = await collectCalls(projects, match);
  const s = summarize(calls.values(), factors);
  assert.deepEqual(Object.keys(s.by_day), ["2026-11-30", "2026-12-01"]);
  assert.deepEqual(Object.keys(s.by_month), ["2026-11", "2026-12"]);
  assert.deepEqual(Object.keys(s.by_class), ["frontier", "mid", "small"]);
  assert.equal(s.total.calls, 3);
  assert.equal(s.total.tokens, 103500 + 50210 + 6000);
  // Opus 2,930, Sonnet 200 + 3 + (0.011 + 0.000125 x 200) x 50,000 = 2,003 and Haiku 1,000 + 1,500 weighted tokens, each divided by 1.339
  const kwh = (2930 * 0.87767 + 2003 * 0.235694 + 2500 * 0.0719732) / 1.339 / 1e6;
  near(s.total.kwh.central, kwh);
  near(s.total.kg_co2e_parts.electricity, kwh * 0.4832);
  near(s.total.kg_co2e.central, Object.values(s.total.kg_co2e_parts).reduce((a, b) => a + b, 0));
  assert.deepEqual([s.grid_id, s.grid_kg_co2e_per_kwh, s.unplaced_models], ["WORLD", 0.4832, []]);
  assert.ok(s.total.kwh.low < s.total.kwh.central && s.total.kwh.central < s.total.kwh.high);
});

test("AI use file: a second run adds nothing, and no working directory is stored", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-"));
  const first = await runCollector(projects, dir);
  const second = await runCollector(projects, dir);
  assert.equal(first.added, 4); // three logged calls and one shortfall record
  assert.equal(second.added, 0);
  assert.deepEqual(second.summary.total, first.summary.total);
  assert.ok(!(await readFile(first.file, "utf8")).includes("/home/dev"));
});

test("AI use file: a shortfall is recomputed on each run, not kept at its largest", async () => {
  const work = await mkdtemp(join(tmpdir(), "el-short-"));
  const proj = join(work, "projects");
  await cp(projects, proj, { recursive: true });
  const dir = join(work, "data");
  const first = await runCollector(proj, dir);
  const gap = first.rows.find((r) => r.unlogged);
  assert.ok(gap, "the fixture has a shortfall");
  // The call behind the shortfall is logged later.
  const file = join(proj, "-home-dev-code-my-project", "sess1.jsonl");
  const line = {
    type: "assistant", requestId: "req_late", timestamp: "2026-11-30T23:59:59.000Z", sessionId: gap.session, cwd: "/home/dev/code/my-project",
    message: { id: "msg_late", model: gap.model, usage: { input_tokens: gap.input, cache_creation_input_tokens: gap.cache_write, cache_read_input_tokens: gap.cache_read, output_tokens: gap.output } },
  };
  await writeFile(file, (await readFile(file, "utf8")) + JSON.stringify(line) + "\n");
  const second = await runCollector(proj, dir);
  assert.equal(second.rows.filter((r) => r.unlogged).length, 0, "the old shortfall row is gone");
  assert.equal(second.summary.total.tokens, first.summary.total.tokens, "the same tokens, now counted once");
});

/* ---------- Telemetry ---------- */

const attr = (key, v) => ({ key, value: typeof v === "number" ? { intValue: String(v) } : { stringValue: v } });
const record = (attrs) => ({ timeUnixNano: "1796660000000000000", attributes: Object.entries(attrs).map(([k, v]) => attr(k, v)) });
const otlp = (resource, records) => ({
  resourceLogs: [{ resource: { attributes: Object.entries(resource).map(([k, v]) => attr(k, v)) }, scopeLogs: [{ logRecords: records }] }],
});
const apiRequest = {
  "event.name": "api_request", "event.timestamp": "2026-12-02T10:00:00.000Z", model: "claude-opus-5-5",
  request_id: "req_A", "session.id": "sess1", input_tokens: 1000, output_tokens: 500, cache_read_tokens: 100000, cache_creation_tokens: 2000,
};
const P = { project: "my-project" };

test("telemetry: an event named like an Object.prototype member makes no call", () => {
  const names = ["constructor", "toString", "hasOwnProperty", "__proto__"];
  const body = otlp({ project: "my-project" }, names.map((n) => record({ ...apiRequest, "event.name": n })));
  const { calls } = otlpToCalls(body, P);
  assert.equal(calls.length, 0);
});

test("telemetry: tagged api_request events are kept, and nothing else", () => {
  const body = otlp({ project: "my-project" }, [
    record(apiRequest),
    record({ "event.name": "user_prompt", prompt: "secret text", prompt_length: 11 }),
    record({ ...apiRequest, request_id: "" }),
  ]);
  const { calls, skipped } = otlpToCalls(body, P);
  assert.equal(calls.length, 1);
  assert.equal(skipped, 1);
  assert.deepEqual([calls[0].request_id, calls[0].input, calls[0].cache_write, calls[0].cache_read, calls[0].output, calls[0].ts], ["req_A", 1000, 2000, 100000, 500, "2026-12-02T10:00:00.000Z"]);
  assert.ok(!JSON.stringify(calls).includes("secret"));
  assert.equal(otlpToCalls(otlp({ project: "other-project" }, [record(apiRequest)]), P).calls.length, 0);
  assert.equal(otlpToCalls(otlp({}, [record(apiRequest)]), P).calls.length, 0);
  assert.equal(otlpToCalls({ nonsense: true }, P).calls.length, 0);
});

test("telemetry: several project names, a repository attribute, or \"*\" can be accepted", () => {
  const body = (res) => otlp(res, [record(apiRequest)]);
  assert.equal(otlpToCalls(body({ project: "b" }), { project: ["a", "b"] }).calls.length, 1);
  assert.equal(otlpToCalls(body({ "vcs.repository.url.full": "https://example.org/lab/my-project.git" }), P).calls.length, 1);
  assert.equal(otlpToCalls(body({}), { project: "*" }).calls.length, 1);
  assert.equal(otlpToCalls(body({ team: "my-project" }), { project: "my-project", attribute: "team" }).calls.length, 1);
  assert.throws(() => otlpToCalls(body({}), { project: "" }), /needs a project name/);
});

test("telemetry: a request seen in the logs and in telemetry is counted once", async () => {
  const { calls } = await collectCalls(projects, match);
  const logged = [...calls.values()].map((c) => ({ ...c, source: "claude-code" }));
  const gaps = (await unloggedCalls(projects, match, calls)).map((c) => ({ ...c, source: "claude-code" }));
  // Telemetry for req_A (msg_A, the session's first call) arrives half a second after its log line.
  const fromStart = { ...apiRequest, "event.timestamp": "2026-11-30T23:59:58.500Z" };
  const live = otlpToCalls(otlp(P, [record(fromStart)]), P).calls;
  const merged = dedupeCalls([...logged, ...gaps, ...live]);
  // req_A is counted once. The shortfall record is dropped because telemetry covers the whole session.
  assert.deepEqual(merged.map((c) => c.id).sort(), ["msg_A", "msg_B", "msg_C"]);
  assert.equal(summarize(merged, factors).total.tokens, 103500 + 50210 + 6000);
  assert.equal(dedupeCalls([...logged, ...gaps]).length, 4, "without telemetry the shortfall record stays");
  const late = otlpToCalls(otlp(P, [record({ ...apiRequest, request_id: "req_late" })]), P).calls;
  assert.ok(dedupeCalls([...logged, ...gaps, ...late]).some((c) => c.unlogged), "telemetry that joined later keeps the shortfall");
});

test("telemetry: a payload captured from Claude Code 2.1.339 is read correctly", async () => {
  const body = JSON.parse(await readFile(fx("otlp-claude-code-2.1.339.json"), "utf8"));
  const { calls, skipped } = otlpToCalls(body, P);
  assert.equal(skipped, 0);
  assert.equal(calls.length, 1, "only the api_request event is kept");
  const [c] = calls;
  assert.equal(c.request_id, "req_fixture_0001");
  assert.equal(c.model, "claude-haiku-5-5");
  assert.deepEqual([c.input, c.cache_write, c.cache_write_1h, c.cache_read, c.output], [2, 17995, 17995, 13958, 158]);
  assert.equal(c.ts, "2026-12-08T22:17:17.523Z");
  assert.ok(!JSON.stringify(calls).includes("REDACTED"), "no prompt or response field is stored");
});

test("telemetry: a bad timestamp in one record does not fail the batch", () => {
  const noTs = { ...apiRequest };
  delete noTs["event.timestamp"];
  const bad = [{ ...record(noTs), timeUnixNano: 1.796e18 }, { ...record({ ...noTs, request_id: "req_B" }), timeUnixNano: "" }, null, record({ ...noTs, request_id: "req_C" })];
  const { calls } = otlpToCalls(otlp(P, bad), P);
  assert.deepEqual(calls.map((c) => [c.request_id, c.ts]), [["req_A", null], ["req_B", null], ["req_C", "2026-12-07T16:13:20.000Z"]]);
});

test("Gemini CLI: telemetry (captured from 0.73.0) and the session file give the same request once", async () => {
  // 5,001 prompt tokens of which 3,000 cached, 40 output tokens and 60 thinking tokens.
  const body = JSON.parse(await readFile(fx("otlp-gemini-cli-0.73.0.json"), "utf8"));
  const { calls: live, skipped } = otlpToCalls(body, P);
  assert.equal(skipped, 0);
  assert.equal(live.length, 1, "the operation.details record with the same tokens is not counted");
  assert.deepEqual([live[0].tool, live[0].model, live[0].input, live[0].cache_read, live[0].output, live[0].thinking], ["gemini-cli", "gemini-2.5-flash", 2001, 3000, 100, 60]);
  const files = [...(await collectGemini(fx("gemini"), match)).calls.values()];
  assert.equal(files.length, 1);
  assert.deepEqual([files[0].session, files[0].input, files[0].cache_read, files[0].output], [live[0].session, 2001, 3000, 100]);
  assert.equal(dedupeCalls([...files, ...live]).length, 1);
  assert.equal((await collectGemini(fx("gemini"), /other-project/i)).calls.size, 0);
});

test("Gemini CLI: a record updated between two collect runs counts its prompt once", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-gemini-update-"));
  const env = homeEnv(root);
  const chats = join(root, ".gemini", "tmp", "my-project", "chats");
  await mkdir(chats, { recursive: true });
  await writeFile(join(root, ".gemini", "projects.json"), JSON.stringify({ projects: { "/home/dev/code/my-project": "my-project" } }));
  const file = join(chats, "session-2026-12-09T16-23-aaaa.jsonl");
  // Gemini CLI appends a record again with the same id when it updates it. The first copy has no cached count.
  const record = (tokens) => JSON.stringify({ id: "m1", timestamp: "2026-12-09T16:23:20.754Z", type: "gemini", content: "ok", tokens, model: "gemini-2.5-flash" }) + "\n";
  await writeFile(file, JSON.stringify({ sessionId: "s-aaaa", startTime: "2026-12-09T16:23:20.684Z", kind: "main" }) + "\n" + record({ input: 20000, output: 450, total: 20450 }));
  const config = join(root, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", dir: "use" }] }));
  const collect = () => cli(["collect", "--config", config, "--match", "my-project", "--tools", "gemini", "--dir", join(root, "use")], { env, cwd: root });
  await collect();
  await appendFile(file, record({ input: 20000, cached: 15000, output: 450, total: 20450 }));
  await collect();
  const { out } = await cli(["report", "--config", config, "--today", "2026-12-20", "--json", "-"], { env, cwd: root });
  const info = JSON.parse(out.join("\n")).info.ai_use;
  assert.deepEqual([info.model_requests, info.tokens], [1, 20450]);
  const [label] = await readdir(join(root, "use", "requests"));
  const rows = (await readFile(join(root, "use", "requests", label), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => [r.input, r.cache_read, r.output]), [[5000, 15000, 450]]);
});

test("Codex: a rollout with a copy of a response without its cache count, then the complete copy, counts the response once", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-codex-copy-"));
  const env = homeEnv(root);
  const day = join("sessions", "2026", "12", "09");
  const [name] = await readdir(fx("codex", day));
  const lines = (await readFile(fx("codex", day, name), "utf8")).split("\n");
  const i = lines.findIndex((l) => l.includes('"token_usage_record"'));
  const partial = JSON.parse(lines[i]);
  delete partial.payload.usage.cached_input_tokens;
  lines.splice(i, 0, JSON.stringify(partial));
  await mkdir(join(root, ".codex", day), { recursive: true });
  await writeFile(join(root, ".codex", day, name), lines.join("\n"));
  const config = join(root, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", dir: "use" }] }));
  await cli(["collect", "--config", config, "--match", "my-project", "--tools", "codex", "--dir", join(root, "use")], { env, cwd: root });
  const { out } = await cli(["report", "--config", config, "--today", "2026-12-20", "--json", "-"], { env, cwd: root });
  const info = JSON.parse(out.join("\n")).info.ai_use;
  assert.deepEqual([info.model_requests, info.tokens], [1, 9303]);
  const [label] = await readdir(join(root, "use", "requests"));
  const rows = (await readFile(join(root, "use", "requests", label), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => [r.input, r.cache_read, r.output]), [[3003, 6000, 300]]);
});

test("Codex: telemetry (captured from 0.175.0) and the session file give the same request once", async () => {
  // 9,003 input tokens of which 6,000 cached, 300 output tokens of which 120 reasoning.
  const body = JSON.parse(await readFile(fx("otlp-codex-0.175.0.json"), "utf8"));
  const { calls: live } = otlpToCalls(body, P);
  assert.equal(live.length, 1, "only the response.completed copy with token counts is kept");
  assert.deepEqual([live[0].tool, live[0].model, live[0].input, live[0].cache_read, live[0].output, live[0].thinking], ["codex", "gpt-5.4", 3003, 6000, 300, 120]);
  assert.ok(live[0].ts.startsWith("2026-12-09"), "the event time is used, not timeUnixNano 0");
  const files = [...(await collectCodex(fx("codex"), match)).calls.values()];
  assert.deepEqual(files.map((c) => [c.id, c.session, c.input, c.cache_read, c.output]), [["codex-resp:resp_mock_3", live[0].session, 3003, 6000, 300]]);
  assert.equal(dedupeCalls([...files, ...live]).length, 1);
  assert.equal((await collectCodex(fx("codex"), /other-project/i)).calls.size, 0);
});

test("Codex: older files without per-response records are counted from the running total", async () => {
  const dir = fx("codex", "sessions", "2026", "12", "09");
  const text = await readFile(join(dir, (await readdir(dir))[0]), "utf8");
  const old = text.split("\n").filter((l) => !l.includes('"token_usage_record"')).join("\n");
  const tc = old.split("\n").find((l) => l.includes('"token_count"'));
  const calls = parseRollout(old + "\n" + tc + "\n", match);
  assert.deepEqual(calls.map((c) => [c.model, c.input, c.cache_read, c.output]), [["gpt-5.4", 3003, 6000, 300]], "a repeated token_count does not count again");
  const meta = (id) => JSON.stringify({ timestamp: "2026-12-09T10:00:00.000Z", type: "session_meta", payload: { id, cwd: "/home/dev/code/my-project" } });
  const total = (t, input, out) => JSON.stringify({ timestamp: t, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: out, total_tokens: input + out } } } });
  const forked = [meta("parent"), total("2026-12-09T10:00:01.000Z", 1000, 10), meta("child"), total("2026-12-09T10:05:00.000Z", 1500, 30)].join("\n");
  assert.deepEqual(parseRollout(forked, match).map((c) => [c.session, c.input, c.output]), [["child", 500, 20]], "a fork counts only its own use");
});

test("dedupe: file records are dropped only from the point telemetry covers their session", () => {
  const base = { model: "gemini-2.5-flash", session: "g1", tool: "gemini-cli", input: 10, cache_write: 0, cache_read: 0, output: 1 };
  const early = { ...base, id: "f1", keyless: true, ts: "2026-12-09T10:00:00.000Z" };
  const late = { ...base, id: "f2", keyless: true, ts: "2026-12-09T11:00:00.000Z" };
  const live = { ...base, id: "t2", source: "gemini-cli-otel", ts: "2026-12-09T11:00:00.100Z" };
  assert.deepEqual(dedupeCalls([early, late, live]).map((c) => c.id).sort(), ["f1", "t2"]);
});

test("Antigravity: the status line records each new response once, for matching projects only", async () => {
  const payload = (conv, dir, input, cr, out) => ({
    conversation_id: conv, workspace: { project_dir: dir }, model: { id: "Gemini 3.1 Pro (High)" },
    context_window: { current_usage: { input_tokens: input, output_tokens: out, cache_creation_input_tokens: 0, cache_read_input_tokens: cr } },
  });
  const state = {};
  const first = usageLine(state, payload("c1", "/home/dev/code/my-project", 63382, 20857, 346), match, "2026-12-09T10:00:00.000Z");
  assert.deepEqual(first, { ts: "2026-12-09T10:00:00.000Z", conversation: "c1", model: "Gemini 3.1 Pro (High)", folder: "/home/dev/code/my-project", input: 63382, cache_write: 0, cache_read: 20857, output: 346 });
  assert.equal(usageLine(state, payload("c1", "/home/dev/code/my-project", 63382, 20857, 346), match), null, "shown again, not recorded again");
  assert.equal(usageLine(state, payload("c2", "/home/dev/code/other-project", 10, 0, 1), match), null);
  const file = join(await mkdtemp(join(tmpdir(), "el-agy-")), "antigravity.jsonl");
  await writeFile(file, JSON.stringify(first) + "\n" + JSON.stringify(first) + "\n");
  const { calls } = await collectAntigravity(file, match);
  assert.deepEqual([...calls.values()].map((c) => [c.tool, c.input, c.cache_read, c.output]), [["antigravity", 63382, 20857, 346]]);
});

test("Antigravity: telemetry and the status line count each request once", async () => {
  const body = await readFile(fx("otlp-antigravity-1.6.1.json"), "utf8");
  const model = "gemini-4-carbon";
  const line = (ts, conversation, input, output) => ({ ts, conversation, model, folder: "/home/dev/code/my-project", input, cache_write: 0, cache_read: 0, output });
  const early = line("2026-12-20T17:00:00.000Z", "conv-fixture-0001", 100, 5); // before the first telemetry event
  const same = [line("2026-12-20T17:03:35.900Z", "conv-fixture-0001", 7777, 8), line("2026-12-20T17:03:36.900Z", "conv-fixture-0001", 8888, 9)];
  const lonely = line("2026-12-20T17:03:36.000Z", "conv-status-only", 40, 3); // a conversation with no telemetry
  const telemetry = 15978 + 2 + (4000 + 1000 + 15000 + 450);
  for (const telemetryFirst of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "el-agy-once-"));
    const env = homeEnv(root);
    const machine = join(root, ".emissions-tracker");
    const store = join(root, "store");
    await mkdir(machine, { recursive: true });
    await mkdir(store);
    const send = async () => {
      const server = startServer({ port: 0, token: "t", storeDir: store, project: "my-project", log: () => {} });
      await new Promise((r) => server.once("listening", r));
      try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/logs`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body });
        assert.equal(res.status, 200);
      } finally {
        await new Promise((r) => server.close(r));
      }
    };
    const record = async (rows) => writeFile(join(machine, "antigravity.jsonl"), rows.map((r) => JSON.stringify(r) + "\n").join(""));
    if (telemetryFirst) await send();
    await record([early, ...same, lonely]);
    const config = join(root, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", dir: "use", liveStore: store }] }));
    await cli(["collect", "--config", config, "--match", "my-project", "--tools", "antigravity", "--dir", join(root, "use")], { env, cwd: root });
    if (!telemetryFirst) await send();
    const { out } = await cli(["report", "--live", store, "--config", config, "--today", "2026-12-20", "--json", "-"], { env, cwd: root });
    const info = JSON.parse(out.join("\n")).info.ai_use;
    assert.equal(info.model_requests, 4, `2 telemetry rows, the early status line row and the status-only row (telemetryFirst ${telemetryFirst})`);
    assert.equal(info.tokens, telemetry + 105 + 43, `the two later status line rows are dropped (telemetryFirst ${telemetryFirst})`);
  }
});

test("Antigravity: status line rows before and after the telemetry are kept, by collect and by push", async () => {
  const full = JSON.parse(await readFile(fx("otlp-antigravity-1.6.1.json"), "utf8"));
  const logs = full.resourceLogs[0].scopeLogs[0].logRecords;
  full.resourceLogs[0].scopeLogs[0].logRecords = logs.filter((r) => r.body.stringValue !== "antigravity.gen_ai.usage" || r.attributes.some((a) => a.value.stringValue === "resp-fixture-0001"));
  const body = JSON.stringify(full); // one telemetry request, at 17:03:35.989Z
  const model = "gemini-4-carbon";
  const line = (ts, input) => ({ ts, conversation: "conv-fixture-0001", model, folder: "/home/dev/code/my-project", input, cache_write: 0, cache_read: 0, output: 1 });
  const rows = [line("2026-12-20T17:00:00.000Z", 100), line("2026-12-20T17:03:36.000Z", 7777), line("2026-12-20T17:10:00.000Z", 200)]; // before, inside, after
  const expected = 15978 + 2 + (100 + 1) + (200 + 1);
  for (const route of ["collect", "push"]) {
    const root = await mkdtemp(join(tmpdir(), "el-agy-gap-"));
    const env = homeEnv(root);
    const machine = join(root, ".emissions-tracker");
    const store = join(root, "store");
    await mkdir(machine, { recursive: true });
    await mkdir(store);
    await writeFile(join(machine, "antigravity.jsonl"), rows.map((r) => JSON.stringify(r) + "\n").join(""));
    const config = join(root, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources: route === "collect" ? [{ module: "ai-use", dir: "use", liveStore: store }] : ["entries"] }));
    const server = startServer({ port: 0, token: "t", storeDir: store, project: "my-project", log: () => {} });
    await new Promise((r) => server.once("listening", r));
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(`${url}/v1/logs`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body });
      assert.equal(res.status, 200);
      if (route === "collect") {
        await cli(["collect", "--config", config, "--match", "my-project", "--tools", "antigravity", "--dir", join(root, "use")], { env, cwd: root });
      } else {
        const { found } = await gather({ match, tools: ["antigravity"], paths: { antigravityFile: join(machine, "antigravity.jsonl") } });
        assert.equal(found.size, 3, "gather finds the three status line rows");
        assert.deepEqual(await pushCalls(found, { url: `${url}/v1/calls`, token: "t", stateFile: join(root, "pushed.json") }), { pushed: 3, rejected: 0 });
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
    const { out } = await cli(["report", "--live", store, "--config", config, "--today", "2026-12-20", "--json", "-"], { env, cwd: root });
    const info = JSON.parse(out.join("\n")).info.ai_use;
    assert.equal(info.model_requests, 3, `${route}: the telemetry request and the status line rows outside its time`);
    assert.equal(info.tokens, expected, route);
  }
});

test("Antigravity: collect applies --match to the recorded folder and still counts lines without one", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-agy-match-"));
  const env = homeEnv(root);
  const machine = join(root, ".emissions-tracker");
  await mkdir(machine, { recursive: true });
  await writeFile(join(machine, "config.json"), JSON.stringify({ match: "code/(alpha|beta)" }));
  const payload = (conv, dir, input) => JSON.stringify({
    conversation_id: conv, workspace: { project_dir: dir }, model: { id: "Gemini 3.1 Pro (High)" },
    context_window: { current_usage: { input_tokens: input, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
  });
  const discard = { write() {} };
  runStatusline({ input: payload("c1", "/home/dev/code/alpha", 100), env, stdout: discard });
  runStatusline({ input: payload("c2", "/home/dev/code/beta", 200), env, stdout: discard });
  const old = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  await appendFile(join(machine, "antigravity.jsonl"), JSON.stringify(old) + "\n");
  const project = join(root, "project");
  await mkdir(project);
  await writeFile(join(project, "emissions-tracker.json"), JSON.stringify({}));
  const sessions = async (match, name) => {
    const out = join(root, name);
    await cli(["collect", "--config", join(project, "emissions-tracker.json"), "--match", match, "--tools", "antigravity", "--dir", out], { env, cwd: project });
    const rows = [];
    for (const f of await readdir(join(out, "requests"))) {
      for (const l of (await readFile(join(out, "requests", f), "utf8")).split("\n")) if (l) rows.push(JSON.parse(l));
    }
    return rows;
  };
  const rows = await sessions("code/alpha", "out-alpha");
  assert.deepEqual(rows.map((r) => r.session).sort(), ["c0", "c1"], "beta is left out; the old line without a folder still counts");
  assert.deepEqual((await sessions("code/beta", "out-beta")).map((r) => r.session).sort(), ["c0", "c2"], "alpha is left out; the recorder did record beta");
  const c1 = rows.find((r) => r.session === "c1");
  assert.deepEqual(Object.keys(c1).sort(), ["agent", "cache_read", "cache_write", "cache_write_1h", "geo", "id", "input", "keyless", "model", "output", "request_id", "session", "source", "thinking", "tool", "ts", "web_fetch", "web_search"].sort());
  assert.ok(!JSON.stringify(rows).includes("/home/dev"), "the folder is not written to the AI use file");
});

test("collect --dir: one line says when no ai-use source of the settings reads the folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-unread-"));
  const env = homeEnv(root);
  const machine = join(root, ".emissions-tracker");
  await mkdir(machine, { recursive: true });
  const line = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  await writeFile(join(machine, "antigravity.jsonl"), JSON.stringify(line) + "\n");
  let n = 0;
  // Each case has its own project folder with its own settings file (or none), and runs `collect` from `cwd` inside it.
  const run = async (sources, argv, cwd = ".") => {
    const project = join(root, `project${++n}`);
    await mkdir(join(project, "sub"), { recursive: true });
    // `sources` is a list, null for no settings file, or "default" for a settings file with no "sources" key.
    if (sources) await writeFile(join(project, "emissions-tracker.json"), JSON.stringify(sources === "default" ? {} : { sources }));
    const cfg = sources ? ["--config", join(project, "emissions-tracker.json")] : [];
    const { out } = await cli(["collect", "--match", "x", "--tools", "antigravity", "--label", `l${n}`, ...cfg, ...argv], { env, cwd: join(project, cwd) });
    return { project, notes: out.filter((l) => l.includes('"ai-use" source')), out };
  };
  const ai = (dir) => ({ module: "ai-use", dir });
  const elsewhere = join(root, "elsewhere");

  const other = await run([ai("data/ai-use")], ["--dir", elsewhere]);
  assert.equal(other.notes.length, 1);
  assert.ok(other.notes[0].includes(elsewhere) && other.notes[0].includes(join(other.project, "data", "ai-use")));

  const same = await run([ai("data/ai-use")], ["--dir", "../data/ai-use/"], "sub");
  assert.deepEqual(same.notes, [], "a final slash and .. resolve to the folder that the source reads");

  const quiet = await run([ai("data/ai-use")], ["--dir", join(root, "elsewhere-quiet"), "--quiet"]);
  assert.deepEqual(quiet.out, []);

  const none = await run(null, ["--dir", join(root, "elsewhere2")]);
  assert.equal(none.notes.length, 1);
  assert.ok(none.notes[0].includes(join(root, "elsewhere2")) && none.notes[0].includes("There is no emissions-tracker.json"));

  const second = await run([{ ...ai(false), key: "a" }, { ...ai("b"), key: "b" }], ["--dir", "b"]);
  assert.deepEqual(second.notes, [], "a source with dir false is skipped; the next source reads b");
  const counted = await cli(["report", "--config", join(second.project, "emissions-tracker.json"), "--today", "2026-12-13", "--json", "-"], { env, cwd: second.project });
  assert.equal(JSON.parse(counted.out.join("\n")).info.b.model_requests, 1, "report counts the request in b");

  const mixed = await run([{ ...ai(true), key: "a" }, { ...ai("b"), key: "b" }], ["--dir", join(root, "elsewhere3")]);
  assert.equal(mixed.notes.length, 1, "a source with a bad dir does not stop the check of the next source");
  assert.ok(mixed.notes[0].includes(join(mixed.project, "b")));

  const defaults = await run("default", ["--dir", join(root, "elsewhere4")]);
  assert.equal(defaults.notes.length, 1);
  assert.ok(defaults.notes[0].includes("the default sources") && defaults.notes[0].includes(join(defaults.project, "data", "ai-use")));

  const bad = await run([ai(true)], ["--dir", "out"]);
  assert.equal(bad.notes.length, 1, "a dir that is not text counts as no folder; collect gives the note and no error");
  assert.equal((await readdir(join(bad.project, "out", "requests"))).length, 1, "the file is written");

  const empty = await run([ai("")], ["--dir", "."]);
  assert.equal(empty.notes.length, 1, "a source with an empty dir reads no folder");
  assert.ok(empty.notes[0].includes(empty.project) && empty.notes[0].includes("none of them reads a folder"));

  const text = await run(["ai-use"], ["--dir", "data/ai-use"]);
  assert.deepEqual(text.notes, [], "the text form of a source reads data/ai-use");

  const missing = await run([{ module: "entries", file: "x.json" }], ["--dir", "out"]);
  assert.equal(missing.notes.length, 1);
  assert.ok(missing.notes[0].includes("The settings list no"));
});

test("each command stops when an option that takes a value has no value", async () => {
  const root = await mkdtemp(join(tmpdir(), "et-bare-"));
  const cwd = join(root, "work");
  await mkdir(cwd);
  const env = homeEnv(root);
  await withEnv(env, async () => {
    const cases = [
      [["collect", "--match", "x", "--tools"], "--tools needs a value. Give --tools <list>."],
      [["push", "--match", "x", "--endpoint", "http://127.0.0.1:9", "--tools"], "--tools needs a value. Give --tools <list>."],
      [["estimate", "--tools"], "--tools needs a value. Give --tools <list>."],
      [["setup", "--endpoint", "http://127.0.0.1:9", "--token", "t", "--no-check", "--match", "x", "--tools"], "--tools needs a value. Give --tools <list>."],
      [["serve", "--store", "s", "--project", "p", "--port", "0", "--tools"], "--tools needs a value. Give --tools <list>."],
      [["collect", "--match", "x", "--dir"], "--dir needs a value. Give --dir <path>."],
      [["collect", "--match", "x", "--recent"], "--recent needs a value. Give --recent <hours>."],
      [["tag", "--project", "p", "--dir"], "--dir needs a value. Give --dir <path>."],
      [["report", "--html"], "--html needs a value. Give --html <file>."],
      [["report", "--config"], "--config needs a value. Give --config <file>."],
    ];
    for (const [argv, message] of cases) await assert.rejects(cli(argv, { env, cwd }), { message }, argv.join(" "));
    const hook = await cli(["hook", "--always", "--match", "x", "--send-timeout", "--endpoint", "http://127.0.0.1:9"], { env, cwd });
    assert.deepEqual(hook.out, ["emissions-tracker hook: --send-timeout needs a value. Give --send-timeout <seconds>."]);
    assert.deepEqual(await readdir(cwd), [], "no file written");
  });
});

test("options: --key=value, empty values, and options that a command does not take", async () => {
  const root = await mkdtemp(join(tmpdir(), "et-opts-"));
  const cwd = join(root, "work");
  await mkdir(cwd);
  const env = homeEnv(root);
  await withEnv(env, async () => {
    const read = await cli(["collect", "--match", "x", "--tools=codex", "--dir", join(root, "d")], { env, cwd });
    assert.deepEqual(read.out.filter((l) => / from \d+ files?$/.test(l)), ["codex: 0 records from 0 files"], "--tools=codex reads only codex");
    const est = await cli(["estimate", "--tools=codex", "--days=3"], { env, cwd });
    assert.equal(est.out[0], "AI use on this computer in the last 3 days");
    const help = await cli(["collect", "--help"], { env, cwd });
    assert.match(help.out[0], /^emissions-tracker: record AI use/);
    const cases = [
      [["estimate", "--tools", ""], "--tools needs a value. Give --tools <list>."],
      [["collect", "--match", "x", "--tools="], "--tools needs a value. Give --tools <list>."],
      [["collect", "--match", "x", "--tools", " "], "--tools needs a value. Give --tools <list>."],
      [["serve", "--store", "s", "--project", "p", "--port", "0", "--host", ""], "--host needs a value. Give --host <addr>."],
      [["setup", "--remove=no"], "--remove takes no value. Give --remove alone."],
      [["report", "--tools", "codex"], "report does not accept --tools. It accepts --html, --json, --live, --today and --config."],
      [["report", "--jsn", "out.json"], "report does not accept --jsn. It accepts --html, --json, --live, --today and --config."],
      [["push", "--match", "x", "--endpoint", ""], "No collector address. Run `emissions-tracker setup`, or give --endpoint."],
      [["setup", "--remove=no", "--remove"], "--remove takes no value. Give --remove alone."],
      [["report", "--help=no"], "--help takes no value. Give --help alone."],
      [["report", "--=secret"], "An option has no name before its =. Give --name=value."],
      [["report", "--__proto__=x"], "report does not accept this option. It accepts --html, --json, --live, --today and --config."],
      [["--token=secret", "setup"], "Give the command before its options, for example `emissions-tracker setup --token <token>`. Run `emissions-tracker help`."],
    ];
    for (const [argv, message] of cases) await assert.rejects(cli(argv, { env, cwd }), { message }, argv.join(" "));
    // An empty --endpoint means no collector, also when EMISSIONS_TRACKER_ENDPOINT names one.
    await assert.rejects(cli(["push", "--match", "x", "--endpoint", ""], { env: { ...env, EMISSIONS_TRACKER_ENDPOINT: "http://127.0.0.1:9" }, cwd }), { message: "No collector address. Run `emissions-tracker setup`, or give --endpoint." });
    const ended = await cli(["estimate", "--", "--days", "2", "--"], { env, cwd });
    assert.equal(ended.out[0], "AI use on this computer in the last 2 days", "an argument that is exactly -- is skipped");
    const hook = await cli(["hook", "--always", "--match", "x", "--tools", ""], { env, cwd });
    assert.deepEqual(hook.out, ["emissions-tracker hook: --tools needs a value. Give --tools <list>."]);
    const quiet = await cli(["hook", "--always", "--quiet=no", "--match", "x"], { env, cwd });
    assert.deepEqual(quiet.out, ["emissions-tracker hook: --quiet takes no value. Give --quiet alone."]);
    assert.deepEqual(await readdir(cwd), [], "no file written");
  });
});

test("options: numbers, lists with an empty part, an empty --json, and --config in setup and tag", async () => {
  const root = await mkdtemp(join(tmpdir(), "et-values-"));
  const cwd = join(root, "work");
  await mkdir(cwd);
  const env = homeEnv(root);
  const served = { ...env, EMISSIONS_TRACKER_TOKEN: "t" };
  await withEnv(env, async () => {
    const recent = await cli(["collect", "--match", "x", "--tools", "codex", "--recent", "48", "--dir", join(root, "d")], { env, cwd });
    assert.deepEqual(recent.out.filter((l) => / from \d+ files?$/.test(l)), ["codex: 0 records from 0 files"], "--recent 48 still works");
    const cases = [
      [["collect", "--match", "x", "--recent", "abc"], env, "--recent must be a number of hours greater than 0."],
      [["push", "--match", "x", "--endpoint", "http://127.0.0.1:9", "--recent", "0"], env, "--recent must be a number of hours greater than 0."],
      [["serve", "--store", "s", "--project", "p", "--port", "abc"], served, "--port must be a whole number from 0 to 65535."],
      [["serve", "--store", "s", "--project", "p", "--port", "65536"], served, "--port must be a whole number from 0 to 65535."],
      [["serve", "--store", "s", "--project", "p"], { ...served, PORT: "abc" }, "PORT must be a whole number from 0 to 65535."],
      [["collect", "--match", "x", "--tools", "codex,"], env, "--tools has an empty part in its comma-separated list. Remove the extra comma."],
      [["push", "--match", "x", "--endpoint", "http://127.0.0.1:9", "--tools", ",codex"], env, "--tools has an empty part in its comma-separated list. Remove the extra comma."],
      [["estimate", "--tools", "codex,"], env, "--tools has an empty part in its comma-separated list. Remove the extra comma."],
      [["setup", "--endpoint", "http://127.0.0.1:9", "--token", "t", "--no-check", "--match", "x", "--tools", "codex, ,claude"], env, "--tools has an empty part in its comma-separated list. Remove the extra comma."],
      [["report", "--json", ""], env, "--json has an empty value. Give --json <file>, or --json - for standard output."],
      [["report", "--json= "], env, "--json has an empty value. Give --json <file>, or --json - for standard output."],
      [["setup", "--config", "x.json", "--remove"], env, "setup does not accept --config. It accepts --endpoint, --token, --force, --no-check, --remove, --send-timeout, --match, --project and --tools."],
      [["tag", "--config", "x.json", "--project", "p"], env, "tag does not accept --config. It accepts --project, --cloud, --hook-command, --remove-cloud and --dir."],
    ];
    for (const [argv, e, message] of cases) await assert.rejects(cli(argv, { env: e, cwd }), { message }, argv.join(" "));
    const hook = await cli(["hook", "--always", "--match", "x", "--recent", "abc"], { env, cwd });
    assert.deepEqual(hook.out, ["emissions-tracker hook: --recent must be a number of hours greater than 0."]);
    assert.deepEqual(await readdir(cwd), [], "no file written");
  });
});

test("collect without --dir: stops before it writes when the first ai-use source reads no folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-nodir-"));
  const env = homeEnv(root);
  const machine = join(root, ".emissions-tracker");
  await mkdir(machine, { recursive: true });
  const line = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  await writeFile(join(machine, "antigravity.jsonl"), JSON.stringify(line) + "\n");
  let n = 0;
  const setup = async (sources) => {
    const project = join(root, `project${++n}`);
    await mkdir(project, { recursive: true });
    const config = join(project, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources }));
    return { project, config, collect: () => cli(["collect", "--match", "x", "--tools", "antigravity", "--label", `l${n}`, "--config", config], { env, cwd: project }) };
  };
  const ai = (dir) => ({ module: "ai-use", dir });
  const nothing = async (project) => assert.deepEqual(await readdir(project), ["emissions-tracker.json"], "nothing is written");

  for (const dir of [false, 0, ""]) {
    const c = await setup([ai(dir)]);
    await assert.rejects(c.collect(), new RegExp(`The first "ai-use" source in .* has "dir": ${JSON.stringify(dir)}, so it reads no folder and collect has no folder to write to\\. Give --dir <path>`));
    await nothing(c.project);
  }

  for (const dir of [true, 5]) {
    const c = await setup([ai(dir)]);
    await assert.rejects(c.collect(), /The first "ai-use" source in .* has "dir": (true|5)\. "dir" must be the path of a folder, as text\./);
    await nothing(c.project);
  }

  const bad = await setup([{ module: "ai-use", factors: true }]);
  await assert.rejects(bad.collect(), { message: `The first "ai-use" source in ${bad.config} has "factors": true. "factors" must be the path of a file, as text.` });
  await nothing(bad.project);

  const second = await setup([{ ...ai(false), key: "a" }, { ...ai("b"), key: "b" }]);
  await assert.rejects(second.collect(), /The first "ai-use" source in .* has "dir": false, so it reads no folder/);
  await nothing(second.project);
});

test("push: rows are checked and reduced to the stored fields", () => {
  const ok = { id: "codex-resp:r1", model: "gpt-5.4", tool: "codex", ts: "2026-12-09T10:00:00.000Z", session: "s", input: 3003, cache_read: 6000, output: 300, keyless: true, cwd: "/home/dev/secret", prompt: "x" };
  const c = cleanPushedCall(ok);
  assert.equal(c.source, "codex-push");
  assert.equal(c.cwd, undefined);
  assert.equal(c.prompt, undefined);
  assert.equal(c.keyless, true);
  assert.equal(cleanPushedCall({ ...ok, tool: "unknown-tool" }), null);
  assert.equal(cleanPushedCall({ ...ok, input: -1 }), null);
  assert.equal(cleanPushedCall({ ...ok, output: "300" }), null);
  assert.equal(cleanPushedCall({ ...ok, model: "" }), null);
  assert.equal(cleanPushedCall({ ...ok, ts: "yesterday" }).ts, null);
  assert.equal(toolOf({ source: "claude-code" }), "claude-code");
  assert.equal(toolOf({ source: "claude-code-otel" }), "claude-code");
  assert.equal(toolOf({ source: "codex-push" }), "codex");
});

test("push: only new or changed rows are sent, without working directories", async () => {
  const stateFile = join(await mkdtemp(join(tmpdir(), "el-push-")), "pushed.json");
  const sent = [];
  let html = false;
  const fetchImpl = async (url, init) => {
    const calls = JSON.parse(init.body).calls;
    sent.push(calls);
    return html ? new Response("<html>login</html>", { status: 200 }) : new Response(JSON.stringify({ accepted: calls.length }), { status: 200 });
  };
  const { found } = await gather({ match, tools: ["claude"], paths: { claudeProjects: projects } });
  // A reply that is not a collector's (here a login page with status 200) is an error, and the rows are not recorded as sent.
  html = true;
  await assert.rejects(pushCalls(found, { url: "https://example.org/v1/calls", token: "t", stateFile, fetchImpl }), /did not answer as a collector does/);
  html = false;
  assert.equal((await pushCalls(found, { url: "https://example.org/v1/calls", token: "t", stateFile, fetchImpl })).pushed, 4);
  assert.equal((await pushCalls(found, { url: "https://example.org/v1/calls", token: "t", stateFile, fetchImpl })).pushed, 0);
  assert.ok(!JSON.stringify(sent).includes("/home/dev"));
  await assert.rejects(pushCalls(found, { url: "x", token: "", stateFile, fetchImpl }), /No collector token/);
});

test("push: refused rows are counted and sent again, and the others are recorded as sent", async () => {
  const stateFile = join(await mkdtemp(join(tmpdir(), "el-push-")), "pushed.json");
  const row = { ...blankCall(), ts: "2026-03-01T00:00:00Z", model: "m1", session: "s1", input: 10, output: 5 };
  const found = new Map([
    ["x1", { ...row, id: "x1", request_id: "r1", tool: "my-agent", source: "my-agent-push" }],
    ["x2", { ...row, id: "x2", request_id: "r2", tool: "claude-code", source: "claude-code" }],
  ]);
  const storeDir = await mkdtemp(join(tmpdir(), "el-store-"));
  let port = 0; // every run uses the first run's address, so the retry goes to the same collector
  const run = async (tools) => {
    const server = startServer({ port, token: "t", storeDir, project: ["*"], tools, log: () => {} });
    await new Promise((r) => server.once("listening", r));
    port = server.address().port;
    try {
      return await pushCalls(found, { url: `http://127.0.0.1:${port}/v1/calls`, token: "t", stateFile });
    } finally {
      await new Promise((r) => server.close(r));
    }
  };
  assert.deepEqual(await run([]), { pushed: 1, rejected: 1 });
  assert.equal((await fileStore(storeDir).read()).length, 1);
  // The accepted row is recorded as sent, so only the refused row goes again.
  assert.deepEqual(await run([]), { pushed: 0, rejected: 1 });
  assert.deepEqual(await run(["my-agent"]), { pushed: 1, rejected: 0 });
  assert.equal((await fileStore(storeDir).read()).length, 2);
});

test("command line: the JSON that Codex's notify hook appends is ignored", () => {
  assert.deepEqual(parseArgs(["--quiet", "--recent", "48", '{"type":"agent-turn-complete"}']), { quiet: true, recent: "48" });
  assert.deepEqual(parseArgs(["--recent", "48", "--quiet", '{"type":"agent-turn-complete"}']), { recent: "48", quiet: true });
});

test("collect without --dir: stops before it writes when the settings list no ai-use source", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-noai-"));
  const env = homeEnv(root);
  const machine = join(root, ".emissions-tracker");
  await mkdir(machine, { recursive: true });
  const line = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  await writeFile(join(machine, "antigravity.jsonl"), JSON.stringify(line) + "\n");
  for (const sources of [["entries"], []]) {
    const project = await mkdtemp(join(root, "p-"));
    const config = join(project, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources }));
    const collect = (argv = []) => cli(["collect", "--match", "x", "--tools", "antigravity", "--label", "l", "--config", config, ...argv], { env, cwd: project });
    await assert.rejects(collect(), { message: `${config} lists no "ai-use" source, so \`report\` reads no AI use files and collect has no folder to write to. Add { "module": "ai-use" } to "sources", or give --dir <path>.` });
    assert.deepEqual(await readdir(project), ["emissions-tracker.json"], "nothing is written");
    await collect(["--dir", "out"]);
    assert.equal((await readdir(join(project, "out", "requests"))).length, 1, "--dir still writes");
  }
});

test("report --live: with no ai-use source in the settings, the report reads only the collector store", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-live-noai-"));
  const env = homeEnv(root);
  const store = join(root, "store");
  await mkdir(store);
  await mkdir(join(root, "data", "ai-use", "requests"), { recursive: true });
  const row = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  await writeFile(join(root, "data", "ai-use", "requests", "x.jsonl"), JSON.stringify({ ...row, id: "file-1" }) + "\n");
  await writeFile(join(store, "events.jsonl"), JSON.stringify({ ...row, id: "store-1" }) + "\n");
  await writeFile(join(root, "emissions-tracker.json"), JSON.stringify({ sources: ["entries"] }));
  const { out } = await cli(["report", "--live", store, "--today", "2026-12-13", "--json", "-"], { env, cwd: root });
  assert.equal(JSON.parse(out.join("\n")).info.ai_use.model_requests, 1, "the store's request counts; data/ai-use is not in the settings, so it is not read");
});

test("report --live: with two ai-use sources, only the first reads the collector store and the report names it", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-live-two-"));
  const env = homeEnv(root);
  const store = join(root, "store");
  await mkdir(store);
  const row = { ts: "2026-12-01T10:00:00.000Z", conversation: "c0", model: "Gemini 3.1 Pro (High)", input: 50, cache_write: 0, cache_read: 0, output: 5 };
  for (const sub of ["a", "b"]) {
    await mkdir(join(root, sub, "requests"), { recursive: true });
    await writeFile(join(root, sub, "requests", "x.jsonl"), JSON.stringify({ ...row, id: `file-${sub}` }) + "\n");
  }
  await writeFile(join(store, "events.jsonl"), JSON.stringify({ ...row, id: "store-1" }) + "\n");
  const config = join(root, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", dir: "a", key: "ai_a" }, { module: "ai-use", dir: "b", key: "ai_b" }] }));
  const { out, err } = await cli(["report", "--live", store, "--config", config, "--today", "2026-12-13", "--json", "-"], { env, cwd: root });
  const info = JSON.parse(out.join("\n")).info;
  assert.equal(info.ai_a.model_requests, 2, "the first source reads its folder and the store");
  assert.equal(info.ai_b.model_requests, 1, "the second source reads only its folder");
  assert.ok(err.includes(`Only the first "ai-use" source in ${config}, with the key ai_a, reads the collector store ${store}.`), err.join("\n"));
  // A second source that names the same store in its settings does not read it again.
  await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", dir: "a", key: "ai_a" }, { module: "ai-use", dir: "b", key: "ai_b", liveStore: "store" }] }));
  const again = await cli(["report", "--live", store, "--config", config, "--today", "2026-12-13", "--json", "-"], { env, cwd: root });
  const info2 = JSON.parse(again.out.join("\n")).info;
  assert.equal(info2.ai_a.model_requests, 2);
  assert.equal(info2.ai_b.model_requests, 1, "the same store is read once");
});

test("push: a new reasoning count reaches the collector even when total output is unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-raw-push-"));
  const env = { ...homeEnv(root), EMISSIONS_TRACKER_TOKEN: "secret" };
  const sessions = join(root, ".codex", "sessions");
  await mkdir(sessions, { recursive: true });
  const file = join(sessions, "rollout-sample.jsonl");
  const dir = join(root, "collector");
  const report = { sources: [{ module: "ai-use", dir: null, liveStore: dir }], baseDir: root };
  const server = startServer({ port: 0, token: "secret", storeDir: dir, project: "my-project", report, log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const endpoint = `http://127.0.0.1:${server.address().port}/ai-use`;
  const send = async (extra, expected) => {
    const usage = { input_tokens: 9003, output_tokens: 300, ...extra };
    const meta = { type: "session_meta", payload: { cwd: "/code/my-project" } };
    const row = { timestamp: "2026-12-09T16:00:00.000Z", type: "token_usage_record",
      payload: { thread_id: "s1", model: "gpt-5.4", response_id: "resp_sample", usage } };
    await writeFile(file, JSON.stringify(meta) + "\n" + JSON.stringify(row) + "\n");
    const { out } = await cli(["push", "--endpoint", endpoint, "--match", "my-project", "--tools", "codex"], { env, cwd: root });
    assert.ok(out.some((line) => line.startsWith(`Sent ${expected} new or changed`)), out.join("\n"));
  };
  try {
    await send({}, 1);
    await send({ cached_input_tokens: 6000 }, 1);
    await send({ cached_input_tokens: 6000, reasoning_output_tokens: 120 }, 1);
    await send({ cached_input_tokens: 6000, reasoning_output_tokens: 120 }, 0);
    const rows = await fileStore(dir).read();
    assert.deepEqual(rows.map((r) => r.raw), [
      { input: 9003, output: 300 }, { input: 9003, cached: 6000, output: 300 },
      { input: 9003, cached: 6000, output: 300, reasoning: 120 },
    ]);
    const data = await (await fetch(endpoint + "/report.json")).json();
    assert.deepEqual([data.info.ai_use.model_requests, data.info.ai_use.tokens], [1, 9303]);
    assert.ok(!JSON.stringify(data).includes('"raw"'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("push: a change in only the 1-hour cache writes, thinking or web counts reaches the collector", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-push-counts-"));
  const env = { ...homeEnv(root), EMISSIONS_TRACKER_TOKEN: "secret" };
  const logs = join(root, ".claude", "projects", "my-project");
  await mkdir(logs, { recursive: true });
  const dir = join(root, "collector");
  const server = startServer({ port: 0, token: "secret", storeDir: dir, project: "my-project", log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const endpoint = `http://127.0.0.1:${server.address().port}/ai-use`;
  const send = async (extra, expected) => {
    const usage = { input_tokens: 10, cache_creation_input_tokens: 2000, output_tokens: 300, ...extra };
    await writeFile(join(logs, "s1.jsonl"), JSON.stringify({ type: "assistant", timestamp: "2026-12-09T16:00:00.000Z", sessionId: "s1", requestId: "req_sample",
      cwd: "/code/my-project", message: { id: "msg_sample", model: "claude-opus-4-8", usage } }) + "\n");
    const { out } = await cli(["push", "--endpoint", endpoint, "--match", "my-project", "--tools", "claude"], { env, cwd: root });
    assert.ok(out.some((line) => line.startsWith(`Sent ${expected} new or changed`)), out.join("\n"));
  };
  try {
    const steps = [{}, { cache_creation: { ephemeral_1h_input_tokens: 1200 } }, { output_tokens_details: { thinking_tokens: 120 } },
      { server_tool_use: { web_search_requests: 1 } }, { server_tool_use: { web_search_requests: 1, web_fetch_requests: 2 } }];
    let usage = {};
    for (const step of steps) {
      usage = { ...usage, ...step };
      await send(usage, 1);
      await send(usage, 0);
    }
    const last = (await fileStore(dir).read()).at(-1);
    assert.deepEqual([last.cache_write, last.cache_write_1h, last.thinking, last.web_search, last.web_fetch], [2000, 1200, 120, 1, 2]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
