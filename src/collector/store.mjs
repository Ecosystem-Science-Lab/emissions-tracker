// Storage for the collector. A store has two methods:
//   append(calls) -> Promise<number>   add calls, leaving out any already stored with the same content (collected_at is not compared)
//   read()        -> Promise<call[]>   every stored call
// fileStore keeps one JSONL file. To use a database or object storage, pass an object with the
// same two methods to createCollector.
import { appendFile, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { callKey } from "../ai/calls.mjs";
import { readJsonl } from "../util/files.mjs";

// A shortfall row gets a new collected_at on each run, so the comparison leaves that field out.
const sameAs = ({ collected_at, ...rest }) => JSON.stringify(rest);

/** A store in `<dir>/events.jsonl`. Keep `dir` outside any checkout a deploy replaces. */
export function fileStore(dir) {
  if (!dir) throw new Error("fileStore needs a directory");
  const file = join(dir, "events.jsonl");
  let known = null; // { stamp, seen: Map<key, sameAs(last row)> }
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
        const seen = new Map();
        for (const r of await readJsonl(file)) seen.set(String(callKey(r)), sameAs(r));
        known = { stamp, seen };
      }
      const fresh = [];
      for (const c of calls) {
        const same = sameAs(c);
        const k = String(callKey(c));
        if (known.seen.get(k) === same) continue;
        known.seen.set(k, same);
        fresh.push(JSON.stringify(c));
      }
      if (fresh.length) {
        try {
          await mkdir(dir, { recursive: true });
          await appendFile(file, fresh.join("\n") + "\n");
        } catch (err) {
          known = null; // the cache now holds rows that were not written, so rebuild it from the file
          throw err;
        }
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
        if (rows.has(k) && sameAs(rows.get(k)) === sameAs(c)) continue;
        rows.set(k, c);
        n++;
      }
      return n;
    },
  };
}
