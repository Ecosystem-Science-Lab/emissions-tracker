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
  return {
    name: cfg.name ?? null,
    today,
    labels: Object.fromEntries(lines.map((l) => [l.key, l.label])),
    shown,
    equivalents: cfg.equivalents === false || !shown.sources.length ? null : equivalents(shown.totals.all.shown),
    info: Object.fromEntries(lines.filter((l) => l.info).map((l) => [l.key, l.info])),
    factors: Object.assign({}, ...lines.map((l) => l.factors ?? {})),
    details: Object.fromEntries(lines.filter((l) => l.details).map((l) => [l.key, l.details])),
    notes: oneNotePerFile(allLines.flatMap((l) => l.notes.map((note) => ({ ...note, source: l.key, label: l.label })))),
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
