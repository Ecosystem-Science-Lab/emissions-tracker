// Where settings live.
//
// Machine settings (written by `emissions-tracker setup`, holds the collector token):
//   $EMISSIONS_TRACKER_HOME/config.json, default ~/.emissions-tracker/config.json
//   { "endpoint": "https://example.org/ai-use", "token": "...", "match": "my-project", "project": "my-project" }
//
// Project settings (optional, committed with the ledgers, no secrets):
//   emissions-tracker.json in the working directory, or the file given with --config.
//   Paths in it are relative to the file. See docs/configuration.md.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readJson } from "./util/files.mjs";
import { DEFAULT_SOURCES } from "./sources/defaults.mjs";

export const machineHome = (env = process.env) => resolve(env.EMISSIONS_TRACKER_HOME || join(homedir(), ".emissions-tracker"));

export const machineConfigFile = (env = process.env) => join(machineHome(env), "config.json");

export const loadMachineConfig = async (env = process.env) => readJson(machineConfigFile(env), {});

/**
 * The collector URLs for a base URL. The base is the address under which the collector answers
 * /v1/logs, /v1/calls, /v1/metrics and /v1/traces. A URL that already ends in /v1/logs or
 * /v1/calls is accepted and reduced to its base.
 */
export function endpoints(url) {
  const base = String(url || "").trim().replace(/\/+$/, "").replace(/\/v1\/(logs|calls)$/, "");
  if (!/^https?:\/\/[^/]+/.test(base)) throw new Error(`Not a collector URL: "${url}". Give the base URL, e.g. https://example.org/ai-use`);
  return { base, logs: `${base}/v1/logs`, calls: `${base}/v1/calls` };
}

/**
 * Project settings with defaults. `file` defaults to emissions-tracker.json in `cwd`; a missing
 * default file gives the defaults, a missing named file is an error. Source paths are resolved
 * against `baseDir`, the folder of the settings file.
 *
 *   { "name": "Example Lab", "match": "example-lab", "equivalents": true,
 *     "sources": [ { "module": "ai-use", "ledgerDir": "data/ai-use" }, ... ],
 *     "agents": [ "./agents/my-agent.mjs" ] }
 *
 * Without "sources", the defaults in src/sources/index.mjs apply (AI use, air travel, entries).
 */
export async function loadProjectConfig({ file = null, cwd = process.cwd() } = {}) {
  const path = resolve(cwd, file || "emissions-tracker.json");
  const found = await readJson(path, null);
  if (file && !found) throw new Error(`Cannot read the project settings file ${path}`);
  const cfg = { name: null, match: null, equivalents: true, sources: null, agents: [], ...(found ?? {}) };
  if (cfg.sources !== null && !Array.isArray(cfg.sources)) throw new Error(`"sources" in ${path} must be a list`);
  cfg.baseDir = found ? dirname(path) : cwd;
  cfg.file = found ? path : null;
  return cfg;
}

/** The options of the project's first source with this module name, or null. */
export function sourceOptions(cfg, module) {
  const list = cfg.sources ?? DEFAULT_SOURCES;
  const spec = list.find((s) => (typeof s === "string" ? s : s?.module) === module);
  return spec ? (typeof spec === "string" ? {} : spec) : null;
}

/** A copy of the settings with extra options merged into the sources of one module (added if absent). */
export function withSourceOptions(cfg, module, extra) {
  const list = cfg.sources ?? DEFAULT_SOURCES;
  let hit = false;
  const sources = list.map((s) => {
    const spec = typeof s === "string" ? { module: s } : s;
    if (spec?.module !== module) return s;
    hit = true;
    return { ...spec, ...extra };
  });
  if (!hit) sources.push({ module, ...extra });
  return { ...cfg, sources };
}
