// Run a project's source modules and build the report data.
import { monthlySeries, shownFigures, ZERO_LIMIT } from "./series.mjs";
import { equivalents } from "./equivalents.mjs";
import { loadSources } from "../sources/index.mjs";

/** The notes without a repeat: a note with a file is left out when an earlier note has the same code, file and text (two sources can read one file). */
function oneNotePerFile(notes) {
  const seen = new Map();
  return notes.filter((note) => {
    if (!note.file) return true;
    const files = seen.get(note.code) ?? new Map();
    seen.set(note.code, files);
    const texts = files.get(note.file) ?? new Set();
    files.set(note.file, texts);
    if (texts.has(note.text)) return false;
    texts.add(note.text);
    return true;
  });
}

/** The name of a report line: its label, or its key when the label is empty or blank. */
const nameOf = (l) => (l.label != null && String(l.label).trim() ? String(l.label) : l.key);

/**
 * The label of each report line. When two or more lines have the same name, each of them gets its key in parentheses,
 * for example "Air travel (travel_home)". A label that is empty or blank becomes the key, and a label that is not text becomes text.
 */
function labelsOf(lines) {
  const counts = new Map();
  for (const l of lines) counts.set(nameOf(l), (counts.get(nameOf(l)) ?? 0) + 1);
  return Object.fromEntries(lines.map((l) => [l.key, counts.get(nameOf(l)) > 1 ? `${nameOf(l)} (${l.key})` : nameOf(l)]));
}

/**
 * The report data for a project (settings from loadProjectConfig). `today` ("YYYY-MM-DD")
 * leaves out anything dated after it. The result includes each source's private `details`
 * (for AI use, the full summary with hourly totals) and the `notes` of every source: pass only publicReport(...) to a browser.
 */
export async function buildReport(cfg, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const allLines = await loadSources(cfg, { today });
  // A notes-only line has no key. It only gives notes.
  const lines = allLines.filter((l) => l.key !== null);
  // A source with no value other than 0 is left out of the series.
  const recorded = lines.filter((l) => Object.values(l.months).some((r) => Math.abs(r.central) > ZERO_LIMIT));
  const series = monthlySeries(Object.fromEntries(recorded.map((l) => [l.key, l.months])), today.slice(0, 7));
  const shown = shownFigures(series);
  const labels = labelsOf(lines);
  // With two or more AI use sources, a note that names no file starts with the name of its source.
  const ai = lines.filter((l) => Number.isFinite(l.info?.model_requests) && Number.isFinite(l.info.tokens) && ["low", "central", "high"].every((k) => Number.isFinite(l.info.kwh?.[k])));
  // (Like isAiInfo in text.mjs, but a source with 0 requests also counts, because it can still have notes.)
  const named = ai.length > 1 ? new Set(ai.map((l) => l.key)) : new Set();
  const textOf = (l, note) => (named.has(l.key) && !note.file ? `${labels[l.key]}: ${note.text}` : note.text);
  return {
    name: cfg.name ?? null,
    today,
    labels,
    shown,
    equivalents: cfg.equivalents === false || !shown.sources.length ? null : equivalents(shown.totals.all.shown),
    info: Object.fromEntries(lines.filter((l) => l.info).map((l) => [l.key, l.info])),
    factors: Object.assign({}, ...lines.map((l) => l.factors ?? {})),
    details: Object.fromEntries(lines.filter((l) => l.details).map((l) => [l.key, l.details])),
    notes: oneNotePerFile(allLines.flatMap((l) => l.notes.map((note) => ({ ...note, text: textOf(l, note), source: l.key, label: l.label })))),
  };
}

/**
 * The part of a report that is safe to publish: shown (rounded) month and year totals per
 * source, each source's public `info`, the equivalents and the factor versions.
 */
export function publicReport(r) {
  return {
    name: r.name,
    as_of: r.today,
    unit: "kg CO2e",
    sources: r.shown.sources,
    labels: Object.fromEntries(r.shown.sources.map((k) => [k, r.labels[k]])),
    totals: r.shown.totals,
    years: r.shown.years,
    months: r.shown.months,
    equivalents: r.equivalents?.sentence ?? null,
    info: r.info,
    factors: r.factors,
  };
}
