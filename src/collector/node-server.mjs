// A standalone collector on Node's own HTTP server, for teams without a web app to add it to.
//
//   EMISSIONS_TRACKER_TOKEN=... emissions-tracker serve --store /var/lib/emissions-tracker --project my-project
//
// With `report` set, it also answers GET .../report (HTML) and GET .../report.json with the
// public report built from the store and the project's data files.
import { createServer } from "node:http";
import { createCollector } from "./handler.mjs";
import { trimSlashes } from "../util/text.mjs";
import { fileStore } from "./store.mjs";
import { buildReport, publicReport } from "../report/build.mjs";
import { renderHtml } from "../report/html.mjs";

/** A Request from a Node request, with the body read up to `limit` bytes. */
async function toRequest(req, limit) {
  const url = `http://${req.headers.host ?? "localhost"}${req.url}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  if (req.method === "GET" || req.method === "HEAD") return new Request(url, { method: req.method, headers });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return new Request(url, { method: req.method, headers, body: Buffer.concat(chunks) });
}

async function send(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

/**
 * Start the server. Returns the http.Server.
 * @param {{ port?: number, host?: string, token: string, storeDir: string, project: string | string[], tools?: string[],
 *   report?: object | null, log?: (s: string) => void }} opts  `report` is project settings (loadProjectConfig);
 *   give its ai-use source `liveStore: storeDir` to include the store (withSourceOptions).
 */
export function startServer({ port = 4318, host = "127.0.0.1", token, storeDir, project, tools = [], report = null, log = console.log }) {
  const store = fileStore(storeDir);
  const collector = createCollector({ token, store, project, tools, log });
  let cached = null;
  const reportData = async () => {
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const value = publicReport(await buildReport(report));
    cached = { at: Date.now(), value };
    return value;
  };
  const server = createServer(async (req, res) => {
    try {
      const path = trimSlashes((req.url ?? "/").split("?")[0]);
      if (req.method === "GET" && path.endsWith("/healthz")) return send(res, new Response("ok\n"));
      if (req.method === "GET" && report && path.endsWith("/report.json")) {
        return send(res, new Response(JSON.stringify(await reportData()), { headers: { "content-type": "application/json" } }));
      }
      if (req.method === "GET" && report && path.endsWith("/report")) {
        return send(res, new Response(renderHtml(await reportData()), { headers: { "content-type": "text/html; charset=utf-8" } }));
      }
      const request = await toRequest(req, 4 * 1024 * 1024);
      if (!request) return send(res, new Response(null, { status: 413 }));
      return send(res, await collector.handle(request));
    } catch (err) {
      log(`[emissions-tracker] error: ${err.message}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(port, host, () => log(`[emissions-tracker] collector listening on http://${host}:${port}`));
  return server;
}
