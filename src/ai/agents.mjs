// Agent modules: each one reads one AI tool's local records on this machine.
//
// An agent module is an ES module whose default export is
//
//   {
//     id: "my-agent",            // the name used with --tools
//     tool: "my-agent",          // the `tool` value of its rows; add it to the collector's `tools`
//     async collect({ match, since, env, now, paths }) {
//       return { calls: Map<id, call> | call[], files: number };
//     },
//   }
//
// `match` is a RegExp for the project paths to count, `since` a time in ms (0 for all files).
// Each call follows the fields and token convention in src/ai/calls.mjs. Give each call a
// stable `id`, and a `request_id` when the tool reports one. List custom agents under
// "agents" in emissions-tracker.json. See docs/extending.md.
import { isAbsolute, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { agentFolders, machineHome } from "../config.mjs";
import { collectCalls, unloggedCalls } from "./readers/claude-code.mjs";
import { collectCodex } from "./readers/codex.mjs";
import { collectGemini } from "./readers/gemini-cli.mjs";
import { collectAntigravity } from "./readers/antigravity.mjs";

/** Where each built-in agent keeps its files. Environment variables follow each agent's own. */
export function defaultPaths(env = process.env) {
  const f = agentFolders(env);
  return {
    claudeProjects: join(f.claude, "projects"),
    codexHome: f.codex,
    geminiDir: f.gemini,
    antigravityFile: join(machineHome(env), "antigravity.jsonl"),
  };
}

export const BUILTIN_AGENTS = [
  {
    id: "claude",
    tool: "claude-code",
    async collect({ match, since, now, paths }) {
      const { calls, files } = await collectCalls(paths.claudeProjects, match, since);
      const unlogged = await unloggedCalls(paths.claudeProjects, match, calls, since);
      for (const u of unlogged) calls.set(u.id, { ...u, collected_at: now });
      return { calls, files, shortfalls: unlogged.length };
    },
  },
  { id: "codex", tool: "codex", collect: ({ match, since, paths }) => collectCodex(paths.codexHome, match, since) },
  { id: "gemini", tool: "gemini-cli", collect: ({ match, since, paths }) => collectGemini(paths.geminiDir, match, since) },
  { id: "antigravity", tool: "antigravity", collect: ({ match, since, paths }) => collectAntigravity(paths.antigravityFile, match, since) },
];

/** The `tool` names of the built-in agents. The collector rejects pushed rows from other tools unless its `tools` option adds them. */
export const KNOWN_TOOLS = BUILTIN_AGENTS.map((a) => a.tool);

/** Check an agent module's shape, so a mistake fails with a clear message. */
export function checkAgent(mod, where) {
  if (!mod || typeof mod.id !== "string" || typeof mod.tool !== "string" || typeof mod.collect !== "function") {
    throw new Error(`${where} is not an agent module: its default export needs id, tool and collect(ctx) (docs/extending.md)`);
  }
  return mod;
}

/** The built-in agents plus those listed (as paths or package names) in `specs`. */
export async function loadAgents(specs = [], baseDir = process.cwd()) {
  const out = [...BUILTIN_AGENTS];
  for (const spec of specs ?? []) {
    if (spec && typeof spec === "object" && typeof spec.collect === "function") {
      out.push(checkAgent(spec, spec.id ?? "an agent"));
      continue;
    }
    const target = spec.startsWith(".") || isAbsolute(spec) ? pathToFileURL(resolvePath(baseDir, spec)).href : spec;
    const imported = await import(target);
    out.push(checkAgent(imported.default ?? imported, spec));
  }
  return out;
}
