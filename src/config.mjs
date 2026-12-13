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

const PROJECT_DEFAULTS = {
  name: null,
  match: null,
  aiLedgerDir: "data/ai-use",
  aiLiveStore: null,
  travelLedger: "data/travel.json",
  otherLedger: "data/other.json",
  aiFactors: null,
  flightFactors: null,
  airports: null,
  equivalents: true,
};
const PATH_KEYS = ["aiLedgerDir", "aiLiveStore", "travelLedger", "otherLedger", "aiFactors", "flightFactors", "airports"];

/**
 * Project settings with defaults and absolute paths. `file` defaults to emissions-tracker.json
 * in `cwd`; a missing default file gives the defaults, a missing named file is an error.
 */
export async function loadProjectConfig({ file = null, cwd = process.cwd() } = {}) {
  const path = resolve(cwd, file || "emissions-tracker.json");
  const found = await readJson(path, null);
  if (file && !found) throw new Error(`Cannot read the project settings file ${path}`);
  const cfg = { ...PROJECT_DEFAULTS, ...(found ?? {}) };
  const base = found ? dirname(path) : cwd;
  for (const k of PATH_KEYS) if (cfg[k]) cfg[k] = resolve(base, cfg[k]);
  cfg.file = found ? path : null;
  return cfg;
}
