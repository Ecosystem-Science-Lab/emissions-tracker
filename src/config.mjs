// Where settings live.
//
// Machine settings (written by `emissions-tracker setup`, holds the collector token):
//   $EMISSIONS_TRACKER_HOME/config.json, default ~/.emissions-tracker/config.json
//   { "endpoint": "https://example.org/ai-use", "token": "...", "match": "my-project", "project": "my-project" }
//
// Project settings (optional, committed with the data files, no secrets):
//   emissions-tracker.json in the working directory, or the file given with --config.
//   Paths in it are relative to the file. See docs/configuration.md.
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readJson } from "./util/files.mjs";
import { trimSlashes } from "./util/text.mjs";
import { DEFAULT_SOURCES } from "./sources/defaults.mjs";

/** The home folder for `env`: on Windows USERPROFILE, then HOME; elsewhere HOME. Then os.homedir(). */
export const homeDir = (env = process.env) => (process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME) || homedir();

/** The settings folder of each agent that this package reads, from the agent's own environment variable or its default in the home folder. */
export const agentFolders = (env = process.env) => {
  const home = homeDir(env);
  return { claude: env.CLAUDE_CONFIG_DIR || join(home, ".claude"), codex: env.CODEX_HOME || join(home, ".codex"), gemini: join(home, ".gemini") };
};

export const machineHome = (env = process.env) => resolve(env.EMISSIONS_TRACKER_HOME || join(homeDir(env), ".emissions-tracker"));

export const machineConfigFile = (env = process.env) => join(machineHome(env), "config.json");

export const loadMachineConfig = async (env = process.env) => readJson(machineConfigFile(env), { missing: {} });

const USER_INFO = "Not a collector URL. A collector URL has no user name or password. Give the address without them, and give the collector token to setup with --token or in EMISSIONS_TRACKER_TOKEN.";

const NOT_URL = "Not a collector URL. Give a valid HTTP or HTTPS base URL, for example https://example.org/ai-use.";

/**
 * Read a collector address. `raw` is the address with its final slashes and one /v1/logs or /v1/calls suffix removed;
 * a slash left before that suffix stays in it, because an explicit send address sends to exactly that path.
 * `base` is `raw` without those slashes too, and is what `setup` saves. The messages do not repeat the address, because it can hold a credential.
 */
function parseCollector(url) {
  const text = String(url || "").trim();
  // The calls and logs paths are added to the end, so a query or fragment would swallow them.
  if (/[?#]/.test(text)) throw new Error("Not a collector URL. A collector URL has no query and no fragment.");
  // A user name or password in the address would be written to settings files and backup copies, and Node's fetch refuses to send to it with an error that repeats it.
  if (addressParts(text).userInfo) throw new Error(USER_INFO);
  const raw = trimSlashes(text).replace(/\/v1\/(logs|calls)$/, "");
  const base = trimSlashes(raw);
  // One suffix is removed. A second one would be a path of the collector, and reading the saved address again would remove it.
  if (/\/v1\/(logs|calls)$/.test(base)) throw new Error("Not a collector URL. Give the base URL with at most one /v1/logs or /v1/calls suffix.");
  let valid = /^https?:\/\/[^/]+/i.test(base);
  if (valid) {
    try {
      new URL(base);
    } catch {
      valid = false;
    }
  }
  if (!valid) throw new Error(NOT_URL);
  return { raw, base };
}

const SLASH_BEFORE_SUFFIX = "Not a collector URL. Remove the slash before /v1/logs or /v1/calls, or give the base URL, for example https://example.org/ai-use.";

/**
 * One rule for the parts of an address that a message or a backup copy must not show, read the way the URL parser that `fetch` and the agents use reads it.
 * Returns { text, userInfo, cut }. `userInfo` is true when the address has a user name or password, and `cut` when it has a query or fragment.
 * `text` is the address as written when it has neither. Otherwise it is the scheme, host, port and path only, or null when those cannot be told
 * (no scheme, or text that is not a URL). `text` is null for a value that is not text.
 */
export function addressParts(value) {
  if (typeof value !== "string") return { text: null, userInfo: false, cut: false };
  const t = value.trim();
  const cut = /[?#]/.test(t);
  let u = null;
  try {
    u = new URL(t);
  } catch {
    // Not an absolute URL: read it as text below.
  }
  if (u?.host) {
    const userInfo = Boolean(u.username || u.password);
    return { text: userInfo || cut ? `${u.protocol}//${u.host}${u.pathname}` : t, userInfo, cut };
  }
  // No host: the text has no scheme (user:pw@host/x, //user:pw@host/x), or a scheme that has no authority. Any @ in the text counts as user info, also one after a ? or #.
  if (t.includes("@")) return { text: null, userInfo: true, cut };
  return { text: t.replace(/[?#][\s\S]*$/, ""), userInfo: false, cut };
}

/**
 * The collector URLs for a base URL. The base is the address under which the collector answers
 * /v1/logs, /v1/calls, /v1/metrics and /v1/traces. A URL that already ends in /v1/logs or
 * /v1/calls is accepted and reduced to its base. Reading the base again gives the same base. A slash before that suffix is refused.
 */
export function endpoints(url) {
  const { raw, base } = parseCollector(url);
  // A slash left before the removed suffix names a path that setup would write in two spellings. Earlier versions did that, so it is refused here, and push still sends to it.
  if (raw !== base) throw new Error(SLASH_BEFORE_SUFFIX);
  // Setup saves the base, and reading the saved text again would trim white space that suffix removal left at the end. A send keeps the address as it was.
  if (base !== base.trimEnd()) throw new Error(NOT_URL);
  return { base, logs: `${base}/v1/logs`, calls: `${base}/v1/calls` };
}

/** The base and the calls URL that a send to `url` uses. A slash before the suffix stays, so an address that sends today sends to the same path. */
export function sendEndpoints(url) {
  const { raw } = parseCollector(url);
  return { base: raw, calls: `${raw}/v1/calls` };
}

/**
 * The collector address for `push` and the hook. The first source that has a value wins:
 * --endpoint, then EMISSIONS_TRACKER_ENDPOINT, then "collector": { "endpoint" } in the project
 * settings, then the endpoint that `setup` saved. An empty or blank environment, project or saved
 * value has no value, so the next source is used. A --endpoint that is bare or blank gives null:
 * the command line names the destination, so no other source replaces it.
 */
export function collectorAddress(opts, env, project, machine) {
  const blank = (v) => typeof v === "string" && v.trim() === "";
  if (opts.endpoint === true || blank(opts.endpoint)) return null;
  for (const value of [opts.endpoint, env.EMISSIONS_TRACKER_ENDPOINT, project.collector?.endpoint, machine.endpoint]) {
    if (value === undefined || value === null || blank(value)) continue;
    return value;
  }
  return null;
}

/**
 * True when two collector addresses name the same URL: the scheme and host case, a default port, a final slash and
 * surrounding white space do not matter. Path case, a query and a /v1/logs suffix do. A value that is not a string,
 * is missing, or does not parse as a URL is the same only as an identical text. It never throws.
 */
export function sameAddress(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a === b) return true;
  const href = (s) => {
    try {
      return new URL(trimSlashes(s.trim())).href;
    } catch {
      return null;
    }
  };
  const x = href(a);
  return x !== null && x === href(b);
}

/** The URL that a send requests, in the form `fetch` uses. The scheme and host case, a default port and a final slash do not change it. */
const target = (base) => new URL(`${base}/v1/calls`).href;

/** The message for a token in EMISSIONS_TRACKER_TOKEN that has a control character. It does not show the token. */
export const ENV_TOKEN_BAD = "EMISSIONS_TRACKER_TOKEN has a line break or another control character, so it was not sent. Set it to the token alone.";

/**
 * A collector token as push, the hook, setup and serve use it: the white space around it is removed.
 * `hasControl` is true when what is left has a control character (a line break, a tab, NUL, DEL and others).
 * `hasWide` is true when it has a character above U+00FF (for example a euro sign or an emoji). Node cannot send such a character in a header.
 * Node's fetch refuses such a header with a message that quotes the token, so the token is refused first.
 */
export function cleanToken(value) {
  const token = String(value).trim();
  return { token, hasControl: /\p{Cc}/u.test(token), hasWide: /[^\u0000-\u00FF]/u.test(token) };
}

/** The message for a token in EMISSIONS_TRACKER_TOKEN that has a character above U+00FF. It does not show the token. */
export const ENV_TOKEN_WIDE = "EMISSIONS_TRACKER_TOKEN has a character above U+00FF (for example € or an emoji), so it was not sent. A request header can hold only Latin-1 characters. Set it to the right token.";

/** Codes of failed requests that Node gives, which a message can show. Any other code is not shown, because a custom fetch could put any text there. */
const REQUEST_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_INVALID_ARG", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID"]);

/** The code of a failed request (such as ECONNREFUSED) when it is one of those above, or null. Node's message is never used: it can quote a header value. */
export function requestErrorCode(err) {
  const code = err?.cause?.code ?? err?.code;
  return REQUEST_CODES.has(code) ? code : null;
}

/**
 * The token to send to the collector at base URL `dest`, a base from `sendEndpoints()` (it is not reduced again here). EMISSIONS_TRACKER_TOKEN is the user's own
 * choice and goes to any destination. The token that `setup` saved goes only to the endpoint that
 * `setup` saved, compared by origin and path, so a project file that names another address cannot
 * make this machine send the token there. `withheld` is true when a saved token exists and the
 * destination differs; `saved` is the saved endpoint (null when there is none).
 * It throws when the token that would be sent has a control character or a character above U+00FF. The message does not show the token.
 */
export function tokenFor(dest, machine, env = process.env) {
  if (env.EMISSIONS_TRACKER_TOKEN) {
    const { token, hasControl, hasWide } = cleanToken(env.EMISSIONS_TRACKER_TOKEN);
    if (hasControl) throw new Error(ENV_TOKEN_BAD);
    if (hasWide) throw new Error(ENV_TOKEN_WIDE);
    return { token, withheld: false, saved: null };
  }
  if (!machine.token) return { token: null, withheld: false, saved: null };
  let saved = null;
  let same = false;
  try {
    saved = sendEndpoints(machine.endpoint).base;
    same = target(saved) === target(dest);
  } catch {
    // No usable saved endpoint, or a destination that is not an address: the token cannot be matched.
    // The notice names the saved text, without any user name, password, query or fragment.
    if (typeof machine.endpoint === "string" && machine.endpoint.trim()) saved = addressParts(machine.endpoint).text ?? "the saved address";
  }
  if (same) {
    // This check is outside the try block above, which would turn the error into "withheld".
    const { token, hasControl, hasWide } = cleanToken(machine.token);
    if (hasControl) throw new Error(`The token in ${machineConfigFile(env)} has a line break or another control character, so it was not sent. Run \`emissions-tracker setup\` again with the right token.`);
    if (hasWide) throw new Error(`The token in ${machineConfigFile(env)} has a character above U+00FF (for example € or an emoji), so it was not sent. A request header can hold only Latin-1 characters. Run \`emissions-tracker setup\` again with the right token.`);
    return { token, withheld: false, saved };
  }
  return { token: null, withheld: true, saved };
}

/** The sentences that say the saved token was kept back. */
export const withheldNotice = (dest, saved) => `The saved token was not sent. It is for ${saved ?? "an address that was not saved"}, and this command sends to ${dest}.`;

/**
 * The send target for `push` and the cloud hook, from a collector address that `collectorAddress` chose.
 * When the saved token is kept back (see tokenFor): with no `fallback`, it throws the error that `push`
 * prints; with a `fallback`, `notice` has the sentences to print and `fallback` is the token.
 * Without any token, `token` is `fallback` (null for `push`, so `pushCalls` gives its "No collector token" error).
 */
export function sendTarget(address, machine, env, { fallback = null } = {}) {
  const { base, calls: url } = sendEndpoints(address);
  const { token, withheld, saved } = tokenFor(base, machine, env);
  if (withheld && !fallback) throw new Error(`${withheldNotice(base, saved)} To send there, set EMISSIONS_TRACKER_TOKEN to the token of that collector, or run \`emissions-tracker setup --endpoint ${base}\`.`);
  return { url, token: token || fallback, stateFile: join(machineHome(env), "pushed.json"), notice: withheld ? withheldNotice(base, saved) : null };
}

/**
 * Project settings with defaults. `file` defaults to emissions-tracker.json in `cwd`; a missing
 * default file gives the defaults, a missing named file is an error. Source paths are resolved
 * against `baseDir`, the folder of the settings file.
 *
 *   { "name": "Example Lab", "match": "example-lab", "equivalents": true,
 *     "sources": [ { "module": "ai-use", "dir": "data/ai-use" }, ... ],
 *     "agents": [ "./agents/my-agent.mjs" ] }
 *
 * Without "sources", the defaults in src/sources/index.mjs apply (AI use, air travel, entries).
 */
export async function loadProjectConfig({ file = null, cwd = process.cwd() } = {}) {
  const path = resolve(cwd, file || "emissions-tracker.json");
  const found = await readJson(path, { missing: null });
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
