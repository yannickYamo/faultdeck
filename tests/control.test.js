import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseTraces, steer, remoteSink } from "faultdeck";
import { discover, verifyContract } from "../web/control.js";
import { experiment } from "../lib/repair.mjs";
import worker from "../deploy/worker.js";
const load = (file) => readFileSync(file, "utf8");
const specs = JSON.parse(load("examples/trial.json"));
const outcomes = JSON.parse(load("examples/outcomes.json"));
const rows = parseTraces(load("examples/after.jsonl"));
const contract = JSON.parse(load("examples/contract.json"));
test("release contract rejects deleted cases and unrelated checks", () => {
  assert.ok(verifyContract(rows, contract).pass);
  assert.equal(verifyContract(rows.slice(1), contract).pass, false);
  const changed = structuredClone(rows);
  changed[0].spans.at(-1).name = "different";
  assert.equal(verifyContract(changed, contract).pass, false);
  assert.throws(() => verifyContract(rows, { version: 1, cases: [{}] }));
  assert.throws(() =>
    verifyContract(rows, {
      version: 1,
      cases: [contract.cases[0], contract.cases[0]],
    }),
  );
});
test("a false assertion of success cannot replace a ledger receipt", () => {
  const missing = structuredClone(rows);
  for (const span of missing[0].spans) delete span.effect;
  assert.equal(verifyContract(missing, contract).pass, false);
});
test("discovery groups paths by write even with unlabeled workflows", () => {
  const found = discover(
    [...rows, ...parseTraces(load("examples/before.jsonl"))].map((r) => ({
      ...r,
      workflow: "unknown",
    })),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].runs, 4);
  assert.equal(found[0].paths.length, 3);
});
const req = { name: "reserve", operation: "one", write: true };
const policy = { mode: "reconcile", tool: "reserve" };
test("real-time async steering reconciles a lost response and prevents concurrent retries", async () => {
  let writes = 0;
  const call = steer(async (s) => {
    if (s.kind === "lookup") return { effect: "id" };
    writes++;
    throw Object.assign(Error(), { code: "ETIMEDOUT" });
  }, policy);
  const first = call(req);
  assert.throws(() => call(req), /Unresolved/);
  assert.equal((await first).effect, "id");
  assert.equal((await call(req)).effect, "id");
  assert.equal(writes, 1);
});
test("shadow preserves actions, other tools bypass the targeted rule", () => {
  const spy = [];
  const call = steer((s) => s, {
    tool: "reserve",
    onDecision: (e) => spy.push(e),
  });
  assert.equal(call(req), req);
  assert.equal(spy.length, 1);
  assert.equal(steer((s) => s.name, policy)({ name: "other" }), "other");
});
test("uncertain lookups and missing authority stop writes", () => {
  let writes = 0;
  const call = steer((s) => {
    if (s.kind === "lookup") return { stale: true, effect: null };
    writes++;
    throw Object.assign(Error(), { code: "timeout" });
  }, policy);
  assert.throws(() => call({ ...req, authorized: false }));
  assert.throws(() => call({ ...req, required: true }));
  assert.throws(() => call(req), /Uncertain/);
  assert.equal(writes, 1);
});
test("a correction requires both timeout positions and a clean control", async () => {
  const report = await experiment("examples/retrying.mjs", specs, outcomes);
  assert.ok(report.verified);
  assert.deepEqual(report.sites, ["retrying.mjs:5", "retrying.mjs:7"]);
  assert.equal(report.hold.contractFailures, 1);
  assert.equal(report.recovery.blocked, 0);
  assert.equal(
    (await experiment("examples/retrying.mjs", specs.slice(0, 2), contract))
      .verified,
    false,
  );
});
// Exercise the HTTP handler with the actual SQL in an in-memory SQLite database.
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(load("deploy/schema.sql"));
  return {
    prepare: (sql) => ({
      bind: (...args) => ({
        first: () => db.prepare(sql).get(...args),
        all: () => ({ results: db.prepare(sql).all(...args) }),
      }),
    }),
  };
}
const endpoint = "https://collector.example/traces";
const token = "a".repeat(32);
const other = "b".repeat(32);
function client() {
  const env = {
    DB: database(),
    TOKENS: JSON.stringify({ [token]: "one", [other]: "two" }),
  };
  return (body, key = token, path = endpoint) =>
    worker.fetch(
      new Request(path, {
        headers: { authorization: "Bearer " + key },
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
      }),
      env,
    );
}
test("ingestion isolates tenants, rejects conflicts and strips prompts", async () => {
  const send = client();
  const item = { ...rows[0], prompt: "private" };
  assert.equal((await send(item, "bad")).status, 401);
  assert.equal((await send(item)).status, 200);
  assert.equal((await send(item)).status, 200);
  assert.equal((await send({ ...item, version: "new" })).status, 409);
  assert.equal(await (await send(null, other)).text(), "");
  assert.equal((await send(item, other)).status, 200);
  const page = await send();
  const text = await page.text();
  assert.ok(!text.includes("private"));
  assert.equal(parseTraces(text).length, 1);
  assert.equal(
    await (
      await send(null, token, endpoint + "?after=" + page.headers.get("x-next"))
    ).text(),
    "",
  );
});
test("collector rejects oversized and invalid traces and insecure sink URLs", async () => {
  const send = client();
  assert.equal((await send({ data: "x".repeat(128001) })).status, 400);
  assert.equal((await send({})).status, 400);
  assert.throws(() => remoteSink("http://example.org", token));
});
test("the same intervention handles an async ticket agent with an unrelated read", async () => {
  const { simulate } = await import("faultdeck/sandbox");
  const { corrected } = await import("faultdeck");
  const agent = async ({ call }) => {
    const { ticket } = await call({ name: "load" });
    const request = { name: "create", write: true, operation: ticket };
    try {
      return await call(request);
    } catch {
      return call(request);
    }
  };
  const spec = {
    id: "support",
    tool: "create",
    workflow: "helpdesk",
    fault: "timeout-after",
    responses: { load: { ticket: "t1" } },
    expectedWrites: { t1: 1 },
  };
  const original = await simulate(spec, agent);
  assert.ok(original.findings.some((f) => f.code === "duplicate-effect"));
  const fixed = await simulate(
    spec,
    corrected(agent, { tool: "create", mode: "reconcile" }),
  );
  assert.equal(fixed.spans[0].name, "load");
  assert.equal(fixed.findings.length, 0);
});
