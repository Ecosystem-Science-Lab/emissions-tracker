// A self-contained HTML page from the public report (publicReport in build.mjs). It uses only
// the shown, rounded figures, so it can be published as it is. Restyle it through the CSS
// variables at the top of the page, or build your own page from the JSON.
import { digitsFor, formatNumber, isAiInfo, rowDigits } from "./text.mjs";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n, digits) => formatNumber(n, "kg", { digits });
const kg = (n, digits) => (n === 0 ? "0" : fmt(n, digits));
const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const PART_NAMES = { electricity: "data center electricity", training: "model training", hardware: "the manufacture of the servers", construction: "the construction of the data centers" };

/** Sentences on the four parts of the AI figure and on the grid, for a source that publishes them. */
function aiParts(ai) {
  const shares = ai.kg_co2e_share_percent;
  const keys = shares ? Object.keys(PART_NAMES).filter((k) => k in shares) : [];
  const list = keys.map((k) => `${PART_NAMES[k]} is ${shares[k] < 1 ? "less than 1%" : `${fmt(shares[k], 0)}%`}`);
  const grid = ai.grid ? ` The grid factor is ${fmt(ai.grid.g_co2e_per_kwh / 1000, 3)} kg CO₂e per kWh${ai.grid.name ? ` (${esc(ai.grid.name)} average${ai.grid.year ? `, ${esc(ai.grid.year)}` : ""})` : ""}.` : "";
  if (!list.length) return "";
  return ` Of the emissions from AI use, ${list.slice(0, -1).join(", ")}${list.length > 1 ? " and " : ""}${list[list.length - 1]}.${grid}`;
}

const PALETTE = ["#3b6e8f", "#6a9a5b", "#c08a3e", "#8c5d8f", "#5f7f7a", "#a65d57", "#7d7d7d"];

/** A horizontal stacked bar per year, drawn from the shown values. */
function yearChart(pub, colors) {
  const rd = (x) => rowDigits(pub, x);
  const rows = pub.years;
  if (!rows.length) return "";
  const max = Math.max(...rows.map((r) => r.total), 1e-9);
  const W = 640;
  const label = 56;
  const value = 96;
  const plot = W - label - value;
  const bar = 22;
  const gap = 12;
  const H = rows.length * (bar + gap) + gap;
  const parts = rows.map((r, i) => {
    const y = gap + i * (bar + gap);
    let x = label;
    const rects = pub.sources.map((s) => {
      const w = Math.round((r.values[s] / max) * plot * 100) / 100;
      const rect = w > 0 ? `<rect x="${x}" y="${y}" width="${w}" height="${bar}" fill="${colors[s]}"><title>${esc(pub.labels[s])}: ${kg(r.values[s], r.digits[s])} kg</title></rect>` : "";
      x = Math.round((x + w) * 100) / 100;
      return rect;
    });
    return `<text x="0" y="${y + bar * 0.7}" class="axis">${esc(r.year)}</text>${rects.join("")}<text x="${Math.round((x + 6) * 100) / 100}" y="${y + bar * 0.7}" class="num">${kg(r.total, rd(r.total))} kg</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Emissions by year and source">${parts.join("")}</svg>`;
}

/**
 * The page. `pub` is publicReport(...); `options.title` sets the heading and `options.intro`
 * adds a paragraph under it (plain text).
 */
export function renderHtml(pub, { title = null, intro = null } = {}) {
  const heading = title ?? (pub.name ? `${pub.name}: Greenhouse Gas Emissions` : "Greenhouse Gas Emissions");
  const colors = Object.fromEntries(pub.sources.map((s, i) => [s, PALETTE[i % PALETTE.length]]));
  const t = pub.totals;
  const rd = (x) => rowDigits(pub, x);
  const legend = pub.sources.map((s) => `<span class="key"><i style="background:${colors[s]}"></i>${esc(pub.labels[s])}</span>`).join("");
  const sourceRows = pub.sources
    .map((s) => `<tr><th scope="row">${esc(pub.labels[s])}</th><td>${kg(t[s].shown)}</td><td>${t[s].low === t[s].high ? "" : `${kg(t[s].low, digitsFor(t[s].shown))} to ${kg(t[s].high, digitsFor(t[s].shown))}`}</td></tr>`)
    .join("");
  const head = pub.sources.map((s) => `<th scope="col">${esc(pub.labels[s])}</th>`).join("");
  const yearRows = pub.years
    .map((y) => `<tr><th scope="row">${y.year}</th>${pub.sources.map((s) => `<td>${kg(y.values[s], y.digits[s])}</td>`).join("")}<td>${kg(y.total, rd(y.total))}</td><td>${kg(y.low, rd(y.total))} to ${kg(y.high, rd(y.total))}</td></tr>`)
    .join("");
  const monthRows = pub.months
    .filter((m) => m.total > 0)
    .map((m) => `<tr><th scope="row">${monthName(m.month)}</th>${pub.sources.map((s) => `<td>${kg(m.values[s], m.digits[s])}</td>`).join("")}<td>${kg(m.total, rd(m.total))}</td></tr>`)
    .join("");
  const ai = Object.values(pub.info ?? {}).find(isAiInfo) ?? null;
  const kd = ai ? digitsFor(ai.kwh.central, "kwh") : 0;
  const factorText = Object.entries(pub.factors ?? {}).map(([k, v]) => `${esc(k)} ${esc(v)}`).join(", ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(heading)}</title>
<style>
:root { --ink: #1f2a30; --muted: #5b6870; --rule: #d9dee1; --bg: #ffffff; --panel: #f4f6f7; --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 20px 64px; }
h1 { font-size: 1.7rem; line-height: 1.25; margin: 0 0 8px; }
h2 { font-size: 1.2rem; margin: 40px 0 12px; }
p { margin: 0 0 12px; }
.muted { color: var(--muted); font-size: 0.92rem; }
a { color: inherit; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin: 20px 0; }
.card { background: var(--panel); border-radius: 8px; padding: 14px 16px; }
.card b { display: block; font: 600 1.5rem/1.2 var(--mono); font-variant-numeric: tabular-nums; }
.card span { color: var(--muted); font-size: 0.88rem; }
table { width: 100%; border-collapse: collapse; font-size: 0.95rem; }
th, td { padding: 6px 8px; border-bottom: 1px solid var(--rule); text-align: right; }
th[scope="row"], thead th:first-child { text-align: left; font-weight: 500; }
td { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.scroll { overflow-x: auto; }
svg { width: 100%; height: auto; display: block; margin: 8px 0; }
svg .axis { font: 13px system-ui, sans-serif; fill: var(--muted); }
svg .num { font: 13px var(--mono); fill: var(--ink); }
.key { display: inline-flex; align-items: center; gap: 6px; margin-right: 16px; font-size: 0.9rem; }
.key i { width: 12px; height: 12px; border-radius: 2px; display: inline-block; }
</style>
</head>
<body>
<main>
<h1>${esc(heading)}</h1>
${intro ? `<p>${esc(intro)}</p>` : ""}
<p class="muted">Figures are in kg CO₂e and cover the period up to ${esc(pub.as_of)}.</p>
<div class="cards">
<div class="card"><b>${kg(t.all.shown, rd(t.all.shown))}</b><span>kg CO₂e in total</span></div>
${pub.sources.map((s) => `<div class="card"><b>${kg(t[s].shown)}</b><span>${esc(pub.labels[s])}</span></div>`).join("\n")}
</div>
${pub.equivalents ? `<p>${esc(pub.equivalents)}</p>` : ""}
<h2>Emissions by Year</h2>
<div>${legend}</div>
${yearChart(pub, colors)}
<div class="scroll"><table>
<thead><tr><th scope="col">Year</th>${head}<th scope="col">Total</th><th scope="col">Range</th></tr></thead>
<tbody>${yearRows}</tbody>
</table></div>
<h2>Emissions by Source</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Source</th><th scope="col">kg CO₂e</th><th scope="col">Range</th></tr></thead>
<tbody>${sourceRows}</tbody>
</table></div>
<h2>Emissions by Month</h2>
<p class="muted">Months with no emissions are left out.</p>
<div class="scroll"><table>
<thead><tr><th scope="col">Month</th>${head}<th scope="col">Total</th></tr></thead>
<tbody>${monthRows}</tbody>
</table></div>
${ai ? `<h2>AI Use</h2>
<p>AI use was ${fmt(ai.model_requests, 0)} model ${ai.model_requests === 1 ? "request" : "requests"}, ${fmt(ai.tokens, 0)} tokens and ${fmt(ai.kwh.central, kd)} kWh of data center electricity (range ${fmt(ai.kwh.low, kd)} to ${fmt(ai.kwh.high, kd)}).${aiParts(ai)}</p>
<p class="muted">No AI company publishes the measured energy of its models. This report gives each model the published factors of a class of measured open models (<a href="https://doi.org/10.1016/j.spc.2026.11.003">Llopis-Garcia 2026</a>).</p>` : ""}
${factorText ? `<p class="muted">Factor versions: ${factorText}.</p>` : ""}
<p class="muted">Each range comes from the low and high factor of its source. Year and month figures are rounded so that they add up to the totals shown. This page was made with emissions-tracker.</p>
</main>
</body>
</html>
`;
}
