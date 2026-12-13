// Storage for the collector. A store has two methods:
//   append(calls) -> Promise<number>   add calls, leaving out any already stored with the same content
//   read()        -> Promise<call[]>   every stored call
// fileStore keeps one JSONL file. To use a database or object storage, pass an object with the
// same two methods to createCollector.
import { appendFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { callKey } from "../ai/calls.mjs";
import { readJsonl } from "../util/files.mjs";

/** A store in `<dir>/events.jsonl`. Keep `dir` outside any checkout a deploy replaces. */
export function fileStore(dir) {
  if (!dir) throw new Error("fileStore needs a directory");
  const file = join(dir, "events.jsonl");
  let known = null; // { stamp, lines: Map<key, json> }
  const stampOf = async () => {
    try {
      const st = await stat(file);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return "";
    }
  };
  return {
    file,
    async read() {
      return readJsonl(file);
    },
    async append(calls) {
      if (!calls.length) return 0;
      const stamp = await stampOf();
      if (!known || known.stamp !== stamp) {
        const lines = new Map();
        for (const r of await readJsonl(file)) lines.set(String(callKey(r)), JSON.stringify(r));
        known = { stamp, lines };
      }
      const fresh = [];
      for (const c of calls) {
        const line = JSON.stringify(c);
        const k = String(callKey(c));
        if (known.lines.get(k) === line) continue;
        known.lines.set(k, line);
        fresh.push(line);
      }
      if (fresh.length) {
        await mkdir(dir, { recursive: true });
        await appendFile(file, fresh.join("\n") + "\n");
      }
      known.stamp = await stampOf();
      return fresh.length;
    },
  };
}

/** A store in memory, for tests and short-lived experiments. */
export function memoryStore() {
  const rows = new Map();
  return {
    async read() {
      return [...rows.values()];
    },
    async append(calls) {
      let n = 0;
      for (const c of calls) {
        const k = String(callKey(c));
        if (rows.has(k) && JSON.stringify(rows.get(k)) === JSON.stringify(c)) continue;
        rows.set(k, c);
        n++;
      }
      return n;
    },
  };
}
