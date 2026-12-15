import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCollector, memoryStore } from "emissions-tracker/collector";
import { buildReport, gather, loadAgents, loadAiFactors, loadSources, publicReport, BUILTIN_SOURCES } from "../src/index.mjs";
import { classify } from "../src/ai/energy.mjs";
import { cli, homeEnv } from "./helpers.mjs";

const projectDir = fileURLToPath(new URL("fixtures/project/", import.meta.url));
const quiet = () => {};
const tmp = () => mkdtemp(join(tmpdir(), "et-ext-"));

test("activity source: CSV and JSON files, per-entry factors, future dates skipped", async () => {
  const dir = await tmp();
  await writeFile(join(dir, "car.csv"), "date,quantity\n2026-03-02,100\n2026-03-20,50\n2027-01-01,999\n");
  await writeFile(join(dir, "rail.json"), JSON.stringify({ entries: [
    { date: "2026-05-01", quantity: 200 },
    { date: "2026-05-09", quantity: 100, kg_co2e_per_unit: { low: 0.01, central: 0.02, high: 0.03 } },
  ] }));
  const cfg = { baseDir: dir, sources: [
    { module: "activity", key: "car", file: "car.csv", kg_co2e_per_unit: 0.4 },
    { module: "activity", key: "rail", label: "Rail", file: "rail.json", kg_co2e_per_unit: 0.035, factor_name: "rail_uk", factor_version: "2026" },
  ] };
  const [car, rail] = await loadSources(cfg, { today: "2026-12-13" });
  assert.deepEqual(Object.keys(car.months), ["2026-03"], "the 2027 drive is after today");
  assert.ok(Math.abs(car.months["2026-03"].central - 60) < 1e-9);
  assert.equal(car.label, "car");
  assert.ok(Math.abs(rail.months["2026-05"].central - (200 * 0.035 + 100 * 0.02)) < 1e-9);
  assert.ok(Math.abs(rail.months["2026-05"].high - (200 * 0.035 + 100 * 0.03)) < 1e-9);
  assert.deepEqual(rail.factors, { rail_uk: "2026" });
});

test("activity source: a missing factor or quantity fails with a clear message", async () => {
  const dir = await tmp();
  await writeFile(join(dir, "a.json"), JSON.stringify([{ date: "2026-01-01", quantity: 3 }]));
  await assert.rejects(loadSources({ baseDir: dir, sources: [{ module: "activity", key: "a", file: "a.json" }] }, { today: "2026-12-13" }), /kg_co2e_per_unit/);
  await writeFile(join(dir, "b.json"), JSON.stringify([{ date: "2026-01-01", quantity: "lots" }]));
  await assert.rejects(loadSources({ baseDir: dir, sources: [{ module: "activity", key: "b", file: "b.json", kg_co2e_per_unit: 1 }] }, { today: "2026-12-13" }), /quantity/);
});

test("custom sources: by path, as an object, and with checks on what they return", async () => {
  const lines = await loadSources({ baseDir: projectDir, sources: [
    { module: "./sources/fixed-monthly.mjs", key: "office", label: "Office", kg_per_month: 2, from: "2026-11", to: "2027-01" },
  ] }, { today: "2026-12-13" });
  assert.deepEqual(Object.keys(lines[0].months), ["2026-11", "2026-12", "2027-01"]);

  const inline = { name: "inline", load: () => [{ key: "x", months: { "2026-01": { low: 1, central: 1, high: 1 } } }] };
  assert.equal((await loadSources({ sources: [inline] }, { today: "2026-12-13" }))[0].label, "x", "the key is the default label");

  const bad = (line) => loadSources({ sources: [{ name: "bad", load: () => [line] }] }, { today: "2026-12-13" });
  await assert.rejects(bad({ key: "has space", months: {} }), /invalid key/);
  await assert.rejects(bad({ key: 2026, months: {} }), /invalid key: the value 2026 is of type number, and a key must be text/);
  await assert.rejects(bad({ key: "k", months: { "2026-1": { low: 1, central: 1, high: 1 } } }), /month/);
  await assert.rejects(bad({ key: "k", months: { "2026-01": { central: 1 } } }), /must have numbers for low, central and high/);
  await assert.rejects(loadSources({ sources: [inline, inline] }, { today: "2026-12-13" }), /already uses/);
  await assert.rejects(loadSources({ sources: [{ module: "no-such-source-module-xyz" }] }, { today: "2026-12-13" }));
  assert.deepEqual(Object.keys(BUILTIN_SOURCES).sort(), ["activity", "ai-use", "air-travel", "entries"]);
});

test("custom sources: notes are collected by buildReport, printed by report and kept out of the public report", async () => {
  const note = { code: "no_survey", text: "The commuting survey for March 2026 is missing, so the report uses February for March.", count: 1 };
  const month = { "2026-01": { low: 1, central: 1, high: 1 } };
  const withNotes = { name: "commuting", load: () => [{ key: "commuting", label: "Commuting", months: month, notes: [note] }, { key: "plain", months: month }] };
  const r = await buildReport({ sources: [withNotes] }, { today: "2026-12-14" });
  assert.deepEqual(r.notes, [{ ...note, source: "commuting", label: "Commuting" }], "a source with no notes adds none");
  assert.ok(!("notes" in publicReport(r)), "notes stay private");
  assert.ok(!JSON.stringify(publicReport(r)).includes("survey"));
  const bad = (notes) => loadSources({ sources: [{ name: "bad", load: () => [{ key: "k", months: month, notes }] }] }, { today: "2026-12-14" });
  await assert.rejects(bad("x"), /source "bad", key "k": each note needs a "code" and a "text"/);
  await assert.rejects(bad([{ code: "a" }]), /each note needs a "code" and a "text"/);

  const dir = await tmp();
  // The fixture module is fixed text: its values are typed out here and match `month` and `note` above.
  await writeFile(join(dir, "commuting.mjs"), `export default {
  name: "commuting",
  load: () => [{
    key: "commuting",
    months: { "2026-01": { low: 1, central: 1, high: 1 } },
    notes: [{ code: "no_survey", text: "The commuting survey for March 2026 is missing, so the report uses February for March.", count: 1 }],
  }],
};
`);
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "./commuting.mjs" }] }));
  const argv = ["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-14"];
  const env = homeEnv(join(dir, "home"));
  assert.ok((await cli(argv, { env, cwd: dir })).out.includes(note.text));
  assert.ok((await cli([...argv, "--html", join(dir, "r.html")], { env, cwd: dir })).out.includes(note.text));
  assert.ok(!(await cli([...argv, "--json", "-"], { env, cwd: dir })).out.join("\n").includes("survey"), "no note in JSON on standard output");
});

test("custom sources: a line with no key or a key that is not text stops the report, unless it only has notes", async () => {
  const dir = await tmp();
  // The fixture modules are fixed text.
  await writeFile(join(dir, "nokey.mjs"), `export default {
  name: "nokey",
  load: () => [{ months: { "2026-01": { low: 9, central: 9, high: 9 } } }],
};
`);
  await writeFile(join(dir, "nullkey.mjs"), `export default {
  name: "nullkey",
  load: () => [{ key: null, months: { "2026-01": { low: 9, central: 9, high: 9 } } }],
};
`);
  const env = homeEnv(join(dir, "home"));
  for (const file of ["nokey.mjs", "nullkey.mjs"]) {
    await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: `./${file}` }] }));
    await assert.rejects(cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-14"], { env, cwd: dir }), /invalid key/, file);
  }
});

test("custom sources: notes with the same code and file print once only when the text is the same too", async () => {
  const month = { "2026-01": { low: 1, central: 1, high: 1 } };
  const note = (text) => ({ code: "odd_rows", file: "/data/a.csv", text });
  const same = note("The report leaves out 1 row in a.csv.");
  const source = { name: "twice", load: () => [{ key: "a", months: month, notes: [same, note("The report leaves out 2 rows in a.csv."), { ...same }] }, { key: "b", months: month, notes: [{ ...same }] }] };
  const r = await buildReport({ sources: [source] }, { today: "2026-12-14" });
  assert.deepEqual(r.notes.map((n) => n.text), ["The report leaves out 1 row in a.csv.", "The report leaves out 2 rows in a.csv."]);
});

test("custom agents: loaded by path and gathered alongside the built-in ones", async () => {
  const agents = await loadAgents(["./agents/fixture-agent.mjs"], projectDir);
  assert.equal(agents.at(-1).id, "fixture");
  const empty = await tmp();
  const paths = { claudeProjects: empty, codexHome: empty, geminiDir: empty, antigravityFile: join(empty, "none.jsonl") };
  const { found, report } = await gather({ match: /my-project/, agents, paths, tools: ["fixture"] });
  assert.deepEqual([...found.keys()], ["fixture:1"]);
  assert.equal(found.get("fixture:1").tool, "fixture-tool");
  assert.deepEqual({ ...report }, { "fixture-tool": { files: 1, records: 1 } });
  await assert.rejects(loadAgents([{ id: "x", collect: () => ({}) }]), /not an agent module/);
});

test("extra model classes are checked first, and checked for shape", async () => {
  const f = await loadAiFactors(null, [{ match: "^fixture-model", class: "small" }]);
  assert.deepEqual([classify("fixture-model-max", f).class, classify("fixture-model-max", f).placed], ["small", true]);
  assert.match(f.version, /\+project$/);
  await assert.rejects(loadAiFactors(null, [{ match: "x" }]), /"class" \(one of: small, mid, frontier\)/);
  await assert.rejects(loadAiFactors(null, [{ match: "x", class: "tiny", multiplier: 0.05 }]), /one of: small, mid, frontier/);
});

test("collector: extra tools on /v1/calls and extra telemetry events on /v1/logs", async () => {
  const store = memoryStore();
  const events = {
    "my_agent.request": (a) => ({ id: `my:${a.req}`, request_id: String(a.req), ts: "2026-04-01T10:00:00.000Z", model: "fixture-model-mini",
      session: null, agent: null, tool: "my-agent", source: "my-agent-otel", input: Number(a.in), cache_write: 0, cache_write_1h: 0,
      cache_read: 0, output: Number(a.out), thinking: 0, web_search: 0, web_fetch: 0, geo: null }),
  };
  const c = createCollector({ token: "t", store, project: "my-project", tools: ["fixture-tool"], events, log: quiet });
  const req = (path, body) => new Request(`https://c.example.org${path}`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) });
  const attr = (key, v) => ({ key, value: { stringValue: String(v) } });
  const otlp = { resourceLogs: [{ resource: { attributes: [attr("project", "my-project")] }, scopeLogs: [{ logRecords: [
    { attributes: [attr("event.name", "my_agent.request"), attr("req", "a1"), attr("in", 10), attr("out", 5)] },
  ] }] }] };
  assert.equal((await c.handle(req("/v1/logs", otlp))).status, 200);
  const pushed = { calls: [{ id: "fixture:1", tool: "fixture-tool", ts: "2026-04-01T11:00:00.000Z", model: "fixture-model-mini", input: 1, output: 1 }] };
  assert.equal((await c.handle(req("/v1/calls", pushed))).status, 200);
  const rows = await store.read();
  assert.deepEqual(rows.map((r) => r.tool).sort(), ["fixture-tool", "my-agent"]);
});

const PUBLIC_NAMES = [
  "BUILTIN_AGENTS", "BUILTIN_SOURCES", "EQUIVALENT_FACTORS", "blankCall", "buildReport", "callEstimate", "callKey",
  "classify", "cleanPushedCall", "dedupeCalls", "equivalents", "gather", "legKg", "loadAgents", "loadAiFactors",
  "loadFlightFactors", "loadProjectConfig", "loadSources", "monthlySeries", "otherByMonth", "otlpToCalls",
  "publicReport", "pushCalls", "renderHtml", "resolveGrid", "resolveSource", "roundToSum", "runStatusline",
  "shownFigures", "summarize", "summarizeTravel", "travelByMonth", "withSourceOptions", "writeRecords",
].sort();

test("the package exports exactly the documented names, and a program can use them", async () => {
  const pkg = await import("emissions-tracker");
  assert.equal(PUBLIC_NAMES.length, 34);
  assert.deepEqual(Object.keys(pkg).sort(), PUBLIC_NAMES);

  const types = await readFile(new URL("../types/index.d.ts", import.meta.url), "utf8");
  assert.doesNotMatch(types, /^export (?:\{|\*|declare|default)/m, "types/index.d.ts has only function and const value exports");
  const declared = [...types.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(declared, PUBLIC_NAMES, "types/index.d.ts declares the same values");

  const cfg = await pkg.loadProjectConfig({ file: join(projectDir, "emissions-tracker.json") });
  const pub = pkg.publicReport(await pkg.buildReport(cfg, { today: "2026-12-13" }));
  assert.ok(pub.totals && Object.keys(pub.totals).length > 0, "the report has totals");
  assert.ok(Number.isFinite(pub.months.at(-1).total), "the last month has a total");
});
