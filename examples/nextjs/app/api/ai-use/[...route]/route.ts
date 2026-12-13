// The collector inside a Next.js app (App Router). One catch-all route answers
// /api/ai-use/v1/logs, /v1/calls, /v1/metrics and /v1/traces, so the collector base URL is
// https://<your site>/api/ai-use.
//
// Server environment:
//   EMISSIONS_LEDGER_TOKEN    shared secret (openssl rand -hex 32)
//   EMISSIONS_LEDGER_STORE    a directory outside the deployed checkout, kept across deploys
//   EMISSIONS_LEDGER_PROJECT  the project tag to keep, e.g. my-project
// Without the token or store the routes answer 503.
//
// If a proxy sits in front of the app, let /api/ai-use/ accept request bodies of 4 MB.
import { createCollector, fileStore } from "emissions-ledger/collector";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const store = process.env.EMISSIONS_LEDGER_STORE ? fileStore(process.env.EMISSIONS_LEDGER_STORE) : null;
const collector = createCollector({
  token: process.env.EMISSIONS_LEDGER_TOKEN,
  store,
  project: (process.env.EMISSIONS_LEDGER_PROJECT ?? "").split(",").filter(Boolean),
});

export function POST(req: Request) {
  return collector.handle(req);
}
