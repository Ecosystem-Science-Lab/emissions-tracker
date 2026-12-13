import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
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

const projectDir = fileURLToPath(new URL("fixtures/project/", import.meta.url));
const flights = await loadFlightFactors();
const travel = JSON.parse(await readFile(join(projectDir, "data", "travel.json"), "utf8"));
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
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
  assert.deepEqual(otherByMonth(otherEntries, "2026-12-31"), { "Hotel nights": { "2026-02": { low: 6, central: 6, high: 6 } } });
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
  await main(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-12-13", "--json", join(out, "new", "r.json"), "--html", join(out, "pages", "site", "r.html")], (s) => lines.push(s));
  const pub = JSON.parse(await readFile(join(out, "new", "r.json"), "utf8"));
  assert.equal(pub.name, "Example Lab");
  const html = await readFile(join(out, "pages", "site", "r.html"), "utf8");
  assert.match(html, /Example Lab: Greenhouse Gas Emissions/);
  assert.match(html, /Car travel/);
  const printed = [];
  await main(["report", "--config", join(projectDir, "emissions-tracker.json"), "--today", "2026-12-13"], (s) => printed.push(s));
  assert.ok(printed.some((l) => l.startsWith("  Total:")));
});

test("command line: report stops on an option that a built-in source does not accept", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", path: "data/travel.json" }] }));
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], () => {}), /"air-travel" does not accept the option "path"\. It accepts: key, label, file/);
});

test("command line: report stops on an option named load, which a module object would use", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "ai-use", load: true, folder: "x" }] }));
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], () => {}), /does not accept the option "load"/);
});

test("command line: report stops on a settings file or a travel file that is not valid JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-json-"));
  await writeFile(join(dir, "emissions-tracker.json"), '{ "name": "Lab", }');
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], () => {}), /emissions-tracker\.json is not valid JSON/);
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", file: "travel.json" }] }));
  await writeFile(join(dir, "travel.json"), '{ "trips": [ { "legs": ] }');
  await assert.rejects(main(["report", "--config", join(dir, "emissions-tracker.json")], () => {}), /travel\.json is not valid JSON/);
});

test("command line: serve --report stops before it starts a server when the settings are wrong", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-serve-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ sources: [{ module: "air-travel", path: "x" }] }));
  const keys = ["EMISSIONS_TRACKER_TOKEN", "EMISSIONS_TRACKER_HOME", "HOME"];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { EMISSIONS_TRACKER_TOKEN: "t", EMISSIONS_TRACKER_HOME: join(dir, "home"), HOME: dir });
  try {
    await assert.rejects(main(["serve", "--report", "--store", join(dir, "store"), "--project", "*", "--port", "0", "--config", join(dir, "emissions-tracker.json")], () => {}), /does not accept the option "path"/);
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
});

test("command line: collect stops on an option that the AI use source does not accept, before it writes a file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "el-opt-"));
  await writeFile(join(dir, "emissions-tracker.json"), JSON.stringify({ match: "no-project-has-this-name", sources: [{ module: "ai-use", folder: "private-ai" }] }));
  await assert.rejects(main(["collect", "--config", join(dir, "emissions-tracker.json")], () => {}), /"ai-use" does not accept the option "folder"\. It accepts: key, label, dir/);
  assert.deepEqual(await readdir(dir), ["emissions-tracker.json"]);
});
