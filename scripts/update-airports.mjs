#!/usr/bin/env node
// Rebuild factors/airports.json from OurAirports (public domain, https://ourairports.com/data/).
// Keeps airports that have an IATA code and scheduled passenger service.
//
//   npm run airports:update                       download and rebuild
//   node scripts/update-airports.mjs --from <dir>  use airports.csv and countries.csv already downloaded
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "https://davidmegginson.github.io/ourairports-data";
const OUT = fileURLToPath(new URL("../factors/airports.json", import.meta.url));

/** Rows of a CSV file with quoted fields, as objects keyed by the header. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

async function source(name, from) {
  if (from) return readFile(join(from, name), "utf8");
  const res = await fetch(`${BASE}/${name}`);
  if (!res.ok) throw new Error(`${BASE}/${name} answered ${res.status}`);
  return res.text();
}

const fromIdx = process.argv.indexOf("--from");
const from = fromIdx > 0 ? process.argv[fromIdx + 1] : null;
const airports = parseCsv(await source("airports.csv", from));
const countries = Object.fromEntries(parseCsv(await source("countries.csv", from)).map((c) => [c.code, c.name]));
const out = {};
for (const a of airports) {
  const code = a.iata_code?.trim();
  if (!/^[A-Z]{3}$/.test(code) || a.scheduled_service !== "yes" || a.type === "closed") continue;
  const lat = Number(a.latitude_deg);
  const lon = Number(a.longitude_deg);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  // Where two airports share a code, keep the larger one.
  const rank = { large_airport: 3, medium_airport: 2, small_airport: 1 }[a.type] ?? 0;
  if (out[code] && out[code].rank >= rank) continue;
  out[code] = { rank, name: a.name, country: a.iso_country, lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 };
}
const sorted = Object.fromEntries(Object.keys(out).sort().map((k) => [k, (({ rank, ...rest }) => rest)(out[k])]));
const used = new Set(Object.values(sorted).map((a) => a.country));
const doc = {
  source: "OurAirports (public domain), https://ourairports.com/data/",
  built: new Date().toISOString().slice(0, 10),
  filter: "IATA code and scheduled passenger service",
  airports: sorted,
  countries: Object.fromEntries(Object.keys(countries).filter((c) => used.has(c)).sort().map((c) => [c, countries[c]])),
};
await writeFile(OUT, JSON.stringify(doc, null, 0).replace(/\},"/g, '},\n"') + "\n");
console.log(`Wrote ${Object.keys(sorted).length} airports to ${OUT}`);
