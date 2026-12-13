// Example custom agent: reads a JSONL usage log that some other AI tool writes, one line per
// model request:
//   {"time":"2026-04-01T10:00:00Z","model":"some-model","cwd":"/home/me/code/my-project",
//    "request_id":"r1","input_tokens":1200,"output_tokens":300,"cached_tokens":800}
//
// List it in emissions-tracker.json:  "agents": ["./agents/jsonl-agent.mjs"]
// Then `emissions-tracker collect` or `push` read it with the built-in agents. If you push to a
// collector, start the collector with `--tools my-tool` (or createCollector({ tools: ["my-tool"] }))
// so it accepts rows from this tool.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export default {
  id: "my-tool",
  tool: "my-tool",
  async collect({ match, since, env }) {
    const file = env.MY_TOOL_LOG || join(homedir(), ".my-tool", "usage.jsonl");
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch {
      return { calls: [], files: 0 };
    }
    const calls = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (!match.test(r.cwd ?? "") || Date.parse(r.time) < since) continue;
      // Token convention (src/ai/calls.mjs): input excludes cached tokens; cache_read holds them.
      const cached = r.cached_tokens ?? 0;
      calls.push({
        id: `my-tool:${r.request_id}`,
        request_id: r.request_id,
        ts: new Date(r.time).toISOString(),
        model: r.model,
        session: null,
        agent: null,
        input: Math.max(0, (r.input_tokens ?? 0) - cached),
        cache_write: 0,
        cache_write_1h: 0,
        cache_read: cached,
        output: r.output_tokens ?? 0,
        thinking: 0,
        web_search: 0,
        web_fetch: 0,
        geo: null,
      });
    }
    return { calls, files: 1 };
  },
};
