// Shared by the tests. This file is not a test (the test command runs only *.test.mjs).
import { main } from "../bin/emissions-tracker.mjs";

const KEYS = ["HOME", "USERPROFILE", "EMISSIONS_TRACKER_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "EMISSIONS_TRACKER_TOKEN", "EMISSIONS_TRACKER_ENDPOINT"];

/** Run `fn` with this process's home-related variables pointed at temporary folders, since `main` reads them. */
export async function withEnv(env, fn) {
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    for (const k of KEYS) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
}

/** The variables for a temporary home folder `root`: nothing under it is the real home. */
export const homeEnv = (root) => ({ HOME: root, USERPROFILE: root, EMISSIONS_TRACKER_HOME: `${root}/.emissions-tracker`, CLAUDE_CONFIG_DIR: `${root}/.claude`, CODEX_HOME: `${root}/.codex` });

/** Run the CLI with plain values. Gives the lines written to each stream. */
export async function cli(argv, { env = {}, cwd, stdin = null } = {}) {
  let out = "";
  let err = "";
  await main(argv, { env, cwd, stdin, out: { write: (t) => (out += t) }, err: { write: (t) => (err += t) } });
  return { out: out.split("\n").slice(0, -1), err: err.split("\n").slice(0, -1) };
}
