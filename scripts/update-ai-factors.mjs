#!/usr/bin/env node
// Rebuild factors/ai-model-classes.json and factors/grid-intensity.json from the dataset of
// Llopis-Garcia (2026), "AI Inference Emission and Resource Factors for Corporate GHG Inventories"
// The files come from dataset v3.2.0, https://doi.org/10.5281/zenodo.24460344 (CC BY 4.0).
//
// Version 3.2.0 is the last version that was published with the licence CC BY 4.0. Each version from
// 3.3.0 has a non-commercial licence for six months after its publication, and then CC BY 4.0. This
// package has the MIT licence, so the script stops on a version that does not yet have CC BY 4.0.
//
//   npm run ai-factors:update                        download the three CSV files and rebuild
//   node scripts/update-ai-factors.mjs --record <id>  read another version (its Zenodo record number)
//   node scripts/update-ai-factors.mjs --from <dir>   use files already downloaded. Without --record
//                                                     and --dataset-version they are taken as v3.2.0.
//                                                     With another --record, give --dataset-version and
//                                                     --license cc-by-4.0 (the script cannot check the
//                                                     licence of files that it did not download).
//
// The class energies and the token weights in factors/ai-energy.json are few. They are copied by
// hand from term_constants.csv, token_basis_constants.csv and model_factors.csv; docs/method-ai.md
// names the column of each value.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  if (i < 0) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value.`);
  return value;
};
const PINNED = { record: "24460344", version: "3.2.0" };
const RECORD = arg("--record") ?? PINNED.record;
const FROM = arg("--from");
const out = (name) => fileURLToPath(new URL(`../factors/${name}`, import.meta.url));
const CLASS = { A: "small", B: "mid", C: "frontier", "out-of-scope": "out-of-scope" };

/** Rows of a CSV file with quoted fields, as objects keyed by the header. */
function parseCsv(text) {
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

/** A response from Zenodo. Zenodo answers 403 to the default client name of Node.js, so the request gives its own. */
async function get(url) {
  const res = await fetch(url, { headers: { "user-agent": "update-ai-factors-script/1.0" } });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res;
}

async function source(name) {
  if (FROM) return readFile(join(FROM, name), "utf8");
  return (await get(`https://zenodo.org/api/records/${RECORD}/files/${name}/content`)).text();
}

/** The version of the dataset. A download also checks that the licence of the version allows a copy in this package. */
async function datasetVersion() {
  if (FROM) {
    if (RECORD === PINNED.record) return arg("--dataset-version") ?? PINNED.version;
    const version = arg("--dataset-version");
    if (!version) throw new Error("Give --dataset-version <x.y.z> with --from and --record.");
    const license = arg("--license");
    if (license !== "cc-by-4.0") throw new Error(`Give --license cc-by-4.0 with --from and another --record. This package can include only a version with the licence CC BY 4.0, and the script cannot read the licence of files that it did not download. ${license ? `You gave "${license}".` : ""}`.trim());
    return version;
  }
  const { metadata } = await (await get(`https://zenodo.org/api/records/${RECORD}`)).json();
  if (metadata.license?.id !== "cc-by-4.0") {
    throw new Error(`Version ${metadata.version} of the dataset has the licence "${metadata.license?.id}". This package can include only a version with the licence CC BY 4.0. Version ${PINNED.version} (record ${PINNED.record}) has it.`);
  }
  return metadata.version;
}

const lines = (items) => `[\n${items.map((x) => `    ${JSON.stringify(x)}`).join(",\n")}\n  ]`;
const dataset = {
  title: "AI Inference Emission and Resource Factors for Corporate GHG Inventories",
  author: "Guillermo Llopis-Garcia",
  version: await datasetVersion(),
  record: `https://zenodo.org/records/${RECORD}`,
  license: "CC BY 4.0",
};
const built = new Date().toISOString().slice(0, 10);

// Model identifier patterns. One row of the dataset can hold several patterns separated by ";".
const mapping = parseCsv(await source("model_class_mapping.csv"));
const patterns = [];
for (const r of mapping) {
  const cls = CLASS[r.model_class];
  if (!cls) throw new Error(`model_class_mapping.csv has the class "${r.model_class}", which this script does not know`);
  for (const alt of r.pattern.split(";").map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    if (alt === "*") continue; // the catch-all row: src/ai/classes.mjs gives an unmatched name the frontier class
    patterns.push({ pattern: alt, class: cls, provider: r.provider, basis: r.basis, note: r.size_or_tier_note, assigned: r.assigned });
  }
}
patterns.sort((a, b) => (a.pattern < b.pattern ? -1 : 1));
await writeFile(
  out("ai-model-classes.json"),
  `{\n  "source": ${JSON.stringify({ ...dataset, file: "model_class_mapping.csv" })},\n  "built": "${built}",\n  "rule": "The package matches a pattern from the start of the model name, and * stands for any text. Where several patterns match, the package uses the one with the longest text before its first *. One exception: a pattern for a model that is not a text model (class out-of-scope) wins over every other pattern of this file.",\n  "patterns": ${lines(patterns)}\n}\n`,
);

// Grid carbon intensity by country, US eGRID subregion and aggregate, and the grid of each cloud region.
const grids = Object.fromEntries(
  parseCsv(await source("grid_intensity_all.csv"))
    .sort((a, b) => (a.grid_id < b.grid_id ? -1 : 1))
    .map((g) => [g.grid_id, { name: g.name, kind: g.kind, kg_co2e_per_kwh: Number(g.grid_kg_co2e_per_kwh) }]),
);
for (const [id, g] of Object.entries(grids)) {
  if (!(g.kg_co2e_per_kwh > 0)) throw new Error(`grid_intensity_all.csv gives the grid "${id}" the value "${g.kg_co2e_per_kwh}". Each grid needs a number above 0.`);
}
const cloud = {};
for (const r of parseCsv(await source("cloud_regions.csv"))) {
  const grid = r.grid_override || r.egrid_subregion || r.country_iso3;
  if (!grids[grid]) throw new Error(`cloud_regions.csv gives ${r.provider}:${r.region_id} the grid "${grid}", which grid_intensity_all.csv does not have`);
  cloud[`${r.provider.toLowerCase()}:${r.region_id.toLowerCase()}`] = grid;
}
const gridLines = Object.entries(grids).map(([id, g]) => `    ${JSON.stringify(id)}: ${JSON.stringify(g)}`);
const cloudLines = Object.keys(cloud).sort().map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(cloud[k])}`);
await writeFile(
  out("grid-intensity.json"),
  `{\n  "source": ${JSON.stringify({ ...dataset, file: "grid_intensity_all.csv and cloud_regions.csv" })},\n  "built": "${built}",\n  "year": 2023,\n  "basis": "Location-based annual averages that include the fuel supply chain (life-cycle basis). Countries, the European Union and the world: Ember yearly electricity data, 2023. US subregions: US EPA eGRID2023 total output emission rates times 1.1232, which gives them the same basis as the Ember values.",\n  "grids": {\n${gridLines.join(",\n")}\n  },\n  "cloud_regions": {\n${cloudLines.join(",\n")}\n  }\n}\n`,
);
console.log(`Wrote ${patterns.length} model patterns, ${Object.keys(grids).length} grids and ${Object.keys(cloud).length} cloud regions.`);
