// A self-contained HTML page from the public report (publicReport in build.mjs). It uses only
// the shown, rounded figures, so it can be published as it is. Restyle it through the CSS
// variables at the top of the page, or build your own page from the JSON.
import { ZERO_LIMIT } from "./series.mjs";
import { digitsFor, formatNumber, roundTo, aiSources, rowDigits } from "./text.mjs";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n, digits) => formatNumber(n, "kg", { digits });
const kg = (n, digits) => fmt(n, digits);
// One source in one year or one month. A 0 shows as "0" when the source has no month value other than 0
// in that period. A 0 that comes from months that cancel keeps its decimals, such as 0.00.
const cell = (n, digits, active) => (n === 0 && !active ? "0" : fmt(n, digits));
const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const PART_NAMES = { electricity: "data center electricity", training: "model training", hardware: "the manufacture of the servers", construction: "the construction of the data centers" };

/** Sentences on the four parts of the AI figure and on the grid, for a source that publishes them. */
function aiParts(ai, name) {
  const shares = ai.kg_co2e_share_percent;
  const keys = shares ? Object.keys(PART_NAMES).filter((k) => k in shares) : [];
  const list = keys.map((k) => `${PART_NAMES[k]} is ${shares[k] < 1 ? "less than 1%" : `${fmt(shares[k], 0)}%`}`);
  const grid = ai.grid ? ` The grid factor is ${fmt(ai.grid.g_co2e_per_kwh / 1000, 3)} kg CO₂e per kWh${ai.grid.name ? ` (${esc(ai.grid.name)} average${ai.grid.year ? `, ${esc(ai.grid.year)}` : ""})` : ""}.` : "";
  if (!list.length) return "";
  return ` Of the emissions from ${name}, ${list.slice(0, -1).join(", ")}${list.length > 1 ? " and " : ""}${list[list.length - 1]}.${grid}`;
}

/** The paragraph for one AI use source. `label` is null when the report has one AI source. */
function aiParagraph({ label, info: ai }) {
  const name = label === null ? "AI use" : esc(label);
  const kd = digitsFor(ai.kwh.central, "kwh");
  return `<p>${name} was ${fmt(ai.model_requests, 0)} model ${ai.model_requests === 1 ? "request" : "requests"}, ${fmt(ai.tokens, 0)} tokens and ${fmt(ai.kwh.central, kd)} kWh of data center electricity (range ${fmt(ai.kwh.low, kd)} to ${fmt(ai.kwh.high, kd)}).${aiParts(ai, name)}</p>`;
}

const PALETTE = ["#3b6e8f", "#6a9a5b", "#c08a3e", "#8c5d8f", "#5f7f7a", "#a65d57", "#7d7d7d"];

/**
 * A horizontal stacked bar per year, drawn from the shown values. Values above 0 stack to the
 * right of the zero position and values below 0 stack to the left of it. When a value is below 0,
 * a zero line marks the zero position. Each side of the plot reserves space for its longest total label.
 */
function yearChart(pub, colors) {
  const rd = (x) => rowDigits(pub, x);
  const rows = pub.years;
  if (!rows.length) return "";
  const r2 = (x) => Math.round(x * 100) / 100;
  const sum = (r, pick) => pub.sources.reduce((a, s) => a + pick(r.values[s]), 0);
  const pos = (r) => roundTo(sum(r, (v) => Math.max(v, 0)), 2);
  const neg = (r) => roundTo(sum(r, (v) => Math.min(v, 0)), 2);
  const hi = Math.max(0, ...rows.map(pos));
  const lo = Math.min(0, ...rows.map(neg));
  const span = Math.max(hi - lo, 1e-9);
  const W = 640;
  const label = 56;
  const numText = (r) => `${fmt(r.total, rd(r.total))} kg`;
  // Space for the longest total label on each side: a 6 px gap and 8 px a character
  // (13 px mono). Never less than 96, so pages with short labels keep their layout.
  const room = (rs) => Math.max(96, ...rs.map((r) => 6 + numText(r).length * 8));
  const value = room(rows.filter((r) => r.total >= 0));
  const left = lo < 0 ? room(rows.filter((r) => r.total < 0)) : 0;
  const plot = W - label - left - value;
  const zero = r2(label + left + (-lo / span) * plot);
  const bar = 22;
  const gap = 12;
  const H = rows.length * (bar + gap) + gap;
  const parts = rows.map((r, i) => {
    const y = gap + i * (bar + gap);
    let right = zero;
    let leftEnd = zero;
    const rects = pub.sources.map((s) => {
      const v = r.values[s];
      const w = r2((Math.abs(v) / span) * plot);
      if (!(w > 0)) return "";
      let x;
      if (v > 0) {
        x = right;
        right = r2(right + w);
      } else {
        leftEnd = r2(leftEnd - w);
        x = leftEnd;
      }
      return `<rect x="${x}" y="${y}" width="${w}" height="${bar}" fill="${colors[s]}"><title>${esc(pub.labels[s])}: ${kg(v, r.digits[s])} kg</title></rect>`;
    });
    const text = numText(r);
    const num = r.total < 0
      ? `<text x="${r2(leftEnd - 6)}" y="${y + bar * 0.7}" class="num" text-anchor="end">${text}</text>`
      : `<text x="${r2(right + 6)}" y="${y + bar * 0.7}" class="num">${text}</text>`;
    return `<text x="0" y="${y + bar * 0.7}" class="axis">${esc(r.year)}</text>${rects.join("")}${num}`;
  });
  const line = lo < 0 ? `<line x1="${zero}" x2="${zero}" y1="0" y2="${H}" class="zero"/>` : "";
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Emissions by year and source">${parts.join("")}${line}</svg>`;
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
    .map((y) => `<tr><th scope="row">${y.year}</th>${pub.sources.map((s) => `<td>${cell(y.values[s], y.digits[s], pub.months.some((m) => m.month.startsWith(y.year) && Math.abs(m.values[s]) > ZERO_LIMIT))}</td>`).join("")}<td>${kg(y.total, rd(y.total))}</td><td>${kg(y.low, rd(y.total))} to ${kg(y.high, rd(y.total))}</td></tr>`)
    .join("");
  const monthRows = pub.months
    .filter((m) => pub.sources.some((s) => Math.abs(m.values[s]) > ZERO_LIMIT))
    .map((m) => `<tr><th scope="row">${monthName(m.month)}</th>${pub.sources.map((s) => `<td>${cell(m.values[s], m.digits[s], false)}</td>`).join("")}<td>${kg(m.total, rd(m.total))}</td></tr>`)
    .join("");
  const ais = aiSources(pub);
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
@media screen and (max-width: 800px) {
  .by-year th:first-child, .by-month th:first-child { position: sticky; left: 0; background: var(--bg); box-shadow: inset -1px 0 var(--rule); }
  .by-year tr > :nth-last-child(2), .by-month tr > :last-child { position: sticky; right: 0; background: var(--bg); box-shadow: inset 1px 0 var(--rule); }
}
svg { width: 100%; height: auto; display: block; margin: 8px 0; }
svg .axis { font: 13px system-ui, sans-serif; fill: var(--muted); }
svg .zero { stroke: var(--muted); stroke-width: 1; }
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
<div class="scroll"><table class="by-year">
<thead><tr><th scope="col">Year</th>${head}<th scope="col">Total</th><th scope="col">Range</th></tr></thead>
<tbody>${yearRows}</tbody>
</table></div>
<h2>Emissions by Source</h2>
<div class="scroll"><table>
<thead><tr><th scope="col">Source</th><th scope="col">kg CO₂e</th><th scope="col">Range</th></tr></thead>
<tbody>${sourceRows}</tbody>
</table></div>
<h2>Emissions by Month</h2>
<p class="muted">Months in which every source shows 0 are left out.</p>
<div class="scroll"><table class="by-month">
<thead><tr><th scope="col">Month</th>${head}<th scope="col">Total</th></tr></thead>
<tbody>${monthRows}</tbody>
</table></div>
${ais.length ? `<h2>AI Use</h2>
${ais.map(aiParagraph).join("\n")}
<p class="muted">No AI company publishes the measured energy of its models. This report gives each model the published factors of a class of measured open models (<a href="https://doi.org/10.1016/j.spc.2026.11.003">Llopis-Garcia 2026</a>). In the package's own factors, the energy of cached input is based on measurements of two open models (<a href="https://arxiv.org/abs/2612.20495">Sreenivasa 2026</a>, <a href="https://arxiv.org/abs/2610.39621">Krupp and others 2026</a>).</p>` : ""}
${factorText ? `<p class="muted">Factor versions: ${factorText}.</p>` : ""}
<p class="muted">Each range comes from the low and high factor of its source. Year and month figures are rounded so that they add up to the totals shown.</p>
<p class="muted">This page was made with <a href="https://github.com/Ecosystem-Science-Lab/emissions-tracker" rel="noreferrer">emissions-tracker</a>.</p>
</main>
</body>
</html>
`;
}
