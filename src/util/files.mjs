// Small file helpers shared by the readers and the command line.
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** Every file below `dir` whose name ends with one of `exts`; with `since` (ms), only files modified since then. */
export async function* walkFiles(dir, exts = [".jsonl"], since = 0) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walkFiles(p, exts, since);
    else if (e.isFile() && exts.some((x) => e.name.endsWith(x)) && (!since || (await stat(p)).mtimeMs >= since)) yield p;
  }
}

/** The text of a file, or null when it cannot be read. */
export async function readText(p) {
  try {
    return await readFile(p, "utf8");
  } catch {
    return null;
  }
}

/**
 * Parsed JSON, or `fallback` when the file is missing or cannot be read. With `strict`, a file
 * that exists and is not valid JSON is an error that names the file, so a typo in a settings or
 * data file stops the command and does not count as an empty file. The error has no text of the
 * file, because the parser's own message quotes part of it and the file can hold a token. It
 * gives the line and column when the parser names a position.
 */
export async function readJson(p, fallback, { strict = false } = {}) {
  const text = await readText(p);
  if (text === null) return fallback;
  try {
    return JSON.parse(text);
  } catch (err) {
    if (!strict) return fallback;
    const at = /at position (\d+)/.exec(err.message);
    let where = "";
    if (at) {
      const before = text.slice(0, Number(at[1])).split("\n");
      where = ` (line ${before.length}, column ${before[before.length - 1].length + 1})`;
    }
    throw new Error(`${p} is not valid JSON${where}`);
  }
}

/** One object per line of a JSONL file. Lines that do not parse (one still being written) are skipped. */
export async function readJsonl(p) {
  const text = await readText(p);
  const rows = [];
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // skipped
    }
  }
  return rows;
}

/** Every row of every .jsonl file in `dir` (not recursive). */
export async function readJsonlDir(dir) {
  let names = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  const rows = [];
  for (const n of names) rows.push(...(await readJsonl(join(dir, n))));
  return rows;
}
