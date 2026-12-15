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

/** True when `p` is a folder. False when it does not exist or a part of its path is a file. Other errors are thrown. */
export async function isFolder(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return false;
    throw err;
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

/** The text of a file, or null when the file does not exist. Other read errors are thrown. */
export async function readTextIfExists(p) {
  try {
    return await readFile(p, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

const WHITESPACE = " \t\n\r";
const DIGITS = "0123456789";
const HEX = "0123456789abcdefABCDEF";

/**
 * The index of the first character that cannot be part of valid JSON (RFC 8259), the length of
 * the text when it ends too soon, or null when the text is valid. It uses an explicit stack, so
 * deeply nested input cannot overflow the call stack.
 */
function jsonErrorAt(text) {
  const n = text.length;
  let i = 0;
  const skip = () => {
    while (i < n && WHITESPACE.includes(text[i])) i++;
  };
  const digits = () => {
    if (!DIGITS.includes(text[i] ?? "x")) throw i;
    while (i < n && DIGITS.includes(text[i])) i++;
  };
  const string = () => {
    i++;
    for (;;) {
      if (i >= n) throw i;
      const c = text[i];
      if (c === '"') return void i++;
      if (c < " ") throw i;
      if (c !== "\\") {
        i++;
        continue;
      }
      i++;
      const e = text[i];
      if (e === "u") {
        for (let k = 1; k <= 4; k++) if (!HEX.includes(text[i + k] ?? "x")) throw i + k;
        i += 5;
      } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i++;
      else throw i;
    }
  };
  const literal = (word) => {
    for (const ch of word) {
      if (text[i] !== ch) throw i;
      i++;
    }
  };
  const number = () => {
    if (text[i] === "-") i++;
    if (text[i] === "0") i++;
    else digits();
    if (text[i] === ".") {
      i++;
      digits();
    }
    if (text[i] === "e" || text[i] === "E") {
      i++;
      if (text[i] === "+" || text[i] === "-") i++;
      digits();
    }
  };
  const stack = [];
  let state = "value";
  try {
    for (;;) {
      skip();
      const c = text[i];
      if (state === "after") {
        if (stack.length === 0) return i === n ? null : i;
        const open = stack[stack.length - 1];
        if (c === ",") {
          i++;
          state = open === "{" ? "key" : "value";
        } else if (c === (open === "{" ? "}" : "]")) {
          i++;
          stack.pop();
        } else throw i;
      } else if (state === "key" || state === "keyOrEnd") {
        if (state === "keyOrEnd" && c === "}") {
          i++;
          stack.pop();
          state = "after";
          continue;
        }
        if (c !== '"') throw i;
        string();
        skip();
        if (text[i] !== ":") throw i;
        i++;
        state = "value";
      } else {
        if (state === "valueOrEnd" && c === "]") {
          i++;
          stack.pop();
          state = "after";
        } else if (c === "{" || c === "[") {
          i++;
          stack.push(c);
          state = c === "{" ? "keyOrEnd" : "valueOrEnd";
        } else {
          if (c === '"') string();
          else if (c === "t") literal("true");
          else if (c === "f") literal("false");
          else if (c === "n") literal("null");
          else if (c === "-" || DIGITS.includes(c ?? "x")) number();
          else throw i;
          state = "after";
        }
      }
    }
  } catch (at) {
    return typeof at === "number" ? at : null;
  }
}

/**
 * Parsed JSON from a file. Options:
 * - `missing`: the value to return when the file does not exist, or "error" to throw the system error.
 * - `invalid`: "error" throws for a file that is not valid JSON; "fallback" returns the `missing` value.
 * - `shape`: "object" makes a file of only whitespace give {} and a value that is not a plain object an error.
 * A file that exists and cannot be read (no permission, a folder) always throws the system error.
 * The errors that this function makes (code INVALID_JSON) have no text of the file, because the
 * parser's own message quotes part of it and the file can hold a token. The error for invalid
 * JSON gives the line and column of the first error.
 */
export async function readJson(p, { missing = "error", invalid = "error", shape = null } = {}) {
  let text;
  try {
    text = await readFile(p, "utf8");
  } catch (err) {
    if (err.code === "ENOENT" && missing !== "error") return missing;
    throw err;
  }
  if (shape === "object" && !text.trim()) return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    if (invalid === "fallback") return missing === "error" ? undefined : missing;
    const at = jsonErrorAt(text);
    let where = "";
    if (at !== null) {
      let line = 1;
      let start = 0;
      for (let j = 0; j < at; j++) {
        const c = text[j];
        // A line break is "\r\n", a lone "\r", or "\n".
        if (c === "\n" || (c === "\r" && text[j + 1] !== "\n")) {
          line++;
          start = j + 1;
        }
      }
      where = ` (line ${line}, column ${at - start + 1})`;
    }
    throw Object.assign(new Error(`${p} is not valid JSON${where}`), { code: "INVALID_JSON" });
  }
  if (shape === "object" && (!value || typeof value !== "object" || Array.isArray(value))) {
    throw Object.assign(new Error(`${p} does not hold a JSON object`), { code: "INVALID_JSON" });
  }
  return value;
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
