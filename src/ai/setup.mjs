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
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { endpoints, machineConfigFile, machineHome } from "../config.mjs";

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
  const ours = env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT === wanted.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
  const conflicts = Object.keys(wanted).filter((k) => k in env && String(env[k]) !== wanted[k] && !(ours && k === HEADERS));
  return { settings: { ...settings, env: { ...env, ...wanted } }, conflicts };
}

/** Remove the values this package sets, but only where they still point at `logsUrl`. */
export function removeSettings(settings, logsUrl) {
  const env = { ...(settings.env ?? {}) };
  if (env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT !== logsUrl) return { settings, removed: [] };
  const removed = Object.keys(telemetryEnv(logsUrl, "")).filter((k) => k in env);
  for (const k of removed) delete env[k];
  const next = { ...settings, env };
  if (!Object.keys(env).length) delete next.env;
  return { settings: next, removed };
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
  const ours = t.otlpEndpoint === wanted.otlpEndpoint;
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
  if (!t || t.otlpEndpoint !== base) return { settings, removed: [] };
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

/** Add or replace the notify command. JSON string escapes are valid TOML basic strings. */
export function mergeCodexToml(text, command) {
  const lines = text.split("\n");
  const wanted = `notify = [${command.map((s) => JSON.stringify(s)).join(", ")}]`;
  const at = notifyLine(lines);
  if (at >= 0) {
    const line = lines[at];
    const single = /\]\s*(#.*)?$/.test(line);
    if (!line.includes(MARK) || !single) return { text, conflicts: ["notify"] };
    lines[at] = wanted;
    return { text: lines.join("\n"), conflicts: [] };
  }
  return { text: `${NOTE}\n${wanted}\n${text}`, conflicts: [] };
}

export function removeCodexToml(text) {
  const lines = text.split("\n");
  const at = notifyLine(lines);
  if (at < 0 || !lines[at].includes(MARK)) return { text, removed: [] };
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
export async function checkEndpoint(logsUrl, token, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(logsUrl, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: '{"resourceLogs":[]}',
    });
    return res.status;
  } catch (err) {
    return `no response (${err.cause?.code ?? err.message})`;
  }
}

export const EXPLAIN = {
  401: "The collector rejected the token.",
  403: "A firewall or CDN rule blocked the request before it reached the collector.",
  404: "No collector answers at this URL. Check the base URL and that the collector is deployed.",
  413: "The request was too large for a proxy in front of the collector. Allow bodies of 4 MB.",
  503: "The collector is running, but it has no token or no store. Set both in its settings (docs/collector.md).",
};

const exists = async (p) => {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
};

/** Settings files of each agent on this machine. Environment variables follow each agent's own. */
export function agentPaths(env = process.env) {
  const home = homedir();
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  const gemini = join(home, ".gemini");
  return {
    claude: join(claudeDir, "settings.json"),
    claudeDir,
    codex: join(codexHome, "config.toml"),
    codexHome,
    gemini: join(gemini, "settings.json"),
    geminiDir: gemini,
    antigravity: join(gemini, "antigravity-cli", "settings.json"),
    antigravityDir: join(gemini, "antigravity-cli"),
    config: machineConfigFile(env),
    home: machineHome(env),
  };
}

export async function readText(file) {
  try {
    return { text: await readFile(file, "utf8"), existed: true };
  } catch (err) {
    if (err.code === "ENOENT") return { text: "", existed: false };
    throw err;
  }
}

export async function readJsonFile(file) {
  const { text, existed } = await readText(file);
  try {
    const settings = text.trim() ? JSON.parse(text) : {};
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("not an object");
    return { settings, existed };
  } catch {
    throw new Error(`${file} is not plain JSON (it may contain comments), so setup did not change it. Make the change manually (docs/agents.md).`);
  }
}

/**
 * Copy `file` to a backup name before it changes. Each token in `secrets` is replaced with
 * <removed> in the copy, and the copy is readable by the owner only, so a backup never holds a token.
 */
async function backup(file, log, secrets) {
  const copy = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  let text = await readFile(file, "utf8");
  for (const s of secrets) {
    // A token can appear as written or as escaped inside a JSON string.
    for (const form of new Set([s, JSON.stringify(s).slice(1, -1)])) text = text.split(form).join("<removed>");
  }
  await writeFile(copy, text, { mode: 0o600 });
  await chmod(copy, 0o600).catch(() => {});
  log(`  backup: ${copy}`);
}

export async function writeText(file, text, { existed = false, secret = false, secrets = [], log = () => {} }) {
  await mkdir(dirname(file), { recursive: true });
  if (existed) await backup(file, log, secrets.filter(Boolean));
  await writeFile(file, text, secret ? { mode: 0o600 } : undefined);
  if (secret) await chmod(file, 0o600).catch(() => {}); // the file holds the token
}

const writeJson = (file, value, opts) => writeText(file, `${JSON.stringify(value, null, 2)}\n`, opts);

/* ---------- Setup and removal ---------- */

async function detect(p) {
  return {
    claude: await exists(p.claudeDir),
    codex: await exists(p.codexHome),
    gemini: (await exists(p.gemini)) || (await exists(join(p.geminiDir, "tmp"))),
    antigravity: await exists(p.antigravityDir),
  };
}

async function setUpTool(tool, p, urls, token, opts, config) {
  const io = { log: opts.log, secrets: opts.secrets };
  if (tool === "claude") {
    const { settings, existed } = await readJsonFile(p.claude);
    const { settings: next, conflicts } = mergeSettings(settings, telemetryEnv(urls.logs, token));
    if (conflicts.length && !opts.force) return `skipped: ${p.claude} already sets ${conflicts.join(", ")}`;
    await writeJson(p.claude, next, { ...io, existed, secret: true });
    return `telemetry set in ${p.claude}`;
  }
  if (tool === "gemini") {
    const { settings, existed } = await readJsonFile(p.gemini);
    const { settings: next, conflicts } = mergeGemini(settings, geminiTelemetry(urls.base, token));
    if (conflicts.length && !opts.force) return `skipped: ${p.gemini} already sets ${conflicts.join(", ")}`;
    await writeJson(p.gemini, next, { ...io, existed, secret: true });
    return `telemetry set in ${p.gemini}`;
  }
  if (tool === "codex") {
    const { text, existed } = await readText(p.codex);
    const { text: next, conflicts } = mergeCodexToml(text, codexNotify());
    if (conflicts.length) return `skipped: ${p.codex} already has a notify command; add \`${BIN} push --quiet --recent 48\` to it manually`;
    await writeText(p.codex, next, { ...io, existed });
    return `notify hook set in ${p.codex}`;
  }
  if (tool === "antigravity") {
    const { settings, existed } = await readJsonFile(p.antigravity);
    const { settings: next, previous } = mergeAntigravity(settings, antigravityCommand());
    if (previous) config.antigravity_previous_statusline = previous;
    await writeJson(p.antigravity, next, { ...io, existed });
    return `status line set in ${p.antigravity}${previous ? " (your previous status line still shows)" : ""}`;
  }
  return "unknown tool";
}

async function takeDownTool(tool, p, urls, opts, config) {
  const io = { log: opts.log, existed: true, secrets: opts.secrets };
  if (tool === "codex") {
    const { text, existed } = await readText(p.codex);
    const r = removeCodexToml(text);
    if (!existed || !r.removed.length) return "nothing to remove";
    await writeText(p.codex, r.text, io);
    return `removed notify from ${p.codex}`;
  }
  const file = p[tool];
  if (!file || !(await exists(file))) return "nothing to remove";
  const { settings } = await readJsonFile(file);
  const r =
    tool === "claude"
      ? removeSettings(settings, urls.logs)
      : tool === "gemini"
        ? removeGemini(settings, urls.base)
        : removeAntigravity(settings, config.antigravity_previous_statusline);
  if (!r.removed.length) return "nothing to remove";
  await writeJson(file, r.settings, { ...io, secret: tool !== "antigravity" });
  return `removed ${r.removed.join(", ")} from ${file}`;
}

/**
 * Set up (or with `remove`, take down) every agent found on this machine, or those in `tools`.
 * @param {{ endpoint?: string, token?: string, match?: string, project?: string, tools?: string[] | null,
 *   force?: boolean, check?: boolean, remove?: boolean, env?: NodeJS.ProcessEnv, log?: (s: string) => void,
 *   fetchImpl?: typeof fetch }} opts
 */
export async function setupMachine(opts) {
  const log = opts.log ?? console.log;
  const o = { force: false, check: true, remove: false, tools: null, ...opts, log };
  const p = agentPaths(o.env ?? process.env);
  const { settings: config, existed: configExisted } = await readJsonFile(p.config);
  const urls = endpoints(o.endpoint ?? config.endpoint);
  // Backups of agent settings files must not keep either token (the saved one or the new one).
  o.secrets = [config.token, o.token].filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim());
  const found = await detect(p);
  const tools = o.tools ?? Object.keys(found).filter((t) => found[t]);

  if (o.remove) {
    for (const t of tools) log(`${t}: ${await takeDownTool(t, p, urls, o, config)}`);
    if (configExisted) {
      delete config.token;
      delete config.endpoint;
      await writeJson(p.config, config, { secret: true, log });
      log(`token removed from ${p.config}`);
    }
    log("Backup copies that an earlier version made of agent settings files (names ending in .bak-<time>) can contain the token. Delete them when you no longer need them.");
    return { tools };
  }

  const token = String(o.token ?? "").trim();
  if (!token || /\s/.test(token)) throw new Error("Give a token that has no spaces (--token or EMISSIONS_TRACKER_TOKEN).");
  const match = o.match ?? config.match;
  if (!match) throw new Error("Give --match <pattern>: the text that identifies your project folders (for example the repository name).");
  try {
    new RegExp(match, "i");
  } catch {
    throw new Error(`--match is not a valid regular expression: ${match}`);
  }

  if (o.check) {
    const status = await checkEndpoint(urls.logs, token, o.fetchImpl);
    if (status !== 200) throw new Error(`${urls.logs} ${typeof status === "number" ? "answered" : "gave"} ${status}. ${EXPLAIN[status] ?? ""} Nothing was changed.`.replace(/\s+/g, " "));
    log("The collector accepted the token.");
  }

  if (!tools.length) log("No Claude Code, Codex, Gemini CLI or Antigravity settings folder found.");
  let skipped = false;
  for (const t of tools) {
    try {
      const result = await setUpTool(t, p, urls, token, o, config);
      if (result.startsWith("skipped")) skipped = true;
      log(`${t}: ${result}`);
    } catch (err) {
      skipped = true;
      log(`${t}: skipped: ${err.message}`);
    }
  }
  Object.assign(config, { endpoint: urls.base, token, match });
  if (o.project) config.project = o.project;
  // This package's own settings file is not backed up: a copy would keep an old token.
  await writeJson(p.config, config, { secret: true, log });
  log(`settings and token kept in ${p.config}`);
  if (skipped) log("Run again with --force to replace telemetry settings for another collector. --force does not change a Codex notify command.");
  log("Start new sessions for the settings to take effect.");
  log("The collector keeps Claude Code and Gemini CLI telemetry only from repositories that carry the project tag (`emissions-tracker tag`).");
  log(`Codex and Antigravity count projects whose path matches "${match}".`);
  return { tools, skipped };
}
