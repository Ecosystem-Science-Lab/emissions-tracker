**Collector and report page in a Next.js app**

1. Add the package: `npm install github:Ecosystem-Science-Lab/emissions-tracker`.
2. Copy `app/api/ai-use/[...route]/route.ts` and, if you want a page, `app/emissions/page.tsx`.
3. Set `EMISSIONS_TRACKER_TOKEN`, `EMISSIONS_TRACKER_STORE` and `EMISSIONS_TRACKER_PROJECT` on the server. Keep the store directory outside the deployed checkout so a deploy does not remove it, and back it up.
4. If nginx or another proxy is in front of the app, allow 4 MB request bodies on `/api/ai-use/` (see `../deploy/nginx.conf`).
5. Check it: `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' --data '{"resourceLogs":[]}' https://<your site>/api/ai-use/v1/logs` prints 200.

The collector base URL for `emissions-tracker setup` is then `https://<your site>/api/ai-use`.

Next.js bundles server code, and the report reads factor files from the package at run time. If your bundler moves the package, add it to `serverExternalPackages` in `next.config`:

```ts
const nextConfig = { serverExternalPackages: ["emissions-tracker"] };
```
