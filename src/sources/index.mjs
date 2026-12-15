// Source modules: each one turns some activity into kg CO2e by month.
//
// A source module is an ES module whose default export is
//
//   {
//     name: "car-miles",                       // used in error messages
//     options: ["file"],                       // optional: the option names it accepts; others are an error
//     async load(ctx) {                        // ctx: see below
//       return [{ key, label, months, info?, factors?, details?, notes? }];
//     },
//   }
//
// load() receives
//   ctx.options   the module's entry in emissions-tracker.json, without "module"
//   ctx.today     "YYYY-MM-DD"; leave out anything dated after it
//   ctx.resolve   (path) => absolute path, relative to the settings file
//   ctx.config    the whole project settings object
// and returns one or more report lines (a module may return several, as "entries" does, one
// per category):
//   key       stable identifier, letters, digits, "_" or "-"; unique across the report, never "all"
//   label     shown in reports
//   months    { "YYYY-MM": { low, central, high } } in kg CO2e
//   info      optional, PUBLISHED as is: only totals that reveal nothing private
//   factors   optional, PUBLISHED: { name: version } of the factor sets used
//   details   optional, kept private: anything useful to the owner (never published)
//   notes     optional, kept private: [{ code, text, count?, file? }], one full sentence each, printed by `report`
// A module can also return a notes-only line, { label?, notes }, with no key, months, info, factors or
// details. Use it for a note that belongs to no report line (for example, a file with no usable rows).
//
// See docs/extending.md.
import { pathToFileURL } from "node:url";
import { isAbsolute, resolve as resolvePath } from "node:path";
import aiUse from "./ai-use.mjs";
import airTravel from "./air-travel.mjs";
import entries from "./entries.mjs";
import activity from "./activity.mjs";
import { DEFAULT_SOURCES } from "./defaults.mjs";

export const BUILTIN_SOURCES = { "ai-use": aiUse, "air-travel": airTravel, entries, activity };

export { DEFAULT_SOURCES };

/** Check a module's shape, so a mistake fails with a clear message. */
export function checkSource(mod, where) {
  if (!mod || typeof mod.load !== "function") throw new Error(`${where} is not a source module: its default export needs a load(ctx) function (docs/extending.md)`);
  return mod;
}

/**
 * The module for one entry of `sources`: a built-in name, a path (relative to `baseDir`),
 * or an installed package name. An object with a load function is used as it is.
 */
export async function resolveSource(spec, baseDir) {
  if (spec && typeof spec === "object" && typeof spec.load === "function") return spec;
  const name = typeof spec === "string" ? spec : spec?.module;
  if (!name) throw new Error(`A source entry has no "module": ${JSON.stringify(spec)}`);
  if (Object.hasOwn(BUILTIN_SOURCES, name)) return BUILTIN_SOURCES[name];
  const target = name.startsWith(".") || isAbsolute(name) ? pathToFileURL(resolvePath(baseDir, name)).href : name;
  const imported = await import(target);
  return checkSource(imported.default ?? imported, name);
}

const KEY = /^[A-Za-z0-9_-]{1,60}$/;

/**
 * Stop on an option that the module does not list. A module that lists its option names rejects
 * any other, so a misspelled or renamed option fails and a default path does not replace it
 * without notice.
 */
export function checkOptions(mod, options, name) {
  if (!Array.isArray(mod.options)) return;
  const unknown = Object.keys(options).filter((k) => !["key", "label", "module", ...mod.options].includes(k));
  if (unknown.length) throw new Error(`source "${name}" does not accept the option "${unknown[0]}". It accepts: key, label, ${mod.options.join(", ")}`);
}

/** The path resolver that sources get as `ctx.resolve`: against the settings folder; null for an empty path. */
export const resolverFor = (cfg) => (p) => (p ? resolvePath(cfg.baseDir ?? process.cwd(), p) : null);

/** Run every source of a project and return its report lines, checked. */
export async function loadSources(cfg, { today }) {
  const specs = cfg.sources ?? DEFAULT_SOURCES;
  const lines = [];
  const seen = new Set();
  for (const spec of specs) {
    const mod = await resolveSource(spec, cfg.baseDir ?? process.cwd());
    const options = typeof spec === "object" && typeof spec.load !== "function" ? Object.fromEntries(Object.entries(spec).filter(([k]) => k !== "module")) : {};
    checkOptions(mod, options, mod.name ?? spec.module);
    const ctx = { options, today, config: cfg, resolve: resolverFor(cfg) };
    for (const line of (await mod.load(ctx)) ?? []) {
      const where = `source "${mod.name ?? spec.module ?? spec}"`;
      if (line.key == null && Array.isArray(line.notes) && ["months", "info", "factors", "details"].every((f) => line[f] == null)) {
        if (!line.notes.every((x) => x && typeof x.code === "string" && typeof x.text === "string")) throw new Error(`${where}: each note needs a "code" and a "text" (docs/extending.md)`);
        lines.push({ key: null, label: line.label ?? null, months: {}, notes: line.notes });
        continue;
      }
      if (typeof line.key !== "string") throw new Error(`${where} returned an invalid key: the value ${String(line.key)} is of type ${line.key === null ? "null" : typeof line.key}, and a key must be text.`);
      if (!KEY.test(line.key)) throw new Error(`${where} returned an invalid key "${line.key}". A key has 1 to 60 letters, digits, hyphens or underscores.`);
      if (line.key === "__proto__") throw new Error(`${where} returned the key "__proto__", which is a reserved name`);
      if (line.key === "all") throw new Error(`${where} returned the key "all", which the report uses for the grand total`);
      if (seen.has(line.key)) throw new Error(`${where} returned the key "${line.key}", which another source already uses`);
      for (const [m, r] of Object.entries(line.months ?? {})) {
        if (!/^\d{4}-\d{2}$/.test(m) || ![r?.low, r?.central, r?.high].every(Number.isFinite)) throw new Error(`${where}, key "${line.key}": month "${m}" must be YYYY-MM and must have numbers for low, central and high`);
      }
      if (line.notes != null && !(Array.isArray(line.notes) && line.notes.every((x) => x && typeof x.code === "string" && typeof x.text === "string"))) throw new Error(`${where}, key "${line.key}": each note needs a "code" and a "text" (docs/extending.md)`);
      seen.add(line.key);
      lines.push({ label: line.key, months: {}, ...line, notes: line.notes ?? [] });
    }
  }
  return lines;
}
