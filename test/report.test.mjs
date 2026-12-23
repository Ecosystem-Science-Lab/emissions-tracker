import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { greatCircleKm, legKg, loadFlightFactors, summarizeTravel, travelByMonth } from "../src/travel/flights.mjs";
import { entryKg, otherByMonth } from "../src/other.mjs";
import { monthlySeries, roundToSum, shownFigures } from "../src/report/series.mjs";
import { FACTORS, equivalents } from "../src/report/equivalents.mjs";
import { buildReport, publicReport } from "../src/report/build.mjs";
import { renderHtml } from "../src/report/html.mjs";
import { loadProjectConfig } from "../src/config.mjs";
import { main } from "../bin/emissions-tracker.mjs";
import { cli, homeEnv } from "./helpers.mjs";

const projectDir = fileURLToPath(new URL("fixtures/project/", import.meta.url));
const flights = await loadFlightFactors();
const travel = JSON.parse(await readFile(join(projectDir, "data", "travel.json"), "utf8"));
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
// Every command gets its own values: a home folder that does not exist, and a start folder.
const ctx = { env: homeEnv(join(tmpdir(), "et-report-home")), cwd: projectDir };
// otherByMonth gives objects without a prototype; deepEqual compares prototypes, so compare their JSON.
const plain = (v) => JSON.parse(JSON.stringify(v));
const cents = (n) => Math.round(n * 100) / 100;

test("flights: distances are symmetric, and unknown airports and cabins are reported", () => {
  near(greatCircleKm("JFK", "LHR", flights), greatCircleKm("LHR", "JFK", flights));
  assert.ok(Math.abs(greatCircleKm("JFK", "LHR", flights) - 5540) < 30, "about 5,540 km");
  assert.throws(() => greatCircleKm("JFK", "QQQ", flights), /Unknown airport QQQ/);
  assert.throws(() => legKg({ distance_km: 1, cabin: "steerage" }, 1, flights), /Unknown cabin/);
});

test("flights: one leg uses the DESNZ 2026 factors with and without RF, plus WTT", () => {
  const { pkm, kg } = legKg({ distance_km: 1000, cabin: "economy" }, 2, flights);
  assert.equal(pkm, 2000);
  near(kg.central, 2000 * (0.10916 + 0.01656));
  near(kg.low, 2000 * (0.06449 + 0.01656));
  assert.equal(kg.high, kg.central);
});

test("flights: legs count in their own month, legs after today are left out, and airports from the travel file are used", () => {
  const m = travelByMonth(travel, flights, "2026-12-13");
  assert.deepEqual(Object.keys(m).sort(), ["2025-09", "2025-10", "2026-02"]);
  assert.ok(Object.keys(travelByMonth(travel, flights, "2026-02-10")).includes("2026-02"), "February counts its first leg by the 10th");
  assert.ok(Object.keys(travelByMonth(travel, flights, "2099-01-01")).includes("2026-12"));
  const s = summarizeTravel(travel, flights, "2026-12-13");
  assert.equal(s.total.flights, 2 + 4);
  assert.deepEqual(s.trips.map((t) => t.countries), [["Brazil"], ["United States", "United Kingdom"]]);
});

test("other entries: a direct figure, or a quantity times a factor, by category and month", () => {
  assert.deepEqual(entryKg({ quantity: 4, kg_co2e_per_unit: 12.5 }), { low: 50, central: 50, high: 50 });
  assert.throws(() => entryKg({ category: "x", description: "bad" }), /needs kg_co2e/);
  const otherEntries = { entries: [{ date: "2026-02-10", category: "Hotel nights", kg_co2e: 5 }, { date: "2026-02-11", category: "Hotel nights", kg_co2e: 1 }, { date: "2027-01-01", category: "Later", kg_co2e: 9 }] };
  assert.deepEqual(plain(otherByMonth(otherEntries, "2026-12-31")), { "Hotel nights": { "2026-02": { low: 6, central: 6, high: 6 } } });
});

test("dates: a day that does not exist is left out of flights and other entries, a month alone still counts", () => {
  const trip = { trips: [{ id: "t", legs: [{ date: "2026-02-30", distance_km: 1000 }, { date: "2026-13-01", distance_km: 1000 }, { date: "2026-02-29", distance_km: 1000 }, { date: "2026-02-280", distance_km: 1000 }] }] };
  assert.deepEqual(travelByMonth(trip, flights, "2027-12-31"), {});
  const leap = { trips: [{ id: "t", legs: [{ date: "2028-02-29", distance_km: 1000 }] }] };
  assert.deepEqual(Object.keys(travelByMonth(leap, flights, "2028-12-31")), ["2028-02"]);
  const entries = { entries: [{ date: "2026-02-30", category: "H", kg_co2e: 1 }, { date: "2026-13", category: "H", kg_co2e: 2 }, { date: "2026-02", category: "H", kg_co2e: 4 }] };
  assert.deepEqual(plain(otherByMonth(entries, "2027-12-31")), { H: { "2026-02": { low: 4, central: 4, high: 4 } } });
});

test("rounding: years add up to the shown total where rounding one by one would not", () => {
  // Raw years 6,332.61 + 1,583.15 + 1,604.71 = 9,520.47. Rounded one by one they show 9,521.
  const r = (v) => ({ low: v * 0.6, central: v, high: v });
  const series = monthlySeries({ air: { "2023-03": r(1583.15), "2023-09": r(4749.46), "2024-05": r(1583.15), "2025-07": r(1604.71) } }, "2025-12");
  const shown = shownFigures(series);
  assert.equal(shown.totals.air.shown, 9520);
  assert.deepEqual(shown.years.map((y) => y.values.air), [6332, 1583, 1605]);
  assert.equal(shown.years.reduce((n, y) => n + y.values.air, 0), 9520);
  for (const y of shown.years) {
    const months = shown.months.filter((m) => m.month.startsWith(y.year));
    assert.equal(cents(months.reduce((n, m) => n + m.values.air, 0)), y.values.air, `months of ${y.year} add up`);
    assert.ok(y.low <= y.total && y.total <= y.high);
  }
  assert.deepEqual(roundToSum([0.5, 0.5, 0.5, 0.5], 0, 2), [1, 1, 0, 0]);
});

test("rounding: several sources keep their own decimal places, and every total is the sum of its parts", () => {
  const r = (v) => ({ low: v, central: v, high: v * 1.5 });
  const series = monthlySeries({ air: { "2026-01": r(1999.66), "2026-02": r(2013.79) }, ai: { "2026-01": r(3.456), "2026-02": r(1.234) }, hotel: { "2026-02": r(42.25) } }, "2026-03");
  const s = shownFigures(series);
  assert.deepEqual(s.sources, ["air", "ai", "hotel"]);
  assert.deepEqual(s.years[0].digits, { air: 0, ai: 2, hotel: 1 });
  for (const row of [...s.years, ...s.months]) assert.equal(row.total, cents(Object.values(row.values).reduce((a, b) => a + b, 0)));
  assert.deepEqual(s.months.map((m) => m.month), ["2026-01", "2026-02", "2026-03"], "January of the first year to the end month");
  assert.ok(!/\d\.\d{3,}/.test(JSON.stringify(s)), "no shown number has more than 2 decimals");
});

test("equivalents: car miles and months of one person's CO2, rounded to two significant figures", () => {
  assert.equal(FACTORS.car.value, 3.93e-4);
  const e = equivalents(5780);
  assert.match(e.sentence, /15,000 miles \(24,000 km\)/);
  assert.match(e.sentence, /about 15 months/);
  assert.equal(equivalents(0.1).sentence, null);
});

test("report: the public report and page carry rounded totals only, nothing about trips, places or calls", async () => {
  const cfg = await loadProjectConfig({ cwd: projectDir });
  const r = await buildReport(cfg, { today: "2026-12-13" });
  const pub = publicReport(r);
  assert.deepEqual(pub.sources, ["ai_use", "air_travel", "hotel_nights", "shipping", "car", "office"]);
  assert.equal(pub.labels.air_travel, "Air travel");
  assert.equal(pub.info.ai_use.model_requests, 2);
  assert.deepEqual(pub.info.office, { months_counted: 2 });
  assert.equal(pub.factors.car_epa, "2026-08");
  assert.equal(pub.labels.hotel_nights, "Hotel nights");
  assert.ok(!("details" in pub), "private details stay out");
  assert.ok(r.details.air_travel.trips.length === 2, "the owner still gets the trip lines");
  const text = JSON.stringify(pub) + renderHtml(pub);
  for (const secret of ["Fixture drive", "999", "ZZ101", "JFK", "LHR", "GRU", "XFS", "Fixture", "conference", "2025-09-14", "claude-opus", "gpt-5.4", "req-1", "s1\"", "room-night", "NRT"]) {
    assert.ok(!text.includes(secret), `the public report contains ${secret}`);
  }
  assert.ok(!/\d\.\d{4,}/.test(JSON.stringify(pub)), "no number with more than 3 decimals");
  assert.ok(!pub.months.some((m) => m.month === "2026-12" && m.total > 0), "the trip dated after today is not counted");
  const years = pub.years.map((y) => y.year);
  assert.deepEqual(years, ["2025", "2026"]);
  const sum = (src) => cents(pub.years.reduce((n, y) => n + y.values[src], 0));
  for (const s of pub.sources) assert.equal(sum(s), pub.totals[s].shown, `years of ${s} add up to its total`);
});

test("command line: report writes JSON and HTML for a project", async () => {
  const out = await mkdtemp(join(tmpdir(), "el-cli-"));
  const lines = [];
  // The folders do not exist yet; the command creates them.
  lines.push(...(await cli(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(out, "new", "r.json"), "--html", join(out, "pages", "site", "r.html")], ctx)).out);
  const pub = JSON.parse(await readFile(join(out, "new", "r.json"), "utf8"));
  assert.equal(pub.name, "Example Lab");
  const html = await readFile(join(out, "pages", "site", "r.html"), "utf8");
  assert.match(html, /Example Lab: Greenhouse Gas Emissions/);
  assert.match(html, /<a href="https:\/\/github\.com\/Ecosystem-Science-Lab\/emissions-tracker"[^>]*>emissions-tracker<\/a>/);
  assert.match(html, /Car travel/);
  const printed = [];
  printed.push(...(await cli(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-12-13"], ctx)).out);
  assert.ok(printed.some((l) => l.startsWith("  Total:")));
});

test("command line: the region of the AI use source changes the electricity part only", async () => {
  const run = async (source) => {
    const dir = await mkdtemp(join(tmpdir(), "el-region-"));
    await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", dir: join(projectDir, "data", "ai-use"), ...source }] }));
    await main(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], ctx);
    return { pub: JSON.parse(await readFile(join(dir, "r.json"), "utf8")), html: await readFile(join(dir, "r.html"), "utf8"), dir };
  };
  const world = await run({});
  const sweden = await run({ region: "azure:swedencentral" });
  const a = world.pub.info.ai_use;
  const b = sweden.pub.info.ai_use;
  assert.deepEqual(a.grid, { id: "WORLD", name: "World", g_co2e_per_kwh: 483.2, year: 2023 });
  assert.deepEqual(b.grid, { id: "SWE", name: "Sweden", g_co2e_per_kwh: 38.4, year: 2023 });
  assert.deepEqual(a.kwh, b.kwh);
  // Both requests are in the frontier class (gpt-5.4 by the dataset's "gpt-5" pattern):
  // output and fresh input 13,372,589.1 (Opus) and 685,780.2 (gpt-5.4) weighted tokens, and 169,426,209 cache-read tokens
  // at 0.0023 + 0.000026 x 2,000 = 0.0543 (both replies are above the limit of 2,000), divided by 1.339, at 0.87767 kWh per million.
  // The published kWh has the decimals that the page shows (one decimal from 10 kWh), so electricity is checked against 15.245.
  assert.equal(a.kwh.central, 15.2);
  near(a.kg_co2e_parts.electricity, 15.245 * 0.4832, 0.001);
  near(b.kg_co2e_parts.electricity, 15.245 * 0.0384, 0.001);
  for (const part of ["hardware", "construction", "training"]) assert.equal(a.kg_co2e_parts[part], b.kg_co2e_parts[part]);
  // Training: 213,207,643 tokens at 0.0128445 kg per million.
  near(a.kg_co2e_parts.training, 2.739, 0.0005);
  assert.match(world.html, /Of the emissions from AI use, data center electricity is 71%, model training is 26%, the manufacture of the servers is 2% and the construction of the data centers is 1%\. The grid factor is 0\.483 kg CO₂e per kWh \(World average, 2023\)\./);
  assert.match(world.html, /No AI company publishes the measured energy of its models/);
  assert.match(world.html, /<a href="https:\/\/arxiv\.org\/abs\/2612\.20495">Sreenivasa 2026<\/a>/);
  await assert.rejects(run({ region: "mars-1" }), /"mars-1" is not a region of factors\/grid-intensity\.json/);
  // A copy of the factor file from version 0.2 stops the report.
  await writeFile(join(world.dir, "old.json"), JSON.stringify({ version: "0.2.0", wh_per_million_tokens: { input: 390 }, grid: { kg_co2e_per_kwh: 0.3497 } }));
  await assert.rejects(run({ factors: join(world.dir, "old.json") }), /layout of version 0\.2 or earlier/);
  // A copy of the factor file with a missing or wrong field stops the report, with the file and the field in the message.
  const shippedFactors = JSON.parse(await readFile(new URL("../factors/ai-energy.json", import.meta.url), "utf8"));
  const broken = async (name, change, pattern) => {
    const copy = structuredClone(shippedFactors);
    change(copy);
    await writeFile(join(world.dir, `${name}.json`), JSON.stringify(copy));
    await assert.rejects(run({ factors: join(world.dir, `${name}.json`) }), pattern, name);
  };
  await broken("no-frontier", (f) => delete f.classes.frontier, /no-frontier\.json: classes\.frontier is missing/);
  await broken("both-grids", (f) => { f.grid = { id: "WORLD", kg_co2e_per_kwh: 0.25 }; }, /grid has both "id" and "kg_co2e_per_kwh"\. Remove "id" to use your own number/);
  await broken("no-match", (f) => { f.model_classes = [{ class: "small" }]; }, /Entry 1 of model_classes in .*no-match\.json needs "match"/);
  await broken("bad-range", (f) => { f.classes.mid.kwh_per_million_effective_tokens.high = "x"; }, /classes\.mid\.kwh_per_million_effective_tokens needs numbers/);
  await broken("bad-divisor", (f) => { f.token_weights.divisor = 0; }, /token_weights\.divisor needs a number above 0/);
  await broken("bad-reply-weight", (f) => { f.token_weights.cache_read_per_output_token.central = "x"; }, /token_weights\.cache_read_per_output_token needs numbers/);
  await broken("no-reply-limit", (f) => delete f.token_weights.max_reply_tokens, /token_weights\.max_reply_tokens needs a number of 0 or more/);
  await broken("no-reply-weight", (f) => delete f.token_weights.cache_read_per_output_token, /token_weights\.cache_read_per_output_token needs numbers/);
  await broken("half-class-weight", (f) => delete f.classes.frontier.cache_read_per_output_token, /classes\.frontier\.cache_read_per_output_token needs numbers/);
  await broken("bad-unmatched", (f) => { f.unmatched_model_class = "huge"; }, /unmatched_model_class must be one of/);
  await broken("reversed-range", (f) => { f.classes.small.kwh_per_million_effective_tokens = { low: 0.2, central: 0.1, high: 0.3 }; }, /classes\.small\.kwh_per_million_effective_tokens needs numbers of 0 or more, with low at most central/);
  await broken("negative-training", (f) => { f.classes.small.training_kg_co2e_per_million_billed_tokens = -1; }, /training_kg_co2e_per_million_billed_tokens needs a number of 0 or more/);
  await writeFile(join(world.dir, "null.json"), "null");
  await assert.rejects(run({ factors: join(world.dir, "null.json") }), /null\.json has the layout of version 0\.2 or earlier/);
  await writeFile(join(world.dir, "text.json"), "{ not json");
  await assert.rejects(run({ factors: join(world.dir, "text.json") }), /text\.json is not valid JSON/);
  // The modelClasses setting must be a list of entries with a pattern that compiles and a class, and has no multiplier.
  await assert.rejects(run({ modelClasses: {} }), /"modelClasses" in the settings must be a list/);
  await assert.rejects(run({ modelClasses: [{ match: "(", class: "small" }] }), /Entry 1 of modelClasses in the settings has a "match" that is not a regular expression/);
  await assert.rejects(run({ modelClasses: [{ match: "x", class: "small", multiplier: 0.2 }] }), /Remove it: "class" replaces it/);
});

test("command line: the AI sentence gives whole percents that add up to 100", async () => {
  // One Opus request (frontier class), central case, at the world grid of 0.4832 kg CO2e per kWh.
  // Effective tokens: (2,000 + 0.30 x 20,000 + W x 200,000) / 1.339 with W = 0.0023 + 0.000026 x 2,000 = 0.0543: 14,085.1, so 0.0140851 million.
  // Electricity 0.0140851 x 0.87767 x 0.4832 = 0.005973 kg. Hardware x 0.0128425 = 0.000181. Construction x 0.00560246 = 0.0000789.
  // Training: 222,000 billed tokens x 0.0128445 per million = 0.002852. Total 0.009085 kg: shares 65.8, 31.4, 2.0 and 0.9.
  const dir = await mkdtemp(join(tmpdir(), "el-share-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), JSON.stringify({ id: "a", request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "claude-opus-5-5", input: 20000, cache_write: 0, cache_read: 200000, output: 2000, tool: "claude-code", source: "claude-code" }) + "\n");
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  await main(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], ctx);
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  // The shown parts have 3 decimals (0.006, 0.003, 0 and 0), too coarse for percents, so the percents come from the unrounded parts.
  assert.deepEqual(pub.info.ai_use.kg_co2e_parts, { electricity: 0.006, hardware: 0, construction: 0, training: 0.003 });
  assert.deepEqual(pub.info.ai_use.kg_co2e_share_percent, { electricity: 66, hardware: 2, construction: 1, training: 31 });
  assert.match(await readFile(join(dir, "r.html"), "utf8"), /data center electricity is 66%, model training is 31%, the manufacture of the servers is 2% and the construction of the data centers is 1%\./);
});

test("command line: cached history costs more with a longer reply, up to a limit, and a copy of an earlier factor file keeps its fixed weight", async () => {
  // kWh = (output + W x 10 billion cache read) / 1.339 / 1,000,000 x kWh per million.
  // Frontier: 0.87767 and W = 0.0023 + 0.000026 x reply. Small: 0.0719732 and W = 0.011 + 0.000125 x reply.
  const run = async (row, factors = null) => {
    const dir = await mkdtemp(join(tmpdir(), "el-reply-"));
    await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
    const base = { id: "a", request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "claude-opus-5-5", session: "s1", input: 0, cache_write: 0, cache_read: 1e10, tool: "claude-code", source: "claude-code" };
    await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), JSON.stringify({ ...base, ...row }) + "\n");
    if (factors) await writeFile(join(dir, "f.json"), JSON.stringify(factors));
    await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", ...(factors ? { factors: join(dir, "f.json") } : {}) }] }));
    await main(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(dir, "r.json")], ctx);
    return JSON.parse(await readFile(join(dir, "r.json"), "utf8")).info.ai_use.kwh.central;
  };
  const kwh = (output, w, perMillion = 0.87767) => ((output + w * 1e10) / 1.339 / 1e6) * perMillion;
  near(await run({ output: 100 }), kwh(100, 0.0049), 0.051);
  near(await run({ output: 100, model: "claude-haiku-5-5" }), kwh(100, 0.0235, 0.0719732), 0.051);
  near(await run({ output: 1000 }), kwh(1000, 0.0283), 0.51);
  near(await run({ output: 1000, model: "claude-haiku-5-5" }), kwh(1000, 0.136, 0.0719732), 0.051);
  // The reply counts up to 2,000 tokens, so a row that adds up many requests does not multiply its totals.
  near(await run({ output: 50000 }), kwh(50000, 0.0543), 0.51);
  // A session total has no reply length and takes 256 tokens, also when its output is less.
  near(await run({ id: "unlogged:s1:claude-opus-5-5", request_id: null, output: 40, unlogged: true }), kwh(40, 0.008956), 0.051);
  near(await run({ id: "unlogged:s1:claude-opus-5-5", request_id: null, output: 50000, unlogged: true }), kwh(50000, 0.008956), 0.051);
  const old = JSON.parse(await readFile(new URL("../factors/ai-energy.json", import.meta.url), "utf8"));
  old.token_weights = { output: 1, input: 0.3, cache_write: 0.3, cache_read: { low: 0.02, central: 0.05, high: 0.1 }, divisor: 1.339 };
  for (const c of Object.values(old.classes)) if (typeof c === "object") { delete c.cache_read; delete c.cache_read_per_output_token; }
  near(await run({ output: 1000 }, old), kwh(1000, 0.05), 0.51);
});

test("command line: the first example of the dataset's README gives the result of the dataset's calculator", async () => {
  // gpt-4o (mid class) on Azure Sweden Central, 10 million input and 2 million output tokens. The dataset's calculator
  // gives 0.0871292 kg CO2e and a high case of 0.114365 (CHANGELOG of dataset v3.1.0). The request below has 1,000 times
  // the tokens, so the report shows more digits: 87.1 kg and 114 kg.
  const dir = await mkdtemp(join(tmpdir(), "el-example-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), JSON.stringify({ id: "a", request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "gpt-4o", input: 10e9, cache_write: 0, cache_read: 0, output: 2e9, tool: "codex", source: "codex" }) + "\n");
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", region: "azure:swedencentral" }] }));
  await main(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(dir, "r.json")], ctx);
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  // Effective tokens: (2e9 + 0.30 x 10e9) / 1.339 = 3,734.13 million.
  // Electricity: 3,734.13 x 0.235694 kWh = 880.11 kWh, at 0.0384 kg per kWh. Hardware: x 0.00334385. Construction: x 0.00150451.
  // Training: 12,000 million tokens x 0.00293425.
  const parts = pub.info.ai_use.kg_co2e_parts;
  assert.equal(pub.info.ai_use.kwh.central, 880);
  near(parts.electricity, 33.796, 0.001);
  near(parts.hardware, 12.486, 0.001);
  near(parts.construction, 5.618, 0.001);
  near(parts.training, 35.211, 0.001);
  near(parts.electricity + parts.hardware + parts.construction + parts.training, 87.1, 0.05);
  // High case: 3,734.13 x (0.0384 x 0.389395 + 0.00417981 + 0.00205708) + 35.211 = 114.3.
  near(pub.totals.ai_use.high, 114, 0.5);
  near(pub.totals.ai_use.shown, 87, 0.5);
});

test("command line: report names a model that no class pattern matches, until modelClasses places it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-unplaced-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), JSON.stringify({ id: "a", request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "my-new-model", input: 1000000, cache_write: 0, cache_read: 0, output: 500000, tool: "claude-code", source: "claude-code" }) + "\n");
  const run = async (source) => {
    await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", ...source }] }));
    const lines = [];
    lines.push(...(await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], ctx)).out);
    return lines;
  };
  // Frontier class: (500,000 + 0.30 x 1,000,000) / 1.339 effective tokens at 0.4425 kg per million, plus training on 1.5 million tokens.
  const unplaced = await run({});
  assert.ok(unplaced.includes("  AI use: 0.28 kg CO2e (0.11 to 0.45)"), unplaced.join("\n"));
  assert.ok(unplaced.some((l) => l.startsWith("No model class matches: my-new-model. The report uses the frontier class for these models.")));
  const placed = await run({ modelClasses: [{ match: "^my-new-model", class: "small" }] });
  assert.ok(placed.includes("  AI use: 0.02 kg CO2e (0.01 to 0.04)"), placed.join("\n"));
  assert.ok(!placed.some((l) => l.startsWith("No model class matches")));
  // The note also appears when the report goes to a file.
  const toFile = [];
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  toFile.push(...(await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--html", join(dir, "r.html")], ctx)).out);
  assert.ok(toFile.some((l) => l.startsWith("No model class matches: my-new-model")), toFile.join("\n"));
});

test("command line: a request dated after the report date is left out, and one request reads as singular", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-today-"));
  const lines = [];
  lines.push(...(await cli(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-01-01", "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], ctx)).out);
  const ai = JSON.parse(await readFile(join(dir, "r.json"), "utf8")).info.ai_use;
  // Only the Opus request of 2025-11-10 counts: 2,906 + 42,455,481 + 81,519,057 + 635,073 tokens. The request of 2026-01-10 is later.
  assert.equal(ai.model_requests, 1);
  assert.equal(ai.tokens, 2906 + 42455481 + 81519057 + 635073);
  assert.match(await readFile(join(dir, "r.html"), "utf8"), /AI use was 1 model request, 124,612,517 tokens/);
  const printed = [];
  printed.push(...(await cli(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-01-01"], ctx)).out);
  assert.ok(printed.includes("AI use: 1 model request, 124,612,517 tokens."), printed.join("\n"));
});

test("command line: models named __proto__ and constructor are reported, and do not break the summary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-proto-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  const row = (id, model) => JSON.stringify({ id, request_id: id, ts: "2026-03-01T10:00:00.000Z", model, input: 1000, cache_write: 0, cache_read: 0, output: 500, tool: "__proto__", source: "claude-code" });
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), `${row("a", "__proto__")}\n${row("b", "constructor")}\n`);
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  const lines = [];
  lines.push(...(await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(dir, "r.json")], ctx)).out);
  assert.ok(lines.some((l) => l.startsWith("No model class matches: __proto__, constructor.")), lines.join("\n"));
  const text = await readFile(join(dir, "r.json"), "utf8");
  assert.equal(JSON.parse(text).info.ai_use.model_requests, 2);
  assert.ok(!text.includes("__proto__") && !text.includes("constructor"), "model and tool names stay out of the public report");
});

test("command line: an ai-use source with another key still gives the unmatched-model line and the AI Use section", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-key-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), JSON.stringify({ id: "a", request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "my-new-model", input: 1000, cache_write: 0, cache_read: 0, output: 500, tool: "claude-code", source: "claude-code" }) + "\n");
  // A source of the user's with its own info, which has model_requests and no tokens or kWh, is not an AI source.
  await writeFile(join(dir, "mine.mjs"), 'export default { name: "mine", async load() { return [{ key: "mine", label: "Mine", months: { "2026-01": { low: 1, central: 1, high: 1 } }, info: { model_requests: 12 } }]; } };\n');
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", key: "ai" }, { module: "./mine.mjs" }] }));
  const lines = [];
  lines.push(...(await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], ctx)).out);
  assert.ok(lines.includes("AI use: 1 model request, 1,500 tokens."), lines.join("\n"));
  assert.ok(!lines.some((l) => l.includes("12 model")), "the source of the user's is not an AI source");
  assert.ok(lines.some((l) => l.startsWith("No model class matches: my-new-model")), lines.join("\n"));
  await main(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--html", join(dir, "r.html")], ctx);
  assert.match(await readFile(join(dir, "r.html"), "utf8"), /<h2>AI Use<\/h2>/);
});

test("command line: two or more ai-use sources each give their own AI use line and page paragraph, by label", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-two-ai-"));
  const row = (id) => JSON.stringify({ id, request_id: id, ts: "2026-03-01T10:00:00.000Z", model: "claude-opus-5-5", input: 1000, cache_write: 0, cache_read: 0, output: 500, tool: "claude-code", source: "claude-code" });
  const put = async (sub, ids) => {
    await mkdir(join(dir, sub, "requests"), { recursive: true });
    await writeFile(join(dir, sub, "requests", "a.jsonl"), ids.map(row).join("\n") + "\n");
  };
  await put("lab", ["l1"]);
  await put("home", ["h1", "h2"]);
  await put("cloud", ["c1", "c2", "c3"]);
  await put("blank", ["b1"]);
  // A source of the user's whose key is an inherited property name and which has requests and no emissions.
  await writeFile(join(dir, "ai-like.mjs"), 'export default { name: "ai-like", async load() { return [{ key: "constructor", label: "Mine", months: {}, info: { model_requests: 2, tokens: 10, kwh: { low: 0, central: 0, high: 0 } } }]; } };\n');
  // ai_home and ai_cloud have no label, so both have the default label "AI use" and each line adds its key.
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [
    { module: "ai-use", dir: "lab", key: "ai_lab", label: "Lab AI use" },
    { module: "ai-use", dir: "home", key: "ai_home" },
    { module: "ai-use", dir: "cloud", key: "ai_cloud" },
    { module: "ai-use", dir: "blank", key: "ai_blank", label: "" },
    { module: "./ai-like.mjs" },
  ] }));
  const args = ["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"];
  const { out } = await cli(args, ctx);
  assert.ok(out.includes("Lab AI use: 1 model request, 1,500 tokens."), out.join("\n"));
  assert.ok(out.includes("AI use (ai_home): 2 model requests, 3,000 tokens."), out.join("\n"));
  assert.ok(out.includes("AI use (ai_cloud): 3 model requests, 4,500 tokens."), out.join("\n"));
  assert.ok(out.includes("ai_blank: 1 model request, 1,500 tokens."), out.join("\n"));
  assert.ok(out.includes("constructor: 2 model requests, 10 tokens."), out.join("\n"));
  assert.ok(!out.some((l) => l.includes("native code")), out.join("\n"));
  await cli([...args, "--html", join(dir, "r.html")], ctx);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.ok(html.includes("<p>ai_blank was 1 model request"));
  assert.equal(html.split("<h2>AI Use</h2>").length - 1, 1);
  assert.match(html, /<p>Lab AI use was 1 model request, 1,500 tokens and .*Of the emissions from Lab AI use, /);
  assert.match(html, /<p>AI use \(ai_home\) was 2 model requests, 3,000 tokens and .*Of the emissions from AI use \(ai_home\), /);
  assert.match(html, /<p>AI use \(ai_cloud\) was 3 model requests, 4,500 tokens and /);
  assert.equal(html.split("No AI company publishes").length - 1, 1);
});

test("command line: two sources of one type each have their own name in the totals, the notes and the page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-two-name-"));
  const row = (id, extra) => JSON.stringify({ id, request_id: id, ts: "2026-03-01T10:00:00.000Z", model: "claude-opus-5-5", input: 1000, cache_write: 0, cache_read: 0, output: 500, tool: "claude-code", source: "claude-code", ...extra });
  for (const sub of ["a", "b"]) await mkdir(join(dir, sub, "requests"), { recursive: true });
  await writeFile(join(dir, "a", "requests", "a.jsonl"), row("a1") + "\n");
  await writeFile(join(dir, "b", "requests", "a.jsonl"), [row("b1", { ts: "bad" }), row("b2", { model: "mystery-model" })].join("\n") + "\n");
  const trip = JSON.stringify({ trips: [{ id: "t", purpose: "Visit", travellers: 1, legs: [{ date: "2026-03-05", from: "LHR", to: "JFK", cabin: "economy" }] }] });
  await writeFile(join(dir, "t1.json"), trip);
  await writeFile(join(dir, "t2.json"), trip);
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [
    { module: "ai-use", dir: "a", key: "ai_a" },
    { module: "ai-use", dir: "b", key: "ai_b" },
    { module: "air-travel", file: "t1.json", key: "t1" },
    { module: "air-travel", file: "t2.json", key: "t2" },
  ] }));
  // A blank label shows the key, and a label that is a number shows as text, also in the note of its source.
  const [a, b, t1] = JSON.parse(await readFile(config, "utf8")).sources;
  await writeFile(join(dir, "blank.json"), JSON.stringify({ sources: [{ ...a, label: "" }, { ...b, label: 5 }, { ...t1, label: "" }] }));
  const blankArgs = ["report", "--config", join(dir, "blank.json"), "--today", "2026-12-10"];
  const blank = JSON.parse((await cli([...blankArgs, "--json", "-"], ctx)).out.join("\n"));
  assert.deepEqual(blank.labels, { ai_a: "ai_a", ai_b: "5", t1: "t1" });
  assert.ok((await cli(blankArgs, ctx)).out.includes("5: The report leaves out 1 AI request that has no valid time."));
  const args = ["report", "--config", config, "--today", "2026-12-10"];
  const { out } = await cli(args, ctx);
  for (const name of ["Air travel (t1)", "Air travel (t2)", "AI use (ai_a)", "AI use (ai_b)"]) assert.ok(out.some((l) => l.startsWith(`  ${name}: `)), out.join("\n"));
  assert.ok(out.includes("AI use (ai_b): The report leaves out 1 AI request that has no valid time."), out.join("\n"));
  assert.ok(out.some((l) => l.startsWith("AI use (ai_b): No model class matches: mystery-model.")), out.join("\n"));
  const pub = JSON.parse((await cli([...args, "--json", "-"], ctx)).out.join("\n"));
  assert.deepEqual(pub.labels, { ai_a: "AI use (ai_a)", ai_b: "AI use (ai_b)", t1: "Air travel (t1)", t2: "Air travel (t2)" });
  await cli([...args, "--html", join(dir, "r.html")], ctx);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.ok(html.includes('<th scope="col">Air travel (t1)</th>'), "the year table header");
  assert.ok(html.includes("<span>Air travel (t2)</span></div>"), "a card");
  assert.ok(html.includes("</i>AI use (ai_b)</span>"), "the legend");
});

test("command line: a request with no valid time is left out of every AI figure and counted", async () => {
  // One request of 1,000,000 output tokens on claude-opus-5-5 (frontier): 1,000,000 / 1.339 = 746,826 effective tokens, so 0.746826 million.
  // Electricity 0.746826 x 0.87767 x 0.4832 = 0.31672 kg. Hardware x 0.0128425 = 0.009591. Construction x 0.00560246 = 0.004184.
  // Training 1 million tokens x 0.0128445 = 0.012845. Total 0.34334 kg a request, so 1.03 kg for 3.
  const dir = await mkdtemp(join(tmpdir(), "el-undated-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  const row = (id, ts) => JSON.stringify({ id, request_id: id, ...(ts === undefined ? {} : { ts }), model: "claude-opus-5-5", input: 0, cache_write: 0, cache_read: 0, output: 1000000, tool: "claude-code", source: "claude-code" });
  const rows = [row("a", "2026-02-10T10:00:00.000Z"), row("b", "2026-03-10T10:00:00.000Z"), row("c", "2026-04-10T10:00:00.000Z"), row("d"), row("e"), row("f", "garbage"), row("g", "Sat, 13 Dec 2025 10:00:00 GMT"), row("x", "2026-02-30T10:00:00Z"), row("y", "2026-04-31T10:00:00Z")];
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), rows.join("\n") + "\n");
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  const config = join(dir, "emissions-tracker.json");
  const lines = [];
  lines.push(...(await cli(["report", "--config", config, "--today", "2026-12-31", "--json", join(dir, "r.json")], ctx)).out);
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  const ai = pub.info.ai_use;
  assert.deepEqual([ai.model_requests, ai.tokens, ai.undated_model_requests], [3, 3000000, 6]);
  assert.equal(pub.totals.ai_use.shown, 1.03);
  near(Object.values(ai.kg_co2e_parts).reduce((a, b) => a + b, 0), 1.03, 0.002);
  // 2026-02-30 and 2026-04-31 are not real days: they are not counted in February or April.
  const monthTotal = (m) => pub.months.find((x) => x.month === m)?.total ?? 0;
  near(monthTotal("2026-02"), 0.34334, 0.01);
  near(monthTotal("2026-04"), 0.34334, 0.01);
  assert.ok(lines.includes("The report leaves out 6 AI requests that have no valid time."), lines.join("\n"));
  const screen = [];
  screen.push(...(await cli(["report", "--config", config, "--today", "2026-12-31"], ctx)).out);
  assert.ok(screen.includes("The report leaves out 6 AI requests that have no valid time."), screen.join("\n"));
  // Before every request: nothing is recorded, and the line still appears.
  const early = [];
  early.push(...(await cli(["report", "--config", config, "--today", "2026-01-01"], ctx)).out);
  assert.equal(early[0], "No emissions recorded up to 2026-01-01.");
  assert.ok(early.includes("The report leaves out 6 AI requests that have no valid time."), early.join("\n"));
  await main(["report", "--config", config, "--today", "2026-01-01", "--html", join(dir, "e.html")], ctx);
  assert.ok(!(await readFile(join(dir, "e.html"), "utf8")).includes("<h2>AI Use</h2>"));
  // The date of a request is the first 10 characters of its time as written.
  await writeFile(join(dir, "data", "ai-use", "requests", "b.jsonl"), row("h", "2026-05-31T23:30:00-02:00") + "\n");
  await main(["report", "--config", config, "--today", "2026-12-31", "--json", join(dir, "r2.json")], ctx);
  const withMay = JSON.parse(await readFile(join(dir, "r2.json"), "utf8"));
  assert.ok(withMay.months.some((m) => m.month === "2026-05" && m.total > 0), "the request of 2026-05-31 is in May");
  assert.ok(!withMay.months.some((m) => m.month === "2026-06" && m.total > 0));
});

test("command line: a record with no model is left out of every AI figure and counted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-nomodel-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  const base = { input: 0, cache_write: 0, cache_read: 0, output: 1000000, tool: "claude-code", source: "claude-code" };
  const row = (id, extra) => JSON.stringify({ id, request_id: id, ts: "2026-02-10T10:00:00.000Z", ...base, ...extra });
  const rows = [row("a", { model: "claude-opus-5-5" }), row("b", { model: "claude-opus-5-5", ts: "2026-03-10T10:00:00.000Z" }), row("c"), row("d", { model: "" }), row("e", { ts: undefined })];
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), rows.join("\n") + "\n");
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  const config = join(dir, "emissions-tracker.json");
  const line = "The report leaves out 3 AI records that have no model name.";
  const lines = [];
  lines.push(...(await cli(["report", "--config", config, "--today", "2026-12-31", "--json", join(dir, "r.json")], ctx)).out);
  const ai = JSON.parse(await readFile(join(dir, "r.json"), "utf8")).info.ai_use;
  assert.deepEqual([ai.model_requests, ai.records_without_model, ai.undated_model_requests], [2, 3, 0]);
  assert.ok(lines.includes(line), lines.join("\n"));
  const screen = [];
  screen.push(...(await cli(["report", "--config", config, "--today", "2026-12-31"], ctx)).out);
  assert.ok(screen.includes(line), screen.join("\n"));
  // The live store of a collector is the second input.
  await mkdir(join(dir, "live"), { recursive: true });
  await writeFile(join(dir, "live", "events.jsonl"), row("f") + "\n");
  await writeFile(config, JSON.stringify({ sources: [{ module: "ai-use", liveStore: "live" }] }));
  const withLive = [];
  withLive.push(...(await cli(["report", "--config", config, "--today", "2026-12-31"], ctx)).out);
  assert.ok(withLive.includes("The report leaves out 4 AI records that have no model name."), withLive.join("\n"));
});

test("command line: report stops on an option that a built-in source does not accept", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", path: "data/travel.json" }] }));
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], ctx), /"air-travel" does not accept the option "path"\. It accepts: key, label, file/);
});

test("command line: report stops on an option named load, which a module object would use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", load: true, folder: "x" }] }));
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], ctx), /does not accept the option "load"/);
});

test("command line: report stops with the system error for a travel file that exists and cannot be read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-eisdir-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json" }] }));
  await mkdir(join(dir, "travel.json")); // a folder where the file belongs
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], ctx), /EISDIR/);
});

test("command line: report stops on a settings, travel, activity or flight factors file that is not valid JSON, and quotes no text of the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-json-"));
  await writeFile(join(dir, "emissions-tracker.json"), '{ "name": "Lab", }');
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], ctx), /emissions-tracker\.json is not valid JSON/);
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json" }] }));
  await writeFile(join(dir, "travel.json"), '{ "trips": [ { "legs": ] }');
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], ctx), /travel\.json is not valid JSON/);
  const quoted = async (re) => {
    const err = await main(["report", "--config", join(dir, "emissions-tracker.json")], ctx).then(() => null, (e) => e);
    assert.match(err?.message ?? "", re);
    assert.doesNotMatch(err.message, /sk-FAKE/);
  };
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "activity", key: "car", file: "car.json", kg_co2e_per_unit: 0.3 }] }));
  await writeFile(join(dir, "car.json"), '{ "entries": [ { "note": sk-FAKE-TOKEN-0123456789 } ] }');
  await quoted(/car\.json is not valid JSON/);
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json", flightFactors: "ff.json" }] }));
  await writeFile(join(dir, "travel.json"), '{ "trips": [] }');
  await writeFile(join(dir, "ff.json"), '{ "version": sk-FAKE-TOKEN-0123456789 }');
  await quoted(/ff\.json is not valid JSON/);
});

test("command line: report gives the line and column of each JSON syntax error in a travel file, and quotes no text of the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-json-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json" }] }));
  const cases = [
    ["value without quotes", '{\n  "trips": [ { "note": sk-FAKE-TOKEN-0123456789 } ]\n}', 2, 24],
    ["comma before ]", '{\n  "trips": [\n    {},\n  ]\n}', 4, 3],
    ["comma before }", '{\n  "trips": [],\n}', 3, 1],
    ["missing comma", '{\n  "trips": []\n  "airports": {}\n}', 3, 3],
    ["single quotes", "{\n  'trips': []\n}", 2, 3],
    ["truncated file", '{\n  "trips": [', 2, 13],
    ["comment", '{\n  // trips\n  "trips": []\n}', 2, 3],
    ["byte order mark", '\ufeff{ "trips": [] }', 1, 1],
    ["empty file", "", 1, 1],
    ["Windows line breaks", '{\r\n  "trips": [\r\n    {},\r\n  ]\r\n}', 4, 3],
    ["bad escape in a string", '{ "trips": [], "note": "a\\qb" }', 1, 27],
    ["leading zero", '{ "trips": [01] }', 1, 14],
    ["misspelled literal", '{ "trips": [tru] }', 1, 16],
    ["text after the value", '{ "trips": [] } x', 1, 17],
    ["lone CR line breaks", '{\r  "trips": [],\r}', 3, 1],
    ["bad unicode escape", '{ "trips": [], "note": "a\\u12G4" }', 1, 30],
    ["exponent with no digits", '{ "trips": [1e] }', 1, 15],
    ["raw tab in a string", '{ "trips": [], "note": "a\tb" }', 1, 26],
    ["very deep nesting", "[".repeat(100000), 1, 100001],
  ];
  for (const [name, text, line, column] of cases) {
    await writeFile(join(dir, "travel.json"), text);
    const err = await main(["report", "--config", join(dir, "emissions-tracker.json")], ctx).then(() => null, (e) => e);
    assert.equal(err?.message, `${join(dir, "travel.json")} is not valid JSON (line ${line}, column ${column})`, name);
    assert.doesNotMatch(err.message, /sk-FAKE|trips/, name);
  }
});

test("command line: serve --report stops before it starts a server when the settings are wrong", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-serve-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", path: "x" }] }));
  const env = { ...homeEnv(join(dir, "home")), EMISSIONS_TRACKER_TOKEN: "t" };
  await assert.rejects(main(["serve", "--report", "--store", join(dir, "store"), "--project", "*", "--port", "0", "--config", join(dir, "emissions-tracker.json")], { env, cwd: dir }), /does not accept the option "path"/);
});

test("command line: collect stops on an option that the AI use source does not accept, before it writes a file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ match: "no-project-has-this-name", sources: [{ module: "ai-use", folder: "private-ai" }] }));
  await assert.rejects(main(["collect", "--config", join(dir, "emissions-tracker.json")], { env: homeEnv(join(dir, "home")), cwd: dir }), /"ai-use" does not accept the option "folder"\. It accepts: key, label, dir/);
  assert.deepEqual(await readdir(dir), ["emissions-tracker.json"], "no file or folder was written");
});

test("command line: report --json - writes the JSON to the output stream the caller gives, and nothing to the error stream", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-stream-"));
  await writeFile(join(dir, "emissions-tracker.json"), "{}");
  const { out, err } = await cli(["report", "--json", "-", "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  assert.deepEqual(err, []);
  const pub = JSON.parse(out.join("\n"));
  assert.equal(pub.as_of, "2026-12-13");
});

test("command line: report --json - sends the notes and every other message to the error stream, so the output stays valid JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-notes-err-"));
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  const row = { request_id: "q1", ts: "2026-03-01T10:00:00.000Z", model: "my-new-model", input: 1000, cache_write: 0, cache_read: 0, output: 500, tool: "claude-code", source: "claude-code" };
  const undated = { ...row, request_id: "q2", ts: undefined };
  await writeFile(join(dir, "data", "ai-use", "requests", "a.jsonl"), [{ id: "a", ...row }, { id: "b", ...undated }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use" }] }));
  const html = join(dir, "r.html");
  const both = await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", "-", "--html", html], ctx);
  assert.equal(JSON.parse(both.out.join("\n")).info.ai_use.model_requests, 1);
  assert.ok(both.err.some((l) => l.startsWith("No model class matches: my-new-model")), both.err.join("\n"));
  assert.ok(both.err.some((l) => l.includes("has no valid time")), both.err.join("\n"));
  assert.ok(both.err.includes(`Wrote ${html}`), both.err.join("\n"));
  // The same lines go to standard output when standard output holds no JSON.
  const text = await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], ctx);
  assert.deepEqual(text.err, []);
  assert.ok(text.out.some((l) => l.startsWith("No model class matches")));
  // The missing-settings-file message also goes to the error stream.
  const empty = await mkdtemp(join(tmpdir(), "el-notes-none-"));
  const none = await cli(["report", "--today", "2026-12-13", "--json", "-"], { ...ctx, cwd: empty });
  JSON.parse(none.out.join("\n"));
  assert.ok(none.err.some((l) => l.startsWith("No emissions-tracker.json found")), none.err.join("\n"));
});

test("command line: a category named like an Object.prototype member is its own line and leaks into no other", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-proto-"));
  const entry = (category, kg) => ({ date: "2026-03-01", category, kg_co2e: kg });
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries: [entry("__proto__", 100), entry("constructor", 7), entry("Hotel nights", 5)] }));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const { out } = await cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  const text = out.join("\n");
  assert.match(text, /__proto__: 100 kg CO2e/);
  assert.match(text, /constructor: 7\.00 kg CO2e/);
  assert.match(text, /Hotel nights: 5\.00 kg CO2e/);
  assert.match(text, /Total: 112 kg CO2e/);
  assert.equal({}["2026-03"], undefined, "no month was written onto Object.prototype");
});

test("command line: push with a collector URL that ends in very many slashes fails at once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-slash-"));
  const started = Date.now();
  await assert.rejects(
    cli(["push", "--endpoint", `${"/".repeat(200_000)}x`, "--match", "none", "--tools", "claude"], { env: homeEnv(join(dir, "home")), cwd: dir }),
    /Not a collector URL/,
  );
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test("command line: the source keys __proto__ and all stop the report with a clear error, and constructor still reports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-key-"));
  await writeFile(join(dir, "car.csv"), "date,quantity\n2026-03-01,10\n");
  const run = (key) => writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "activity", key, label: "Car", file: "car.csv", unit: "mile", kg_co2e_per_unit: 0.4 }] }))
    .then(() => cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir }));
  await assert.rejects(run("__proto__"), /"__proto__".*reserved/);
  await assert.rejects(run("all"), /"all".*grand total/);
  assert.match((await run("constructor")).out.join("\n"), /Car: 4\.00 kg CO2e/);
});

test("command line: an airport or cabin named like an Object.prototype member is unknown, as any other unknown value is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-air-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json" }] }));
  const run = async (leg) => {
    await writeFile(join(dir, "travel.json"), JSON.stringify({ trips: [{ id: "t", legs: [{ date: "2026-03-01", from: "JFK", to: "LHR", ...leg }] }] }));
    return cli(["report", "--config", join(dir, "emissions-tracker.json"), "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  };
  await assert.rejects(run({ from: "constructor" }), /Unknown airport constructor/);
  await assert.rejects(run({ to: "toString" }), /Unknown airport toString/);
  await assert.rejects(run({ cabin: "toString" }), /Unknown cabin "toString"/);
});

/** Write one Claude Code log line with this many output tokens into a temporary home, and run `collect` and `report` on it. */
async function kwhRun(output, kwh = null) {
  const dir = await mkdtemp(join(tmpdir(), "el-kwh-"));
  const env = homeEnv(join(dir, "home"));
  const proj = join(env.CLAUDE_CONFIG_DIR, "projects", "-home-dev-code-my-project");
  await mkdir(proj, { recursive: true });
  const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: output };
  const line = { type: "assistant", requestId: "req_1", timestamp: "2026-03-01T10:00:00.000Z", sessionId: "s1", cwd: "/home/dev/code/my-project", message: { id: "m1", model: "claude-opus-5-5", role: "assistant", usage } };
  await writeFile(join(proj, "s1.jsonl"), JSON.stringify(line) + "\n");
  const config = join(dir, "emissions-tracker.json");
  const source = { module: "ai-use" };
  if (kwh) {
    // A copy of the factors where one million output tokens are exactly one million effective tokens, and every class has these kWh per million.
    const factors = JSON.parse(await readFile(fileURLToPath(new URL("../factors/ai-energy.json", import.meta.url)), "utf8"));
    factors.token_weights.divisor = 1;
    for (const c of Object.values(factors.classes).filter((c) => typeof c === "object")) c.kwh_per_million_effective_tokens = kwh;
    source.factors = join(dir, "factors.json");
    await writeFile(source.factors, JSON.stringify(factors));
  }
  await writeFile(config, JSON.stringify({ match: "my-project", sources: [source] }));
  const collect = await cli(["collect", "--config", config, "--tools", "claude", "--label", "a"], { env, cwd: dir });
  await cli(["report", "--config", config, "--today", "2026-12-13", "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], { env, cwd: dir });
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  const html = await readFile(join(dir, "r.html"), "utf8");
  const page = html.match(/tokens and (.*?) kWh of data center electricity \(range (.*?) to (.*?)\)/);
  return { collect: collect.out.find((l) => l.startsWith("Electricity, kWh")), kg: collect.out.find((l) => l.startsWith("Emissions, kg CO2e")), page: `${page[1]} (${page[2]} to ${page[3]})`, json: pub.info.ai_use.kwh };
}

test("kWh: collect, the report page and the JSON print the same digits, chosen from the rounded value", async () => {
  const cases = [
    [152488281, "100 (33 to 165)", { low: 33, central: 100, high: 165 }],
    [15255572, "10.0 (3.3 to 16.5)", { low: 3.3, central: 10, high: 16.5 }],
    [500, "0.00033 (0.00011 to 0.00054)", { low: 0.00011, central: 0.00033, high: 0.00054 }],
  ];
  for (const [output, text, json] of cases) {
    const r = await kwhRun(output);
    assert.equal(r.collect, `Electricity, kWh: ${text}`, `collect, ${output} tokens`);
    assert.equal(r.page, text, `page, ${output} tokens`);
    assert.deepEqual(r.json, json, `JSON, ${output} tokens`);
  }
});

test("report: a total that rounds up to 10 kg shows its years with one decimal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-round-"));
  const entry = (date, kg) => ({ date, category: "Hotel", kg_co2e: kg });
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries: [entry("2025-03-01", 4.331), entry("2026-03-01", 5.665)] }));
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const env = homeEnv(join(dir, "home"));
  const args = ["report", "--config", config, "--today", "2026-12-13"];
  const { out } = await cli(args, { env, cwd: dir });
  await cli([...args, "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], { env, cwd: dir });
  const text = out.join("\n");
  assert.match(text, /Total: 10\.0 kg CO2e/);
  assert.match(text, /2025: 4\.3 kg CO2e/);
  assert.match(text, /2026: 5\.7 kg CO2e/);
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  assert.deepEqual(pub.years.map((y) => y.total), [4.3, 5.7]);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.match(html, /<th scope="row">2025<\/th><td>4\.3<\/td><td>4\.3<\/td>/);
  assert.match(html, /<th scope="row">March 2026<\/th><td>5\.7<\/td><td>5\.7<\/td>/);
  assert.match(html, />5\.7 kg<\/text>/);
  assert.doesNotMatch(html, /4\.30|5\.70/);
});

test("kWh: collect, the page and the JSON round a tie the same way", async () => {
  const cases = [
    [{ low: 3, central: 9.9995, high: 12 }, "10.0 (3.0 to 12.0)", { low: 3, central: 10, high: 12 }],
    [{ low: 0.5005, central: 1, high: 4.0005 }, "1.000 (0.501 to 4.001)", { low: 0.501, central: 1, high: 4.001 }],
    // Two significant figures give 0.0100 here, which is in the three-decimal tier.
    [{ low: 0.005, central: 0.00995, high: 0.02 }, "0.010 (0.005 to 0.020)", { low: 0.005, central: 0.01, high: 0.02 }],
  ];
  for (const [kwh, text, json] of cases) {
    const r = await kwhRun(1e6, kwh);
    assert.equal(r.collect, `Electricity, kWh: ${text}`);
    assert.equal(r.page, text);
    assert.deepEqual(r.json, json);
  }
});

test("kg: collect prints the kg line with the digits of the kWh line", async () => {
  const cases = [
    [[500], "0.00017 (0.00006 to 0.00028)"],
    [[152488281], "52.4 (18.8 to 84.5)"],
    // The central kg is between 9.9995 and 10, so it rounds to 10.0 and has one decimal.
    [[1e6, { low: 1, central: 20.63, high: 40 }], "10.0 (0.5 to 19.4)"],
  ];
  for (const [args, text] of cases) {
    const r = await kwhRun(...args);
    assert.ok(r.kg.startsWith(`Emissions, kg CO2e: ${text};`), r.kg);
  }
});

test("report: a small year of a report with two sources keeps its decimals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-two-"));
  const entry = (date, category, kg) => ({ date, category, kg_co2e: kg });
  const entries = [entry("2024-03-01", "Hotel", 0.49), entry("2025-03-01", "Hotel", 0.49), entry("2026-03-01", "Hotel", 0.02), entry("2026-03-01", "Train", 100)];
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries }));
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const env = homeEnv(join(dir, "home"));
  const args = ["report", "--config", config, "--today", "2026-12-13"];
  const { out } = await cli(args, { env, cwd: dir });
  await cli([...args, "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], { env, cwd: dir });
  const text = out.join("\n");
  assert.match(text, /Total: 101 kg CO2e/);
  assert.match(text, /2024: 0\.49 kg CO2e/);
  assert.match(text, /2025: 0\.49 kg CO2e/);
  assert.match(text, /2026: 100 kg CO2e/);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.match(html, /<th scope="row">2024<\/th><td>0\.49<\/td><td>0<\/td><td>0\.49<\/td>/);
  assert.match(html, /<th scope="row">2026<\/th><td>0\.02<\/td><td>100<\/td><td>100<\/td>/);
  assert.match(html, /<th scope="row">March 2024<\/th><td>0\.49<\/td><td>0<\/td><td>0\.49<\/td>/);
  assert.match(html, />0\.49 kg<\/text>/);
  assert.match(html, /<b>101<\/b>/);
  const svg = html.match(/<svg[\s\S]*?<\/svg>/)[0];
  assert.doesNotMatch(svg, /class="zero"/);
  assert.doesNotMatch(svg, /text-anchor/);
  chartBox(html);
});

/** Reads the chart of a page. Fails when a bar or a label lies outside the chart. */
function chartBox(html) {
  const W = Number(html.match(/<svg viewBox="0 0 (\d+) \d+"/)[1]);
  const rects = [...html.matchAll(/<rect x="([-\d.]+)" y="[\d.]+" width="([-\d.]+)"[^>]*><title>([^<]*)<\/title>/g)].map((m) => ({ x: Number(m[1]), width: Number(m[2]), title: m[3] }));
  const labels = [...html.matchAll(/<text x="([-\d.]+)" y="[\d.]+" class="num"( text-anchor="end")?>([^<]*)<\/text>/g)].map((m) => ({ x: Number(m[1]), end: Boolean(m[2]), text: m[3] }));
  for (const r of rects) assert.ok(r.x >= 0 && r.width > 0 && r.x + r.width <= W, `bar outside the chart: ${JSON.stringify(r)}`);
  // 7.8 px is the width of one character of the 13 px mono label font in Chromium.
  const w = (l) => l.text.length * 7.8;
  for (const l of labels) assert.ok(l.end ? l.x - w(l) >= 56 && l.x <= W : l.x >= 0 && l.x + w(l) <= W, `label outside the chart: ${JSON.stringify(l)}`);
  return { W, rects, labels };
}

test("report: years with a negative entry add up to the shown total", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-neg-"));
  const entry = (date, kg) => ({ date, category: "Hotel", kg_co2e: kg });
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries: [entry("2025-03-01", 1.01), entry("2026-03-01", -10.04)] }));
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const env = homeEnv(join(dir, "home"));
  const args = ["report", "--config", config, "--today", "2026-12-13"];
  const { out } = await cli(args, { env, cwd: dir });
  await cli([...args, "--html", join(dir, "r.html")], { env, cwd: dir });
  const text = out.join("\n");
  assert.match(text, /2025: 1\.01 kg CO2e/);
  assert.match(text, /2026: -10\.04 kg CO2e/);
  assert.match(text, /Total: -9\.03 kg CO2e/);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.match(html, /<th scope="row">2026<\/th><td>-10\.04<\/td><td>-10\.04<\/td>/);
  assert.match(html, />-10\.04 kg<\/text>/);
  const { rects, labels } = chartBox(html);
  assert.ok(rects.some((r) => r.title === "Hotel: -10.04 kg"));
  assert.ok(labels.some((l) => l.text === "-10.04 kg" && l.end));
  assert.match(html, /<line [^>]*class="zero"/);
  assert.match(html, /<th scope="row">March 2026<\/th><td>-10\.04<\/td><td>-10\.04<\/td>/);
});

test("report: a source with +1 kg and -1 kg in two months of one year shows both months and a total of 0.00 everywhere", async () => {
  const { text, html } = await negativeReport([
    { date: "2026-03-01", category: "Hotel", kg_co2e: 1 },
    { date: "2026-04-01", category: "Hotel", kg_co2e: -1 },
  ]);
  assert.match(text, /Total: 0\.00 kg CO2e/);
  assert.match(text, /Hotel: 0\.00 kg CO2e/);
  assert.match(text, /2026: 0\.00 kg CO2e/);
  assert.equal(html.match(/<b>0\.00<\/b>/g).length, 2);
  assert.match(html, /<th scope="row">Hotel<\/th><td>0\.00<\/td>/);
  assert.match(html, /<th scope="row">2026<\/th><td>0\.00<\/td><td>0\.00<\/td><td>0\.00 to 0\.00<\/td>/);
  assert.match(html, /<th scope="row">March 2026<\/th><td>1\.00<\/td><td>1\.00<\/td>/);
  assert.match(html, /<th scope="row">April 2026<\/th><td>-1\.00<\/td><td>-1\.00<\/td>/);
  const { rects, labels } = chartBox(html);
  assert.equal(rects.length, 0);
  assert.deepEqual(labels.map((l) => l.text), ["0.00 kg"]);
});

test("report: two sources of opposite sign share one chart and one month table", async () => {
  const { html } = await negativeReport([
    { date: "2025-03-01", category: "Hotel", kg_co2e: 20 },
    { date: "2025-04-01", category: "Offset", kg_co2e: -30 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: 12.5 },
    { date: "2026-04-01", category: "Offset", kg_co2e: -2 },
    { date: "2026-05-01", category: "Hotel", kg_co2e: 5 },
    { date: "2026-06-01", category: "Hotel", kg_co2e: 5 },
    { date: "2026-06-01", category: "Offset", kg_co2e: -5 },
    { date: "2025-05-01", category: "Credit", kg_co2e: -3 },
  ]);
  const { rects } = chartBox(html);
  const zero = Number(html.match(/<line x1="([\d.]+)" x2="\1"[^>]*class="zero"/)[1]);
  const hotel = rects.find((r) => r.title.startsWith("Hotel: 20"));
  const offset = rects.find((r) => r.title.startsWith("Offset: -30"));
  const credit = rects.find((r) => r.title.startsWith("Credit: -3"));
  assert.ok(hotel && offset && credit, JSON.stringify(rects));
  assert.equal(hotel.x, zero, "the positive bar starts at the zero line");
  assert.equal(offset.x + offset.width, zero, "the right negative bar ends at the zero line");
  assert.equal(credit.x + credit.width, offset.x, "the two negative bars meet with no gap");
  assert.match(html, /<th scope="row">April 2025<\/th>/);
  assert.match(html, /<th scope="row">May 2026<\/th>/);
  assert.match(html, /<th scope="row">June 2026<\/th><td>5\.0<\/td><td>-5\.0<\/td><td>0<\/td><td>0\.00<\/td>/);
});

test("report: long year labels stay inside the chart and clear of the year names", async () => {
  const { html } = await negativeReport([
    { date: "2024-03-01", category: "Hotel", kg_co2e: 12345678 },
    { date: "2025-03-01", category: "Offset", kg_co2e: -123456789 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: 250000 },
  ]);
  const { rects, labels } = chartBox(html);
  assert.equal(rects.length, 3);
  const hotel = rects.find((r) => r.title.startsWith("Hotel: 12,345,678"));
  const offset = rects.find((r) => r.title.startsWith("Offset: -123,456,789"));
  assert.equal(offset.x + offset.width, hotel.x, "the negative bar ends where the positive bar starts");
  assert.ok(Math.abs(hotel.width / offset.width - 0.1) < 0.001, "the bars keep the scale of the values");
  assert.deepEqual(labels.map((l) => [l.text, l.end]), [["12,345,678 kg", false], ["-123,456,789 kg", true], ["250,000 kg", false]]);
});

async function negativeReport(entries) {
  const dir = await mkdtemp(join(tmpdir(), "el-negs-"));
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries }));
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const env = homeEnv(join(dir, "home"));
  const args = ["report", "--config", config, "--today", "2026-12-13"];
  const { out } = await cli(args, { env, cwd: dir });
  await cli([...args, "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], { env, cwd: dir });
  return {
    text: out.join("\n"),
    pub: JSON.parse(await readFile(join(dir, "r.json"), "utf8")),
    html: await readFile(join(dir, "r.html"), "utf8"),
  };
}

test("report: a category named All keeps its own figure, and the Total is the sum of all lines", async () => {
  const { text, pub, html } = await negativeReport([
    { date: "2026-03-01", category: "Hotel", kg_co2e: 10 },
    { date: "2026-03-05", category: "All", kg_co2e: -3 },
  ]);
  assert.match(text, /  All: -3\.00 kg CO2e/);
  assert.match(text, /Total: 7\.00 kg CO2e/);
  assert.deepEqual(pub.sources, ["hotel", "all_category"]);
  assert.equal(pub.labels.all_category, "All");
  assert.equal(pub.totals.all_category.shown, -3);
  assert.equal(pub.totals.all.shown, 7);
  assert.match(html, /<th scope="row">All<\/th><td>-3\.00<\/td>/);
});

test("report: a category with only negative entries is its own line and counts in the total", async () => {
  const { text, pub, html } = await negativeReport([
    { date: "2025-03-01", category: "Hotel", kg_co2e: 50.26 },
    { date: "2026-02-01", category: "Offset", kg_co2e: -5.044 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: 3.3 },
  ]);
  assert.match(text, /  Offset: -5\.04 kg CO2e/);
  assert.match(text, /Total: 48\.6 kg CO2e/);
  assert.match(text, /2026: -1\.74 kg CO2e/);
  assert.deepEqual(pub.sources, ["hotel", "offset"]);
  assert.equal(pub.totals.offset.shown, -5.04);
  assert.equal(pub.totals.all.shown, 48.56);
  assert.match(html, /<b>48\.6<\/b>/);
  assert.match(html, /<th scope="row">Offset<\/th><td>-5\.04<\/td>/);
});

test("report: a negative month before the first positive month starts the series", async () => {
  const { text, pub, html } = await negativeReport([
    { date: "2025-03-01", category: "Hotel", kg_co2e: -200.4 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: 50.2 },
  ]);
  assert.match(text, /Total: -150 kg CO2e/);
  assert.match(text, /2025: -200 kg CO2e/);
  assert.match(text, /2026: 50 kg CO2e/);
  assert.deepEqual(pub.years.map((y) => [y.year, y.total]), [["2025", -200], ["2026", 50]]);
  assert.equal(pub.totals.all.shown, -150);
  assert.match(html, /<b>-150<\/b>/);
  assert.match(html, /<th scope="row">2025<\/th><td>-200<\/td>/);
});

test("report: a report with only one negative entry shows it and a negative total", async () => {
  const { text, pub, html } = await negativeReport([{ date: "2026-03-01", category: "Offset", kg_co2e: -5.044 }]);
  assert.match(text, /  Offset: -5\.04 kg CO2e/);
  assert.match(text, /Total: -5\.04 kg CO2e/);
  assert.doesNotMatch(text, /equal driving/);
  assert.deepEqual(pub.sources, ["offset"]);
  assert.equal(pub.totals.all.shown, -5.04);
  assert.match(html, /<b>-5\.04<\/b>/);
  assert.doesNotMatch(html, /equal driving/);
  const { rects, labels } = chartBox(html);
  assert.equal(rects.length, 1);
  assert.ok(labels[0].end);
  assert.match(html, /<th scope="row">March 2026<\/th><td>-5\.04<\/td><td>-5\.04<\/td>/);
});

test("report: a small and a large source in one year keep the bar widths of the shown total", async () => {
  const { html } = await negativeReport([
    { date: "2026-03-01", category: "A", kg_co2e: 0.09 },
    { date: "2026-03-01", category: "B", kg_co2e: 1.83 },
  ]);
  assert.match(html, /width="22\.88"[^>]*><title>A: 0\.09 kg<\/title>/);
  assert.match(html, /width="465\.13"[^>]*><title>B: 1\.83 kg<\/title>/);
});

test("report: a total of 0 prints the same in the text and on the page", async () => {
  const { text, html } = await negativeReport([
    { date: "2025-03-01", category: "Hotel", kg_co2e: 5 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: -5 },
  ]);
  const total = text.match(/Total: (\S+) kg CO2e/)[1];
  assert.equal(total, "0.00");
  assert.equal(text.match(/Hotel: (\S+) kg CO2e/)[1], total);
  assert.equal(html.match(new RegExp(`<b>${total}</b>`, "g")).length, 2);
  assert.match(html, new RegExp(`<th scope="row">Hotel</th><td>${total}</td>`));
});

test("report: a category whose entries cancel to a floating-point leftover has no line and no extra year", async () => {
  const { text, pub } = await negativeReport([
    { date: "2024-03-01", category: "Fix", kg_co2e: 0.3 },
    { date: "2024-03-02", category: "Fix", kg_co2e: -0.1 },
    { date: "2024-03-03", category: "Fix", kg_co2e: -0.2 },
    { date: "2023-03-01", category: "Plus", kg_co2e: 0.1 },
    { date: "2023-03-02", category: "Plus", kg_co2e: 0.2 },
    { date: "2023-03-03", category: "Plus", kg_co2e: -0.3 },
    { date: "2026-03-01", category: "Hotel", kg_co2e: 10 },
  ]);
  assert.doesNotMatch(text, /Fix|Plus/);
  assert.deepEqual(pub.sources, ["hotel"]);
  assert.deepEqual(pub.years.map((y) => y.year), ["2026"]);
  assert.equal(pub.totals.all.shown, 10);
});

test("report: a year with no uncertainty has both range ends equal to its shown total", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-flat-"));
  const entry = (date, kg) => ({ date, category: "Hotel", kg_co2e: kg });
  await writeFile(join(dir, "other.json"), JSON.stringify({ entries: [entry("2025-03-01", 4.349), entry("2026-03-01", 5.647)] }));
  const config = join(dir, "emissions-tracker.json");
  await writeFile(config, JSON.stringify({ sources: [{ module: "entries", file: "other.json" }] }));
  const env = homeEnv(join(dir, "home"));
  const args = ["report", "--config", config, "--today", "2026-12-13"];
  await cli([...args, "--json", join(dir, "r.json"), "--html", join(dir, "r.html")], { env, cwd: dir });
  const { out } = await cli(args, { env, cwd: dir });
  assert.match(out.join("\n"), /2025: 4\.4 kg CO2e\n/);
  const pub = JSON.parse(await readFile(join(dir, "r.json"), "utf8"));
  const y = pub.years.find((r) => r.year === "2025");
  assert.deepEqual([y.low, y.total, y.high], [4.4, 4.4, 4.4]);
  const html = await readFile(join(dir, "r.html"), "utf8");
  assert.match(html, /<th scope="row">2025<\/th><td>4\.4<\/td><td>4\.4<\/td><td>4\.4 to 4\.4<\/td>/);
});

test("command line: report names a data file that the settings give and that does not exist, and says nothing for a default path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-missing-"));
  const settings = { sources: [{ module: "air-travel", file: "data/travle.json" }, { module: "entries", file: "data/othr.json" }, { module: "activity", key: "car", file: "data/car.csv", kg_co2e_per_unit: 1 }] };
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify(settings));
  const env = homeEnv(join(dir, "home"));
  const texts = [
    "The file data/travle.json does not exist, so the report counts nothing from it.",
    "The file data/othr.json does not exist, so the report counts nothing from it.",
    "The file data/car.csv does not exist, so the report counts nothing from it.",
  ];
  const text = await cli(["report", "--today", "2026-12-13"], { env, cwd: dir });
  for (const t of texts) assert.ok(text.out.includes(t), text.out.join("\n"));
  assert.deepEqual(text.err, []);
  const json = await cli(["report", "--json", "-", "--today", "2026-12-13"], { env, cwd: dir });
  JSON.parse(json.out.join("\n"));
  for (const t of texts) assert.ok(json.err.includes(t), json.err.join("\n"));
  assert.doesNotMatch(json.out.join("\n"), /travle|othr/);
  // No settings file, and settings with no sources: the default paths give no note.
  const none = await mkdtemp(join(tmpdir(), "el-missing-none-"));
  const a = await cli(["report", "--today", "2026-12-13"], { env, cwd: none });
  assert.ok(![...a.out, ...a.err].some((l) => l.includes("does not exist")), [...a.out, ...a.err].join("\n"));
  await writeFile(join(none, "emissions-tracker.json"), "{}");
  const b = await cli(["report", "--today", "2026-12-13"], { env, cwd: none });
  assert.ok(![...b.out, ...b.err].some((l) => l.includes("does not exist")), [...b.out, ...b.err].join("\n"));
});

test("command line: report names an ai-use folder that the settings give and that does not exist, and says nothing for the default folder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-ai-missing-"));
  const env = homeEnv(join(dir, "home"));
  const setDir = (value) => writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", ...(value === undefined ? {} : { dir: value }) }] }));
  const note = (shown) => `There is no folder ${shown}, so the report counts nothing from it.`;
  await setDir("data/ai-usee");
  const text = await cli(["report", "--today", "2026-12-13"], { env, cwd: dir });
  assert.equal(text.out.filter((l) => l === note("data/ai-usee/requests")).length, 1, text.out.join("\n"));
  assert.deepEqual(text.err, []);
  const json = await cli(["report", "--json", "-", "--today", "2026-12-13"], { env, cwd: dir });
  JSON.parse(json.out.join("\n"));
  assert.ok(json.err.includes(note("data/ai-usee/requests")), json.err.join("\n"));
  assert.doesNotMatch(json.out.join("\n"), /ai-usee/);
  // A path that is a file.
  await mkdir(join(dir, "data"));
  await writeFile(join(dir, "data", "ai-file"), "x");
  await setDir("data/ai-file");
  const file = await cli(["report", "--today", "2026-12-13"], { env, cwd: dir });
  assert.ok(file.out.includes(note("data/ai-file/requests")), file.out.join("\n"));
  // Cases with no note.
  const silent = async (label, args = []) => {
    const r = await cli(["report", "--today", "2026-12-13", ...args], { env, cwd: dir });
    assert.ok(![...r.out, ...r.err].some((l) => l.includes("There is no folder")), `${label}: ${[...r.out, ...r.err].join("\n")}`);
  };
  await setDir(undefined);
  await silent("source without dir");
  await setDir("");
  await silent("empty dir");
  await mkdir(join(dir, "data", "ai-use", "requests"), { recursive: true });
  await setDir("data/ai-use");
  await silent("folder is there");
  await rm(join(dir, "emissions-tracker.json"));
  await rm(join(dir, "data"), { recursive: true });
  await silent("no settings file");
  await silent("no settings file, --live", ["--live", await mkdtemp(join(tmpdir(), "el-ai-live-"))]);
});

const AIR_KG = 62.9;

test("command line: report counts the flight legs, activity rows and other entries that have no valid date, one note per file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-undated-"));
  await mkdir(join(dir, "data"));
  const leg = (date) => ({ date, from: "PHX", to: "LAX", cabin: "economy", distance_km: 500 });
  await writeFile(join(dir, "data", "travel.json"), JSON.stringify({ trips: [{ legs: [leg("2026-02-30"), leg("2026-03-02")] }] }));
  const entry = (date) => ({ date, category: "Hotel nights", kg_co2e: 10 });
  await writeFile(join(dir, "data", "other.json"), JSON.stringify({ entries: [entry("2026-02-30"), entry("2026-03 "), entry("2026-03-05")] }));
  await writeFile(join(dir, "data", "car.csv"), "date,quantity\n2026-03-1,5\n,5\n2026-03-04,5\n");
  const sources = [{ module: "air-travel" }, { module: "entries" }, { module: "activity", key: "car", file: "data/car.csv", kg_co2e_per_unit: 1 }];
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources }));
  const env = homeEnv(join(dir, "home"));
  const { out, err } = await cli(["report", "--today", "2026-12-13"], { env, cwd: dir });
  for (const t of [
    "The report leaves out 1 flight leg in data/travel.json that has no valid date.",
    "The report leaves out 2 entries in data/other.json that have no valid date.",
    "The report leaves out 2 entries in data/car.csv that have no valid date.",
  ]) assert.ok(out.includes(t), out.join("\n"));
  assert.deepEqual(err, []);
  // Only the good rows count, and the note line is not in the public report.
  const json = await cli(["report", "--json", "-", "--today", "2026-12-13"], { env, cwd: dir });
  const pub = JSON.parse(json.out.join("\n"));
  assert.deepEqual(pub.sources.sort(), ["air_travel", "car", "hotel_nights"]);
  assert.equal(pub.totals.hotel_nights.shown, 10);
  assert.equal(pub.totals.car.shown, 5);
  assert.equal(pub.totals.air_travel.shown, AIR_KG, "only the good leg counts");
  assert.doesNotMatch(json.out.join("\n"), /no valid date/);
  assert.equal(json.err.filter((l) => l.includes("no valid date")).length, 3);
  // The report page holds no note text and no data file path.
  const html = join(dir, "r.html");
  await cli(["report", "--html", html, "--today", "2026-12-13"], { env, cwd: dir });
  const page = await readFile(html, "utf8");
  assert.doesNotMatch(page, /no valid date|does not exist|data\/travel\.json|data\/other\.json|data\/car\.csv/);
});

test("command line: report keeps the notes of sources whose notes would collide on a made-up key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-collide-"));
  await mkdir(join(dir, "data"));
  const prefix = "p".repeat(48);
  await writeFile(join(dir, "data", "bad.json"), JSON.stringify({ entries: [{ date: "2026-02-30", category: "Hotel", kg_co2e: 1 }] }));
  const sources = [
    { module: "entries", file: "data/a.json" },
    { module: "entries", file: "data/b.json" },
    { module: "entries", file: "data/bad.json", keyPrefix: prefix },
    { module: "activity", key: "entries-notes", file: "data/none.csv", kg_co2e_per_unit: 1 },
  ];
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources }));
  const { out } = await cli(["report", "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  for (const f of ["data/a.json", "data/b.json", "data/none.csv"]) assert.ok(out.includes(`The file ${f} does not exist, so the report counts nothing from it.`), out.join("\n"));
  assert.ok(out.includes("The report leaves out 1 entry in data/bad.json that has no valid date."), out.join("\n"));
});

test("command line: report treats a data file that holds JSON null as empty, not as missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-null-"));
  await mkdir(join(dir, "data"));
  for (const f of ["travel.json", "other.json", "car.json"]) await writeFile(join(dir, "data", f), "null");
  const sources = [{ module: "air-travel", file: "data/travel.json" }, { module: "entries", file: "data/other.json" }, { module: "activity", key: "car", file: "data/car.json", kg_co2e_per_unit: 1 }];
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources }));
  const { out, err } = await cli(["report", "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  assert.ok(![...out, ...err].some((l) => l.includes("does not exist")), out.join("\n"));
  assert.ok(out.includes("No emissions recorded up to 2026-12-13."), out.join("\n"));
});

test("command line: report prints one note for a file that two activity sources read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-twice-"));
  await mkdir(join(dir, "data"));
  await writeFile(join(dir, "data", "trips.csv"), "date,quantity\n2026-03-1,5\n2026-03-04,5\n");
  const sources = ["car", "van"].map((key) => ({ module: "activity", key, file: "data/trips.csv", kg_co2e_per_unit: 1 }));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources }));
  const { out } = await cli(["report", "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  assert.equal(out.filter((l) => l.includes("no valid date")).length, 1, out.join("\n"));
});

test("command line: report prints the note of an entries file where every date is invalid", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-alldates-"));
  await mkdir(join(dir, "data"));
  await writeFile(join(dir, "data", "other.json"), JSON.stringify({ entries: [{ date: "2026-02-30", category: "Hotel", kg_co2e: 1 }, { date: "soon", category: "Hotel", kg_co2e: 1 }] }));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "entries" }] }));
  const { out } = await cli(["report", "--today", "2026-12-13"], { env: homeEnv(join(dir, "home")), cwd: dir });
  assert.ok(out.includes("The report leaves out 2 entries in data/other.json that have no valid date."), out.join("\n"));
  assert.ok(out.includes("No emissions recorded up to 2026-12-13."), out.join("\n"));
});

test("report: a sum that ends in 5 rounds up in spite of binary arithmetic error", async () => {
  const { text, pub } = await negativeReport([
    { date: "2026-03-01", category: "Hotel", kg_co2e: 0.1 },
    { date: "2026-04-01", category: "Hotel", kg_co2e: 99.85 },
    { date: "2026-05-01", category: "Taxi", kg_co2e: 0.1 },
    { date: "2026-05-02", category: "Taxi", kg_co2e: 99.85 },
    { date: "2026-06-01", category: "Credit", kg_co2e: -0.1 },
    { date: "2026-06-02", category: "Credit", kg_co2e: -99.85 },
  ]);
  assert.match(text, /Hotel: 100 kg CO2e/);
  assert.match(text, /Taxi: 100 kg CO2e/);
  assert.match(text, /Credit: -100 kg CO2e/);
  assert.match(text, /Total: 100 kg CO2e/);
  assert.equal(pub.totals.hotel.shown, 100);
  assert.equal(pub.totals.taxi.shown, 100);
  assert.equal(pub.totals.credit.shown, -100);
  assert.equal(pub.years[0].values.hotel, 100);
});

test("command line: a path option of air-travel, entries or activity that is not text stops report with one line that names it", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-filetype-"));
  const env = homeEnv(root);
  const store = join(root, "store");
  await mkdir(store);
  const cases = [
    [[{ module: "air-travel", file: true }], "air-travel", "file", "true"],
    [[{ module: "air-travel", flightFactors: 5 }], "air-travel", "flightFactors", "5"],
    [[{ module: "air-travel", airports: ["a"] }], "air-travel", "airports", "a list"],
    [[{ module: "entries", file: {} }], "entries", "file", "an object"],
    [[{ module: "activity", key: "car", file: true }], "activity", "file", "true"],
    [[{ module: "air-travel", file: 0 }], "air-travel", "file", "0"],
    [[{ module: "air-travel", file: false }], "air-travel", "file", "false"],
    [[{ module: "entries", file: "" }], "entries", "file", "empty text"],
  ];
  for (const [sources, module, name, value] of cases) {
    const project = await mkdtemp(join(root, "p-"));
    const config = join(project, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources }));
    const message = `An "${module}" source in ${config} has "${name}": ${value}. "${name}" must be the path of a file, as text.`;
    const run = (argv) => cli([...argv, "--config", config], { env, cwd: project });
    await assert.rejects(run(["report"]), { message });
    await assert.rejects(run(["report", "--json", "-"]), { message });
    await assert.rejects(run(["report", "--live", store]), { message });
  }
  const ok = await buildReport({ sources: [{ module: "air-travel", flightFactors: 0 }] }, { today: "2026-12-13" });
  assert.ok(ok);
  await assert.rejects(buildReport({ sources: [{ module: "entries", file: true }] }, { today: "2026-12-13" }), { message: 'An "entries" source has "file": true. "file" must be the path of a file, as text.' });
});

test("command line: an ai-use path option that is not text stops report, report --live and serve --report with one line that names it", async () => {
  const root = await mkdtemp(join(tmpdir(), "el-dirtype-"));
  const env = { ...homeEnv(root), EMISSIONS_TRACKER_TOKEN: "t" };
  const store = join(root, "store");
  await mkdir(store);
  const cases = [
    [[{ module: "ai-use", dir: true }], "dir", "true", "folder"],
    [[{ module: "ai-use", dir: 5 }], "dir", "5", "folder"],
    [[{ module: "ai-use", dir: ["a"] }], "dir", "a list", "folder"],
    [[{ module: "ai-use", dir: {} }], "dir", "an object", "folder"],
    [[{ module: "ai-use", key: "a" }, { module: "ai-use", key: "b", dir: true }], "dir", "true", "folder"],
    [[{ module: "ai-use", factors: true }], "factors", "true", "file"],
    [[{ module: "ai-use", liveStore: 5 }], "liveStore", "5", "folder"],
  ];
  for (const [sources, name, value, what] of cases) {
    const project = await mkdtemp(join(root, "p-"));
    const config = join(project, "emissions-tracker.json");
    await writeFile(config, JSON.stringify({ sources }));
    const message = `An "ai-use" source in ${config} has "${name}": ${value}. "${name}" must be the path of a ${what}, as text.`;
    const run = (argv) => cli([...argv, "--config", config], { env, cwd: project });
    await assert.rejects(run(["report"]), { message });
    await assert.rejects(run(["report", "--json", "-"]), { message });
    // --live and serve --report replace liveStore, so only the other cases stop them.
    if (name !== "liveStore") {
      await assert.rejects(run(["serve", "--store", store, "--project", "*", "--report"]), { message });
      await assert.rejects(run(["report", "--live", store]), { message });
    }
  }
  await assert.rejects(buildReport({ sources: [{ module: "ai-use", dir: true }] }, { today: "2026-12-13" }), { message: 'An "ai-use" source has "dir": true. "dir" must be the path of a folder, as text.' });
});
