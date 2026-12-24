import { normalizeRun } from "../web/normalize.js";
// Tenant identity comes exclusively from a secret token map on the worker.
function tenantFor(request, credentials) {
  const auth = request.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7);
  if (token.length < 32) return null;
  const tenant = Object.entries(credentials).find(
    ([key]) => key === token,
  )?.[1];
  return typeof tenant === "string" && tenant ? tenant : null;
}
async function decode(request) {
  if (!request.body) throw Error("Missing trace");
  let size = 0;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 128000) {
      await reader.cancel();
      throw Error("Too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  const run = normalizeRun(JSON.parse(text + decoder.decode()));
  const body = JSON.stringify(run);
  if (new TextEncoder().encode(body).length > 128000) throw Error("Too large");
  return { id: run.traceId, body };
}
async function ingest(request, db, tenant) {
  let data;
  try {
    data = await decode(request);
  } catch {
    return new Response("Invalid trace or over 128 KB", { status: 400 });
  }
  // A single atomic upsert distinguishes identical retries from conflicting IDs.
  const row = await db
    .prepare(
      // The cursor counts one tenant's traces, so it reveals nothing about others.
      "INSERT INTO traces(tenant,trace_id,body,seq) VALUES (?,?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM traces WHERE tenant=?)) ON CONFLICT(tenant,trace_id) DO UPDATE SET body=excluded.body WHERE traces.body=excluded.body RETURNING seq",
    )
    .bind(tenant, data.id, data.body, tenant)
    .first();
  return row
    ? Response.json(row)
    : new Response("Conflicting trace", { status: 409 });
}
export default {
  async fetch(request, env) {
    try {
      const tenant = tenantFor(request, JSON.parse(env.TOKENS));
      if (!tenant) return new Response("Unauthorized", { status: 401 });
      const url = new URL(request.url);
      if (url.pathname !== "/traces")
        return new Response(null, { status: 404 });
      if (request.method === "POST")
        return await ingest(request, env.DB, tenant);
      if (request.method !== "GET") return new Response(null, { status: 405 });
      const cursor = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isSafeInteger(cursor) || cursor < 0)
        return new Response(null, { status: 400 });
      const { results } = await env.DB.prepare(
        "SELECT seq,body FROM traces WHERE tenant=? AND seq>? ORDER BY seq LIMIT 10",
      )
        .bind(tenant, cursor)
        .all();
      return new Response(results.map((r) => r.body).join("\n"), {
        headers: {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store",
          "x-next": String(results.at(-1)?.seq ?? cursor),
        },
      });
    } catch {
      return new Response("Storage unavailable", { status: 503 });
    }
  },
};
