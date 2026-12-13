// Cloud coding sessions (Claude Code on the web, and other agents that run in a fresh container).
//
// A cloud session starts from a container without the user's settings, so `setup` cannot reach it,
// and its session files are deleted with the container. The repository's own settings do reach
// it. `tag --cloud` adds a Claude Code Stop hook to .claude/settings.json; after each turn the hook
// runs `emissions-tracker hook`, which records the session's AI use in one of two ways:
//
//   push    when a collector endpoint is known, send the calls to it. The token can come from
//           the cloud environment's network secrets, which the platform's proxy adds to requests
//           to the collector's host, so no token is stored in the container or the repository.
//   ledger  otherwise, or when the push fails, write the calls to a ledger file in the
//           repository (one file per session), for the session to commit.
//
// See docs/cloud.md.

/** True in a Claude Code cloud session. */
export const isCloudSession = (env = process.env) => env.CLAUDE_CODE_REMOTE === "true";

/** Placeholder sent when no token is set in a cloud session: the platform's proxy replaces it. */
export const PROXY_TOKEN = "set-by-proxy";

const PACKAGE = "github:Ecosystem-Science-Lab/emissions-tracker";

/** Ends every hook command this package writes, so `tag` can find and replace it. */
export const HOOK_MARK = "# emissions-tracker cloud hook";

/**
 * The shell command the Stop hook runs. It exits at once outside a cloud session. In one, it uses
 * an installed `emissions-tracker`, then the project's node_modules copy, then npx.
 */
export function cloudHookCommand(args = "") {
  const a = args ? ` ${args}` : "";
  const local = '"$CLAUDE_PROJECT_DIR/node_modules/emissions-tracker/bin/emissions-tracker.mjs"';
  return [
    `[ "$CLAUDE_CODE_REMOTE" = true ] || exit 0;`,
    // Node's fetch uses HTTPS_PROXY only with this set (Node 22.21 and later); the proxy is where
    // the platform adds network secrets.
    `export NODE_USE_ENV_PROXY=1;`,
    `if command -v emissions-tracker >/dev/null 2>&1; then emissions-tracker hook${a};`,
    `elif [ -f ${local} ]; then node ${local} hook${a};`,
    `else npx --yes ${PACKAGE} hook${a}; fi`,
  ].join(" ");
}

const isOurs = (h) => typeof h?.command === "string" && h.command.includes(HOOK_MARK);

/** Repository settings with the Stop hook added once. `command` replaces the default command. */
export function mergeRepoCloudHook(settings, command = cloudHookCommand()) {
  if (!command.includes(HOOK_MARK)) command = `${command} ${HOOK_MARK}`;
  const hooks = { ...(settings.hooks ?? {}) };
  const groups = (hooks.Stop ?? []).map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
  groups.push({ hooks: [{ type: "command", command, timeout: 120 }] });
  hooks.Stop = groups;
  return { ...settings, hooks };
}

/** Repository settings with the Stop hook taken out. */
export function removeRepoCloudHook(settings) {
  if (!settings.hooks?.Stop) return settings;
  const groups = settings.hooks.Stop.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
  const hooks = { ...settings.hooks };
  if (groups.length) hooks.Stop = groups;
  else delete hooks.Stop;
  const out = { ...settings, hooks };
  if (!Object.keys(hooks).length) delete out.hooks;
  return out;
}

/** The ledger label for a cloud session: cloud-<first 12 characters of the session ID>. */
export function cloudLabel(sessionId) {
  const id = String(sessionId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  return id ? `cloud-${id}` : "cloud";
}

/** A RegExp source that matches the folder name exactly as a path segment. */
export const folderPattern = (name) => `(^|/)${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|$)`;
