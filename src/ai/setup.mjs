// Machine setup: point each coding agent at a collector (docs/collector.md).
//
//   Claude Code (CLI and desktop app)  telemetry, in ~/.claude/settings.json "env"
//   Gemini CLI                         telemetry, in ~/.gemini/settings.json "telemetry"
//   Codex (CLI and IDE extension)      after each turn its notify hook runs
//                                      `emissions-tracker push`, set in ~/.codex/config.toml
//   Antigravity CLI                    its status line runs `emissions-tracker statusline`,
//                                      set in ~/.gemini/antigravity-cli/settings.json
//
// Every agent settings file is backed up before it is changed. Values that already point somewhere else are
// left alone unless `force` is set. The merge and remove functions are pure, for testing.
import { chmod, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addressParts, cleanToken, endpoints, homeDir, machineConfigFile, requestErrorCode, sameAddress } from "../config.mjs";
import { readJson, readTextIfExists } from "../util/files.mjs";
import { trimSlashes } from "../util/text.mjs";

const HEADERS = "OTEL_EXPORTER_OTLP_HEADERS";
/** Every command this package installs contains this text, so it can recognize its own. */
export const MARK = "emissions-tracker";
export const BIN = fileURLToPath(new URL("../../bin/emissions-tracker.mjs", import.meta.url));

/* ---------- Claude Code ---------- */

/** The Claude Code settings this package owns. `logsUrl` is the collector's /v1/logs URL. */
export const telemetryEnv = (logsUrl, token) => ({
  CLAUDE_CODE_ENABLE_TELEMETRY: "1",
  OTEL_LOGS_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: logsUrl,
  [HEADERS]: `Authorization=Bearer ${token}`,
});

/** The settings with the telemetry values added, and the names of existing values that differ. */
export function mergeSettings(settings, wanted) {
  const env = { ...(settings.env ?? {}) };
  // A different token for the same endpoint is a token change, not a clash with another service.
  const ours = sameAddress(env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, wanted.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT);
  // The same address in another spelling is replaced by the new spelling, so it is no clash either.
  const conflicts = Object.keys(wanted).filter((k) => k in env && String(env[k]) !== wanted[k] && !(ours && (k === HEADERS || k === "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT")));
  return { settings: { ...settings, env: { ...env, ...wanted } }, conflicts };
}

/** Remove the values this package sets, but only where they still point at `logsUrl`. */
export function removeSettings(settings, logsUrl) {
  const env = { ...(settings.env ?? {}) };
  if (!sameAddress(env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, logsUrl)) return { settings, removed: [] };
  const removed = Object.keys(telemetryEnv(logsUrl, "")).filter((k) => k in env);
  for (const k of removed) delete env[k];
  const next = { ...settings, env };
  if (!Object.keys(env).length) delete next.env;
  return { settings: next, removed };
}

/**
 * The base address that an earlier version of `endpoints()` made from `text`, or null when that version refused the text.
 * Earlier versions removed only the final slashes and one suffix, so a slash before the suffix stayed in the base.
 */
function earlierBase(text) {
  const t = String(text ?? "").trim();
  if (/[?#]/.test(t)) return null;
  const base = trimSlashes(t).replace(/\/v1\/(logs|calls)$/, "");
  return /^https?:\/\/[^/]+/i.test(base) ? base : null;
}

/** The base and Claude Code logs address that an earlier version wrote for `text`, or null. */
const earlierMatch = (text) => {
  const base = typeof text === "string" ? earlierBase(text) : null;
  return base === null ? null : { base, logs: `${base}/v1/logs` };
};

/** The base and Claude Code logs address that setup wrote for a saved address, read exactly as saved. Null for text that no setup wrote (a query, a fragment, no http or https host). The text is checked as saved: no suffix is removed first. */
const asSaved = (text) => {
  if (typeof text !== "string") return null;
  const t = trimSlashes(text.trim());
  return !/[?#]/.test(t) && /^https?:\/\/[^/]+/i.test(t) ? { base: text, logs: `${text}/v1/logs` } : null;
};

/** The form to compare with agent settings for a saved text: as saved, also for a text with a query or fragment that an earlier version accepted. `clean` is false when setup --remove cannot remove it. */
const compareForm = (text) => {
  const form = asSaved(text);
  return form ? { ...form, clean: true } : { base: text, logs: `${text}/v1/logs`, clean: false };
};

/** Each collector address in config.json: `endpoint`, then each `removed_endpoint` (one text, or a list of texts). A removed_endpoint beside an endpoint with a user name or password is not read: it is not an address that a removal kept. */
const savedAddresses = (config) => [config.endpoint, ...(addressParts(config.endpoint).userInfo ? [] : [].concat(config.removed_endpoint ?? []))].filter((v) => typeof v === "string" && v);

/** Every text in `endpoint` and `removed_endpoint`, also the ones that `savedAddresses` does not read. */
const allAddresses = (config) => [config.endpoint, ...[].concat(config.removed_endpoint ?? [])];

/** The agent settings files that setup recorded in config.json, for agents whose file sends to an address. */
const recordedFiles = (config) => (Array.isArray(config.agent_files) ? config.agent_files : []).filter((r) => r && typeof r.file === "string" && Object.hasOwn(AGENT_SETTINGS, r.tool) && AGENT_SETTINGS[r.tool].address);

/** The addresses that `setup --remove` matches, each { base, logs }. Throws when the given address, or with no --endpoint the saved endpoint, is not a collector address. */
function removalTargets(given, config) {
  const saved = savedAddresses(config);
  if (given != null) {
    // An --endpoint that names a saved address means that address as saved. Its /v1/logs is not stripped first, so the value of another service at the shorter path stays.
    const named = saved.find((s) => asSaved(s) && s.trim() === String(given).trim()) ?? saved.find((s) => asSaved(s) && sameAddress(s, given));
    if (named) return [asSaved(named)];
    const forms = [];
    let error = null;
    try {
      forms.push(endpoints(given));
    } catch (err) {
      error = err;
    }
    const earlier = earlierMatch(given);
    if (earlier) forms.push(earlier);
    if (!forms.length) throw error;
    return forms;
  }
  // A saved endpoint with a query or fragment is refused, as before. Removal does not remove settings at a removed_endpoint that no setup wrote (one with a query or fragment). filesInUse still compares it, so a full removal keeps it while a file sends to it.
  if (typeof config.endpoint === "string" && config.endpoint && !asSaved(config.endpoint)) endpoints(config.endpoint);
  return saved.map(asSaved).filter(Boolean);
}

/** `text` as one word for a POSIX shell: plain text stays as it is, and anything else goes in single quotes. */
const shellQuote = (text) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);

/** Apply `remove(settings, address)` for each address in turn. The first match removes the values, so the others find nothing. */
function removeAll(addresses, remove, settings) {
  let current = settings;
  const removed = [];
  for (const address of addresses) {
    if (typeof address !== "string") continue;
    const r = remove(current, address);
    current = r.settings;
    removed.push(...r.removed);
  }
  return { settings: current, removed };
}

/* ---------- Gemini CLI ---------- */

/** Gemini CLI appends /v1/logs to its endpoint itself, so it gets the base URL. Prompt logging is on by default in Gemini CLI; it is turned off. */
export const geminiTelemetry = (base, token) => ({
  enabled: true,
  target: "local",
  otlpEndpoint: base,
  otlpProtocol: "http",
  otlpHeaders: { Authorization: `Bearer ${token}` },
  logPrompts: false,
});

export function mergeGemini(settings, wanted) {
  const t = settings.telemetry && typeof settings.telemetry === "object" ? settings.telemetry : {};
  const ours = sameAddress(t.otlpEndpoint, wanted.otlpEndpoint);
  const conflicts = [];
  if (t.otlpEndpoint && !ours) conflicts.push("telemetry.otlpEndpoint");
  if (t.target === "gcp" && !ours) conflicts.push("telemetry.target");
  if (t.outfile) conflicts.push("telemetry.outfile (it turns OTLP export off)");
  const next = { ...t, ...wanted };
  delete next.outfile;
  return { settings: { ...settings, telemetry: next }, conflicts };
}

export function removeGemini(settings, base) {
  const t = settings.telemetry;
  if (!t || !sameAddress(t.otlpEndpoint, base)) return { settings, removed: [] };
  const rest = { ...t };
  const removed = Object.keys(geminiTelemetry(base, "")).filter((k) => k in rest);
  for (const k of removed) delete rest[k];
  const next = { ...settings, telemetry: rest };
  if (!Object.keys(rest).length) delete next.telemetry;
  return { settings: next, removed: removed.map((k) => `telemetry.${k}`) };
}

/* ---------- Codex ---------- */

/** The notify command: push this machine's recent records after each turn. */
export const codexNotify = (node = process.execPath, bin = BIN) => [node, bin, "push", "--quiet", "--recent", "48"];

const NOTE = "# emissions-tracker: send token use to the collector after each turn";

/** Top-level `notify` line in a config.toml, or -1. Keys after the first [table] are not top level. */
function notifyLine(lines) {
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) return -1;
    if (/^\s*notify\s*=/.test(lines[i])) return i;
  }
  return -1;
}

/**
 * True when a notify line runs this package's `push`: the command is `emissions-tracker` or a path that ends in
 * `emissions-tracker.mjs`, as the first element or the second (after `node`), and the next element is `push`. A comment after the array does not count.
 */
const ownNotify = (line) => {
  const array = line.match(/^\s*notify\s*=\s*\[(.*?)\]\s*(#.*)?$/)?.[1];
  if (array === undefined) return false;
  let list;
  try {
    list = JSON.parse(`[${array}]`);
  } catch {
    return false;
  }
  return list.some((item, k) => k <= 1 && list[k + 1] === "push" && typeof item === "string" && (item === MARK || /[/\\]emissions-tracker\.mjs$/.test(item)));
};

/** Add or replace the notify command. JSON string escapes are valid TOML basic strings. */
export function mergeCodexToml(text, command) {
  const lines = text.split("\n");
  const wanted = `notify = [${command.map((s) => JSON.stringify(s)).join(", ")}]`;
  const at = notifyLine(lines);
  if (at >= 0) {
    const line = lines[at];
    if (!ownNotify(line)) return { text, conflicts: ["notify"] };
    lines[at] = wanted;
    return { text: lines.join("\n"), conflicts: [] };
  }
  return { text: `${NOTE}\n${wanted}\n${text}`, conflicts: [] };
}

export function removeCodexToml(text) {
  const lines = text.split("\n");
  const at = notifyLine(lines);
  if (at < 0 || !ownNotify(lines[at])) return { text, removed: [] };
  const drop = new Set([at]);
  if (lines[at - 1] === NOTE) drop.add(at - 1);
  return { text: lines.filter((_, i) => !drop.has(i)).join("\n"), removed: ["notify"] };
}

/* ---------- Antigravity CLI ---------- */

/**
 * The status line command. A shell reads it, so on macOS and Linux each path is single-quoted
 * (a `$`, a backtick or a quote in a path then has no effect); Windows keeps double quotes.
 */
export const antigravityCommand = (node = process.execPath, bin = BIN, platform = process.platform) => {
  const quote = platform === "win32" ? (s) => `"${s}"` : (s) => `'${s.replace(/'/g, "'\\''")}'`;
  return `${quote(node)} ${quote(bin)} statusline`;
};

/** Point the status line at the recorder. An existing command is returned so it can keep running. */
export function mergeAntigravity(settings, command) {
  const sl = settings.statusLine && typeof settings.statusLine === "object" ? settings.statusLine : {};
  const previous = typeof sl.command === "string" && !sl.command.includes(MARK) ? sl.command : null;
  return { settings: { ...settings, statusLine: { ...sl, type: "command", command, enabled: true } }, previous };
}

export function removeAntigravity(settings, previous) {
  const sl = settings.statusLine;
  if (!sl || typeof sl.command !== "string" || !sl.command.includes(MARK)) return { settings, removed: [] };
  const next = { ...settings };
  if (previous) next.statusLine = { ...sl, command: previous };
  else delete next.statusLine;
  return { settings: next, removed: ["statusLine"] };
}

/* ---------- Repository tag ---------- */

/** OTEL_RESOURCE_ATTRIBUTES with project=<name> set, other attributes kept. */
export function withProjectAttribute(current, project) {
  const parts = String(current || "").split(",").map((s) => s.trim()).filter((s) => s && !/^project=/.test(s));
  return [`project=${project}`, ...parts].join(",");
}

/** .claude/settings.json of a repository, with the project tag in its env block. */
export function mergeRepoClaude(settings, project) {
  const env = { ...(settings.env ?? {}) };
  env.OTEL_RESOURCE_ATTRIBUTES = withProjectAttribute(env.OTEL_RESOURCE_ATTRIBUTES, project);
  return { ...settings, env };
}

/** .gemini/.env of a repository, with the project tag set. */
export function mergeRepoGeminiEnv(text, project) {
  const lines = text.split("\n").filter((l, i, a) => l || i < a.length - 1);
  const at = lines.findIndex((l) => /^\s*OTEL_RESOURCE_ATTRIBUTES\s*=/.test(l));
  const current = at >= 0 ? lines[at].replace(/^\s*OTEL_RESOURCE_ATTRIBUTES\s*=\s*/, "") : "";
  const line = `OTEL_RESOURCE_ATTRIBUTES=${withProjectAttribute(current, project)}`;
  if (at >= 0) lines[at] = line;
  else lines.push(line);
  return lines.join("\n") + "\n";
}

/* ---------- Files ---------- */

/** Send an empty batch to /v1/logs. 200 means the collector is set up and the token is right. */
export async function checkEndpoint(logsUrl, token, fetchImpl = globalThis.fetch, seconds = 15) {
  try {
    const res = await fetchImpl(logsUrl, {
      method: "POST",
      redirect: "manual", // a redirect would send the token again, to another path
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: '{"resourceLogs":[]}',
      signal: AbortSignal.timeout(Math.floor(seconds * 1000)),
    });
    return res.status;
  } catch (err) {
    // Node's message can quote a header value, and so the token.
    if (err?.name === "TimeoutError") return `no answer in ${seconds} s`;
    const code = requestErrorCode(err);
    return code ? `no response (${code})` : "no response";
  }
}

/** The reason that setup leaves the Codex hook out when /v1/calls gives no answer. */
const noCallsAnswer = (err, seconds) => err?.name === "TimeoutError"
  ? `No answer from /v1/calls in ${seconds} s. Run setup again when the collector is available.`
  : "No response from /v1/calls. Run setup again when the collector is available.";

/**
 * Send an empty batch to /v1/calls, which the Codex hook uses through `push`. Gives null when the collector
 * accepts it, and otherwise the reason that setup leaves the Codex hook out. `unusable` is true when the answer
 * shows that `push` cannot send to this address (404, 405, a redirect, or a 2xx reply that is not from a collector). The token and the reply are never shown.
 */
export async function checkCallsEndpoint(callsUrl, token, fetchImpl = globalThis.fetch, seconds = 15) {
  let res;
  try {
    res = await fetchImpl(callsUrl, {
      method: "POST",
      redirect: "manual", // a redirect would send the token again, to another path
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: '{"calls":[]}',
      signal: AbortSignal.timeout(Math.floor(seconds * 1000)),
    });
  } catch (err) {
    return { reason: noCallsAnswer(err, seconds) };
  }
  const status = res.status;
  if (status >= 200 && status < 300) {
    let text;
    try {
      text = await res.text();
    } catch (err) {
      return { reason: noCallsAnswer(err, seconds) };
    }
    let reply = null;
    try {
      reply = JSON.parse(text);
    } catch {
      // A reply that is not JSON does not confirm anything.
    }
    if (reply?.accepted === 0) return null;
    return { reason: "The reply from /v1/calls does not show that the collector takes records. Check the collector address and run setup again.", unusable: true };
  }
  const head = `POST /v1/calls returned ${status}.`;
  if (status === 404 || status === 405) return { reason: `${head} Run \`emissions-tracker collect --tools codex\` in the repository and commit the AI use file.`, unusable: true };
  if (status === 401 || status === 403) return { reason: `${head} Check access to this route and run setup again.` };
  if (status >= 300 && status < 400) return { reason: `${head} Give the final address of the collector and run setup again.`, unusable: true };
  return { reason: `${head} Run setup again later.` };
}

export const EXPLAIN = {
  301: "This URL redirects. Give the final address of the collector.",
  302: "This URL redirects. Give the final address of the collector.",
  307: "This URL redirects. Give the final address of the collector.",
  308: "This URL redirects. Give the final address of the collector.",
  401: "The collector rejected the token.",
  403: "A firewall or CDN rule blocked the request before it reached the collector.",
  404: "No collector answers at this URL. Check the base URL and that the collector is deployed.",
  413: "The request was too large for a proxy in front of the collector. Allow bodies of 4 MB.",
  503: "The collector is running, but it has no token or no store. Set both in its settings (docs/collector.md).",
};

/** True when `p` is there, false when it is not (ENOENT, ENOTDIR). Other errors, such as EACCES, are thrown. */
const exists = async (p) => {
  try {
    await stat(p);
    return true;
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return false;
    throw err;
  }
};

/** Text after the reader's own message when a JSON file cannot be read. */
const AGENT_ADVICE = ", so setup did not change it. Make the change manually (docs/agents.md).";
const FILE_ADVICE = ". Correct the file, then run the command again.";
const REMOVE_ADVICE = ". Correct the file, then run the same command again.";

/** `advice` is the text that follows the reader's message when the file is not valid JSON. */
export async function readJsonFile(file, advice = FILE_ADVICE) {
  let settings;
  try {
    settings = await readJson(file, { missing: null, shape: "object" });
  } catch (err) {
    if (err.code === "INVALID_JSON") throw new Error(`${err.message}${advice}`);
    throw err;
  }
  return { settings: settings ?? {}, existed: settings !== null };
}

/**
 * Copy `file` to a backup name before it changes, readable by the owner only. `text` is what to
 * write in the copy; without it the copy has the bytes of the file (for files that contain no token).
 */
async function backup(file, log, text) {
  const copy = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  await writeFile(copy, text ?? (await readFile(file)), { mode: 0o600 });
  await chmod(copy, 0o600).catch(() => {});
  log(`  backup: ${copy}`);
}

export async function writeText(file, text, { existed = false, secret = false, backupText: copyText, log = () => {} }) {
  await mkdir(dirname(file), { recursive: true });
  if (existed) await backup(file, log, copyText);
  await writeFile(file, text, secret ? { mode: 0o600 } : undefined);
  if (secret) await chmod(file, 0o600).catch(() => {}); // the file holds the token
}

/* ---------- Agent settings table ---------- */

/** Agent settings in JSON. A file that is not a JSON object stops the change to that file. */
const JSON_FILE = {
  read: (file, advice = AGENT_ADVICE) => readJsonFile(file, advice),
  text: (value) => `${JSON.stringify(value, null, 2)}\n`,
  present: exists, // removal checks this first
};
/** Agent settings as text (Codex config.toml). A missing file reads as "". */
const TEXT_FILE = {
  read: async (file) => {
    const text = await readTextIfExists(file);
    return { settings: text ?? "", existed: text !== null };
  },
  text: (value) => value,
  present: async () => true,
};

const skipConflict = (file, conflicts) => ({ skip: `${file} already sets ${conflicts.join(", ")}`, conflict: true });

/**
 * Each agent's settings file and the change that setup makes to it. A new agent is one more entry. The key
 * order is the order of the work and of the log lines.
 * - dir(env): the agent's settings folder. file(dir): its settings file. found(dir, file): true when the agent is on this machine.
 * - format: JSON_FILE or TEXT_FILE.
 * - hideToken(copy): replaces the token in a copy of the settings, for the backup. Only agents whose
 *   file holds the token have it; their file is also written readable by the owner only.
 * - address(settings): the collector address the file sends to. Only agents that send to an address have it.
 * - setUp(settings, file, ctx): { skip, conflict } or { next, note, done }.
 * - remove(settings, ctx): { next, removed }. removedText(file, removed): the log text.
 * `ctx` is { urls, targets, token, force, config, checkErrors }, where `config` is the machine settings object.
 * `urls` is the address for setup. `targets` is the list of { base, logs } that removal matches.
 * - folderAdvice(file): the setting that makes a run read `file` (only agents whose file sends to an address).
 */
const AGENT_SETTINGS = {
  claude: {
    dir: (env) => env.CLAUDE_CONFIG_DIR || join(homeDir(env), ".claude"),
    file: (dir) => join(dir, "settings.json"),
    found: (dir) => exists(dir),
    format: JSON_FILE,
    hideToken(copy) {
      if (copy.env && typeof copy.env === "object" && HEADERS in copy.env) copy.env[HEADERS] = "<removed>";
      hideAddress(copy.env, "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT");
    },
    address: (s) => s.env?.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT,
    setUp(settings, file, { urls, token, force }) {
      const { settings: next, conflicts } = mergeSettings(settings, telemetryEnv(urls.logs, token));
      if (conflicts.length && !force) return skipConflict(file, conflicts);
      const note = [conflicts.includes(HEADERS) ? `the earlier value of ${HEADERS} is not in the backup copy` : "", hiddenNote(settings.env?.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT, "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT")].filter(Boolean).join("; ") || undefined;
      return { next, note, done: `telemetry set in ${file}` };
    },
    folderAdvice: (file) => `CLAUDE_CONFIG_DIR set to ${dirname(file)}`,
    remove(settings, { targets }) {
      const r = removeAll(targets.map((t) => t.logs), removeSettings, settings);
      return { next: r.settings, removed: r.removed };
    },
    removedText: (file, removed) => `removed ${removed.join(", ")} from ${file}`,
  },
  codex: {
    dir: (env) => env.CODEX_HOME || join(homeDir(env), ".codex"),
    file: (dir) => join(dir, "config.toml"),
    found: (dir) => exists(dir),
    format: TEXT_FILE,
    setUp(settings, file, { codexSkip }) {
      if (codexSkip) {
        // The file stays as it is. Only when push cannot send to this address, say how to remove an earlier hook.
        const lines = settings.split("\n");
        const at = notifyLine(lines);
        const earlier = at >= 0 && ownNotify(lines[at]);
        const remove = codexSkip.unusable ? " To remove it, run `emissions-tracker setup --remove --tools codex`." : "";
        const advice = earlier ? ` The existing emissions-tracker hook was left unchanged.${remove}` : "";
        return { skip: `${codexSkip.reason}${advice}` };
      }
      const { text: next, conflicts } = mergeCodexToml(settings, codexNotify());
      if (conflicts.length) return { skip: `${file} already has a notify command; add \`${BIN} push --quiet --recent 48\` to it manually` };
      return { next, done: `notify hook set in ${file}` };
    },
    remove(settings) {
      const r = removeCodexToml(settings);
      return { next: r.text, removed: r.removed };
    },
    removedText: (file) => `removed notify from ${file}`,
  },
  gemini: {
    dir: (env) => join(homeDir(env), ".gemini"),
    file: (dir) => join(dir, "settings.json"),
    found: async (dir, file) => (await exists(file)) || (await exists(join(dir, "tmp"))),
    format: JSON_FILE,
    hideToken(copy) {
      if (copy.telemetry && typeof copy.telemetry === "object" && "otlpHeaders" in copy.telemetry) copy.telemetry.otlpHeaders = "<removed>";
      hideAddress(copy.telemetry, "otlpEndpoint");
    },
    address: (s) => s.telemetry?.otlpEndpoint,
    // Gemini CLI saves the base. The command gives that base back when it is read as an address of an earlier version.
    endpointFor: (found) => `${found}/v1/logs`,
    setUp(settings, file, { urls, token, force }) {
      const { settings: next, conflicts } = mergeGemini(settings, geminiTelemetry(urls.base, token));
      if (conflicts.length && !force) return skipConflict(file, conflicts);
      const headerNote = settings.telemetry?.otlpHeaders && !sameAddress(settings.telemetry.otlpEndpoint, urls.base) ? "the earlier value of telemetry.otlpHeaders is not in the backup copy" : "";
      const note = [headerNote, hiddenNote(settings.telemetry?.otlpEndpoint, "telemetry.otlpEndpoint")].filter(Boolean).join("; ") || undefined;
      return { next, note, done: `telemetry set in ${file}` };
    },
    folderAdvice: (file) => `${process.platform === "win32" ? "USERPROFILE" : "HOME"} set to ${dirname(dirname(file))}`,
    remove(settings, { targets }) {
      const r = removeAll(targets.map((t) => t.base), removeGemini, settings);
      return { next: r.settings, removed: r.removed };
    },
    removedText: (file, removed) => `removed ${removed.join(", ")} from ${file}`,
  },
  antigravity: {
    dir: (env) => join(homeDir(env), ".gemini", "antigravity-cli"),
    file: (dir) => join(dir, "settings.json"),
    found: (dir) => exists(dir),
    format: JSON_FILE,
    setUp(settings, file, { config }) {
      const { settings: next, previous } = mergeAntigravity(settings, antigravityCommand());
      if (previous) config.antigravity_previous_statusline = previous;
      return { next, done: `status line set in ${file}${previous ? " (your previous status line still shows)" : ""}` };
    },
    remove(settings, { config }) {
      const r = removeAntigravity(settings, config.antigravity_previous_statusline);
      return { next: r.settings, removed: r.removed };
    },
    removedText: (file, removed) => `removed ${removed.join(", ")} from ${file}`,
  },
};

/** In a copy of settings, replaces the address `holder[key]` (a key that this package writes) by its scheme, host, port and path when it has a user name, password, query or fragment. */
function hideAddress(holder, key) {
  if (!holder || typeof holder !== "object" || !(key in holder)) return;
  // A value that is not text (an array, an object) can hold an address with credentials, so it is not copied.
  if (typeof holder[key] !== "string") {
    holder[key] = "<removed>";
    return;
  }
  const parts = addressParts(holder[key]);
  if (parts.userInfo || parts.cut) holder[key] = parts.text ?? "<removed>";
}

/** The note for the log when setup replaces an address that the backup copy does not show in full, or "". `name` is the setting. */
const hiddenNote = (value, name) => {
  if (value === undefined) return "";
  const whole = `the earlier value of ${name} is not in the backup copy`;
  if (typeof value !== "string") return whole;
  const parts = addressParts(value);
  if (!parts.userInfo && !parts.cut) return "";
  return parts.text === null ? whole : "the user name, password, query and fragment of the earlier address are not in the backup copy";
};

/** The settings of an agent as a backup writes them. Two agents can share one JSON file, so every agent's token is replaced, whatever address the file names. */
function backupText(entry, settings) {
  if (entry.format !== JSON_FILE) return undefined;
  const copy = structuredClone(settings);
  for (const e of Object.values(AGENT_SETTINGS)) e.hideToken?.(copy);
  return entry.format.text(copy);
}

/** The agent names whose settings folder is on this machine, in table order. A check that fails is saved in `errors`. */
async function detect(env, errors) {
  const names = [];
  for (const [name, entry] of Object.entries(AGENT_SETTINGS)) {
    const dir = entry.dir(env);
    // A folder that cannot be checked counts as found. The step for that agent throws the saved error, so nothing is written and the other agents continue.
    const found = await entry.found(dir, entry.file(dir)).catch((err) => {
      errors.set(name, err);
      return true;
    });
    if (found) names.push(name);
  }
  return names;
}

/** Change one agent's settings file. Returns the log text and whether the agent was skipped. */
async function setUp(entry, file, ctx, log) {
  if (!entry) return { message: "unknown tool" };
  const { settings, existed } = await entry.format.read(file);
  const r = entry.setUp(settings, file, ctx);
  if (r.skip) return { message: `skipped: ${r.skip}`, skipped: true, conflict: r.conflict };
  await writeText(file, entry.format.text(r.next), { log, existed, secret: Boolean(entry.hideToken), backupText: backupText(entry, settings) });
  if (r.note) log(`  ${r.note}`);
  return { message: r.done };
}

/** Undo one agent's settings change. */
async function takeDown(entry, file, ctx, log, tool) {
  const nothing = { message: "nothing to remove" };
  if (!entry || !(await entry.format.present(file))) return nothing;
  const { settings, existed } = await entry.format.read(file, REMOVE_ADVICE);
  if (!existed) return nothing;
  if (!ctx.targets.length && !savedAddresses(ctx.config).length && entry.address) {
    // No collector address is saved, so the values cannot be matched to this package. Name the address that the file contains.
    const found = entry.address(settings);
    if (!found || (typeof found === "string" && !found.trim())) return nothing;
    // The value can be of any JSON type. It is shown without user info, query and fragment, which can be credentials of another service.
    if (typeof found !== "string") return { message: `left alone: ${file} has a telemetry address that is not text, and no collector address is saved. To remove it, edit the telemetry settings in that file (docs/agents.md).` };
    const shown = addressParts(found);
    const head = `left alone: ${file} names the telemetry address ${shown.text ?? "that this message does not show"}, and no collector address is saved.`;
    if (shown.cut) return { message: `${head} This message does not show the user name, password, query or fragment of that address. emissions-tracker never writes an address with a query or fragment.` };
    // A command would put the password in the shell history, so no command is given.
    if (shown.userInfo) return { message: `${head} This message does not show the user name or password of that address. To remove it, edit the telemetry settings in that file (docs/agents.md).` };
    if (shown.text === null) return { message: `${head} To remove it, edit the telemetry settings in that file (docs/agents.md).` };
    const command = entry.endpointFor?.(shown.text) ?? shown.text;
    let works = false;
    try {
      works = entry.remove(settings, { targets: removalTargets(command, ctx.config), config: ctx.config }).removed.length > 0;
    } catch {}
    if (!works) return { message: `${head} To remove it, edit the telemetry settings in that file (docs/agents.md).` };
    return { message: `${head} Run setup --remove --endpoint ${shellQuote(command)} --tools ${tool} to remove it` };
  }
  const r = entry.remove(settings, ctx);
  if (!r.removed.length) return nothing;
  await writeText(file, entry.format.text(r.next), { log, existed: true, secret: Boolean(entry.hideToken), backupText: backupText(entry, settings) });
  return { message: entry.removedText(file, r.removed) };
}

/**
 * Run `step` for each agent in `tools`. A failed step skips that agent, and the loop continues with the next agent.
 * A skipped result names the file that failed (or the agent, when it has no file).
 */
async function forEachAgent(tools, env, step, ctx, log) {
  const results = [];
  for (const t of tools) {
    const entry = Object.hasOwn(AGENT_SETTINGS, t) ? AGENT_SETTINGS[t] : null;
    const file = entry && entry.file(entry.dir(env));
    let r;
    try {
      if (ctx.checkErrors?.has(t)) throw ctx.checkErrors.get(t);
      r = await step(entry, file, ctx, log, t);
    } catch (err) {
      r = { message: `skipped: ${err.message}`, skipped: true, failed: file ?? t };
    }
    log(`${t}: ${r.message}`);
    results.push(r);
  }
  return results;
}

/**
 * The Claude Code and Gemini CLI settings files that still send to one of `targets`, each { file, tool, here, unreadable, byHand }:
 * the files in this run's folders (here: true) and the files in config.agent_files. `byHand` is true when a file matched only targets with `clean: false`.
 * A file that cannot be read counts, because it can still send. Two agents can share one path, so each file is keyed by agent and path.
 */
async function filesInUse(env, config, targets) {
  if (!targets.length) return [];
  const files = new Map();
  const add = (tool, file, here) => {
    const key = `${tool}\n${resolve(file)}`;
    if (!files.has(key)) files.set(key, { tool, file: resolve(file), here });
  };
  for (const [tool, entry] of Object.entries(AGENT_SETTINGS)) if (entry.address) add(tool, entry.file(entry.dir(env)), true);
  for (const r of recordedFiles(config)) add(r.tool, r.file, false);
  const found = [];
  for (const f of files.values()) {
    const entry = AGENT_SETTINGS[f.tool];
    try {
      if (!(await entry.format.present(f.file))) continue;
      const { settings, existed } = await entry.format.read(f.file);
      if (!existed) continue;
      const clean = entry.remove(settings, { targets: targets.filter((t) => t.clean), config }).removed.length > 0;
      const other = !clean && entry.remove(settings, { targets: targets.filter((t) => !t.clean), config }).removed.length > 0;
      if (clean || other) found.push({ ...f, byHand: other });
    } catch {
      found.push({ ...f, unreadable: true });
    }
  }
  return found;
}

/**
 * Set up (or with `remove`, take down) every agent found on this machine, or those in `tools`.
 * @param {{ endpoint?: string, token?: string, match?: string, project?: string, tools?: string[] | null,
 *   force?: boolean, check?: boolean, remove?: boolean, env?: NodeJS.ProcessEnv, log?: (s: string) => void,
 *   fetchImpl?: typeof fetch, checkSeconds?: number }} opts
 *   `checkSeconds` is how long each collector check waits for an answer (default 15).
 */
export async function setupMachine(opts) {
  const log = opts.log ?? console.log;
  const o = { force: false, check: true, remove: false, tools: null, ...opts, log };
  const env = o.env ?? process.env;
  const configFile = machineConfigFile(env);
  const { settings: config, existed: configExisted } = await readJsonFile(configFile);
  const address = o.endpoint ?? config.endpoint;
  if (!o.remove && typeof config.endpoint === "string" && config.endpoint && earlierBase(config.endpoint) !== null) {
    let current = null;
    try {
      current = endpoints(config.endpoint).base;
    } catch {
      // The saved text is not an address that setup writes now.
    }
    if (current !== config.endpoint) throw new Error("An earlier version saved the collector address in a form that setup no longer writes. Run `emissions-tracker setup --remove` first, then run setup again. Nothing was changed.");
  }
  const targets = o.remove ? removalTargets(o.endpoint, config) : [];
  const urls = o.remove ? null : endpoints(address);
  const checkErrors = new Map();
  const tools = o.tools ?? (await detect(env, checkErrors));
  const ctx = { checkErrors, urls, targets, token: String(o.token ?? "").trim(), force: o.force, config };

  if (o.remove) {
    const results = await forEachAgent(tools, env, takeDown, ctx, log);
    const failedResults = results.filter((r) => r.skipped);
    const failed = failedResults.map((r) => r.failed);
    if (failed.length && configExisted) {
      // A file that was not changed can still send telemetry and hold the token, and a Codex hook can still need the token for push.
      log(`${configFile} was not changed, because removal failed for ${failed.join(", ")}.`);
    } else if (configExisted && o.tools) {
      log(`token kept in ${configFile}, because the other agents use it. Run setup --remove with no --tools to delete it.`);
    } else if (configExisted && o.endpoint != null && allAddresses(config).some((v) => addressParts(v).userInfo)) {
      // A removal with --endpoint can miss the agents of the saved address, and the saved address is the only record of them. Only a removal with no --endpoint reads it as saved.
      log(`${configFile} was not changed, because the saved address has a user name or password and --endpoint was given. Run setup --remove with no --endpoint to remove the settings for the saved address.`);
    } else if (configExisted) {
      const inUse = await filesInUse(env, config, savedAddresses(config).map(compareForm));
      if (inUse.length) {
        // A file that still sends needs the saved address and token, so config.json stays as it is.
        log(`${configFile} was not changed, because a Claude Code or Gemini CLI settings file can still send telemetry to a collector address saved there.`);
        for (const f of inUse.filter((x, i) => inUse.findIndex((y) => y.file === x.file) === i)) {
          if (f.unreadable) log(`  ${f.file} could not be read, so it can still send telemetry. Correct the file, then run setup --remove again.`);
          else if (f.byHand) log(`  ${f.file} still names a saved collector address that has a query or fragment, and setup --remove does not remove it. Remove the telemetry settings from that file by hand (docs/agents.md), then run setup --remove again.`);
          else if (f.here) log(`  ${f.file} still names a saved collector address. Run setup --remove with no --endpoint to remove those settings.`);
          else log(`  ${f.file} still names a saved collector address. It is outside the settings folders of this run. Run setup --remove with ${AGENT_SETTINGS[f.tool].folderAdvice(f.file)} to remove those settings.`);
        }
      } else {
        // The addresses are kept as removed_endpoint, which only `setup --remove` reads, so a second removal can still find the settings.
        // An address with a user name or password is never kept, and one that an earlier version kept is deleted.
        const hasUserInfo = (v) => addressParts(v).userInfo;
        const hadToken = "token" in config;
        const before = JSON.stringify(config);
        const kept = [...new Set(savedAddresses(config).filter((a) => asSaved(a) && !hasUserInfo(a)))];
        delete config.removed_endpoint;
        if (kept.length) config.removed_endpoint = kept.length === 1 ? kept[0] : kept;
        delete config.token;
        delete config.endpoint;
        delete config.agent_files;
        if (JSON.stringify(config) !== before) await writeText(configFile, JSON_FILE.text(config), { secret: true, log });
        if (hadToken) log(`token removed from ${configFile}`);
      }
    }
    log("Backup copies that an earlier version made of agent settings files (names ending in .bak-<time>) can contain the token or a password in the collector address. Delete them when you no longer need them.");
    if (failed.length) throw new Error(`setup --remove could not change ${failed.join(", ")}. Correct each file, then run the same command again.`);
    return { tools };
  }

  const token = ctx.token;
  if (!token || /[\s\p{Cc}]/u.test(token)) throw new Error("Give a token that has no spaces, line breaks or other control characters (--token, EMISSIONS_TRACKER_TOKEN or the prompt).");
  if (cleanToken(token).hasWide) throw new Error("Give a token that has no character above U+00FF, such as € or an emoji (--token, EMISSIONS_TRACKER_TOKEN or the prompt). A request header can hold only Latin-1 characters.");
  const match = o.match ?? config.match;
  if (!match) throw new Error("Give --match <pattern>: the text that identifies your project folders (for example the repository name).");
  try {
    new RegExp(match, "i");
  } catch {
    throw new Error(`--match is not a valid regular expression: ${match}`);
  }

  if (o.check) {
    const status = await checkEndpoint(urls.logs, token, o.fetchImpl, o.checkSeconds);
    if (status !== 200) throw new Error(`${urls.logs} ${typeof status === "number" ? "answered" : "gave"} ${status}. ${EXPLAIN[status] ?? ""} Nothing was changed.`.replace(/\s+/g, " "));
    log("The collector accepted the token.");
    if (tools.includes("codex")) ctx.codexSkip = await checkCallsEndpoint(urls.calls, token, o.fetchImpl, o.checkSeconds);
  }

  if (!tools.length) log("No Claude Code, Codex, Gemini CLI or Antigravity settings folder found.");
  const results = await forEachAgent(tools, env, setUp, ctx, log);
  const skipped = results.some((r) => r.skipped);
  // An earlier address stays in removed_endpoint while a file can still send to it: a file in this run's folders or a recorded file that
  // sends to it, or one that cannot be read. One address cannot tell two senders apart, so a file of another program at that address counts too.
  // An address with a user name or password is never kept (issue 90). Each file in this run's folders or in agent_files that sends to a saved
  // address or to the new one, or that cannot be read, is recorded. A removal from other folders then still checks it.
  const kept = [];
  const users = [];
  for (const saved of savedAddresses(config)) {
    const t = compareForm(saved);
    if (addressParts(saved).userInfo || (t.clean && sameAddress(t.base, urls.base) && sameAddress(t.logs, urls.logs)) || kept.includes(saved)) continue;
    const files = await filesInUse(env, config, [t]);
    if (files.length) {
      kept.push(saved);
      users.push(...files);
    }
  }
  const atNew = (await filesInUse(env, config, [{ base: urls.base, logs: urls.logs, clean: true }]));
  // Record each Claude Code and Gemini CLI file that this run wrote, so a removal run with other folders still checks it.
  const written = tools.filter((t, i) => !results[i].skipped && AGENT_SETTINGS[t]?.address).map((t) => ({ tool: t, file: resolve(AGENT_SETTINGS[t].file(AGENT_SETTINGS[t].dir(env))) }));
  const records = [...recordedFiles(config), ...users, ...atNew, ...written].map((r) => ({ tool: r.tool, file: r.file })).filter((r, i, all) => all.findIndex((x) => x.tool === r.tool && resolve(x.file) === resolve(r.file)) === i);
  delete config.removed_endpoint;
  delete config.agent_files;
  if (kept.length) config.removed_endpoint = kept.length === 1 ? kept[0] : kept;
  if (records.length) config.agent_files = records;
  Object.assign(config, { endpoint: urls.base, token, match });
  if (o.project) config.project = o.project;
  // This package's own settings file is not backed up: a copy would keep an old token.
  await writeText(configFile, JSON_FILE.text(config), { secret: true, log });
  log(`settings and token kept in ${configFile}`);
  if (kept.length) {
    const many = kept.length > 1;
    const userFiles = [...new Set(users.map((f) => f.file))];
    log(`${configFile} keeps the earlier collector ${many ? "addresses" : "address"} as removed_endpoint, because ${userFiles.join(", ")} can still send telemetry to ${many ? "them" : "it"}. setup --remove removes those settings.`);
  }
  if (results.some((r) => r.conflict)) log("Run again with --force to replace telemetry settings for another collector. --force does not change a Codex notify command.");
  log("Start new sessions for the settings to take effect.");
  log("The collector keeps Claude Code and Gemini CLI telemetry only from repositories that carry the project tag (`emissions-tracker tag`).");
  log(`Codex and Antigravity count projects whose path matches "${match}".`);
  return { tools, skipped };
}
