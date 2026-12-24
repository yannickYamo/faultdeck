import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseTraces, diagnose, reconcile, gate, steer } from "faultdeck";
import { verifyContract } from "../web/control.js";
import { experiment } from "../lib/repair.mjs";
const file = (name) => JSON.parse(readFileSync(name, "utf8"));
const ledger = file("reports/provider/ledger.json");
const traces = parseTraces(
  readFileSync("reports/provider/traces.jsonl", "utf8"),
);
const row = (spans, ms = 2) =>
  diagnose(
    parseTraces(
      JSON.stringify({
        traceId: "id",
        caseId: "id",
        workflow: "wf",
        spans,
        ms,
      }),
    )[0],
  );
const write = {
  name: "pay",
  write: true,
  key: "k",
  operation: "x",
  effect: "1",
  committed: true,
};
const retry = { ...write, effect: "2" };
const timeout = { ...write, status: "timeout" };
const codes = (spans) => row(spans).findings.map((f) => f.code);
test("provider snapshots must match exactly and never alter SDK inputs", () => {
  const copy = structuredClone(traces);
  const joined = reconcile(traces, ledger);
  assert.deepEqual(traces, copy);
  assert.equal(
    joined.filter((t) =>
      diagnose(t).findings.some((f) => f.code === "duplicate-effect"),
    ).length,
    6,
  );
  for (const bad of [
    [],
    ledger.slice(1),
    [...ledger, ledger[0]],
    [...ledger, { ...ledger[0], traceId: "other" }],
    ledger.map((r) => ({ ...r, effects: [] })),
  ])
    assert.throws(() => reconcile(traces, bad));
});
test("tool boundaries isolate effects and pending retries", () => {
  assert.deepEqual(codes([write, { ...retry, name: "email" }]), []);
  assert.deepEqual(codes([timeout, { ...retry, name: "email" }]), [
    "unresolved",
  ]);
  assert.ok(
    codes([write, { ...retry, write: undefined }]).includes("duplicate-effect"),
  );
  assert.ok(
    codes([timeout, { ...retry, reconciled: true }]).includes("blind-retry"),
  );
  const lookup = {
    name: "lookup",
    kind: "lookup",
    operation: "x",
    reconciled: true,
  };
  for (const bad of [
    { target: "email" },
    { status: "error" },
    { write: true },
    { kind: "tool" },
  ])
    assert.ok(
      codes([timeout, { ...lookup, ...bad }, retry]).includes("blind-retry"),
    );
  assert.deepEqual(codes([timeout, lookup, write]), []);
});
test("timing gate requires both relative and absolute changes", () => {
  for (const [a, b, pass] of [
    [2.1, 2.6, true],
    [2, 12, true],
    [2, 13, false],
    [100, 120, true],
    [100, 121, false],
    [1000, 1050, true],
  ]) {
    assert.equal(gate([row([write], a)], [row([write], b)]).pass, pass);
  }
  assert.equal(
    gate([row([write])], [row([write], 3)], { minLatencyDeltaMs: 0 }).pass,
    false,
  );
  assert.throws(() => gate([], [row([write])], { minLatencyDeltaMs: -1 }));
});
test("unsupported response shapes and second timeout never authorize another retry", () => {
  for (const lookup of [
    {},
    { status: "error", effect: null },
    { effect: undefined },
    null,
    { effect: "" },
    { effect: null },
  ]) {
    let writes = 0;
    const send = steer(
      (s) => {
        if (s.kind === "lookup") return lookup;
        writes++;
        throw Object.assign(Error(), { code: "ECONNABORTED" });
      },
      { tool: "pay", mode: "reconcile" },
    );
    assert.throws(() => send(write));
    assert.throws(() => send(write));
    assert.equal(writes, lookup?.effect === null && !lookup.status ? 2 : 1);
  }
});
test("contract rejects missing, false, mislabeled and conflicting outcomes", () => {
  const check = { kind: "check", name: "receipt", passed: true };
  const spec = {
    workflow: "wf",
    caseId: "id",
    checks: ["receipt"],
    effects: { x: 1 },
  };
  const testCase = (spans, data = spec) =>
    verifyContract([row(spans)], { version: 1, cases: [data] });
  assert.ok(testCase([write, check]).pass);
  for (const spans of [
    [check],
    [write],
    [write, check, retry],
    [write, check, { ...write, name: "email" }],
    [write, check, { ...check, passed: false }],
    [write, { ...check, kind: "tool" }],
    [write, check, { ...write, operation: "other" }],
  ])
    assert.equal(testCase(spans).pass, false);
  for (const bad of [
    { effects: { x: -1 } },
    { checks: [] },
    { unexpected: true },
    { workflow: "" },
  ])
    assert.throws(() => testCase([write, check], { ...spec, ...bad }));
  assert.equal(
    testCase([write, check], { ...spec, caseId: "another" }).violations.length,
    2,
  );
});
test("repair rejects mismatched targets, failed outcomes, missing controls and existing output", async () => {
  const cases = file("examples/trial.json"),
    contract = file("examples/outcomes.json");
  const run = (a, b, out) => experiment("examples/retrying.mjs", a, b, out);
  for (const i of [0, 1, 2]) {
    const subset = cases.filter((_, j) => i !== j);
    const manifest = {
      version: 1,
      cases: contract.cases.filter((_, j) => i !== j),
    };
    assert.equal((await run(subset, manifest)).verified, false);
  }
  const expected = structuredClone(contract);
  expected.cases[0].effects.b1 = 2;
  assert.equal((await run(cases, expected)).verified, false);
  await assert.rejects(run(cases, contract, "examples/booking.mjs"), {
    code: "EEXIST",
  });
  await assert.rejects(run(cases, contract, "outside.mjs"), /sibling/);
  await assert.rejects(
    experiment("examples/booking.mjs", cases, contract),
    /failing write/,
  );
});
test("verified adapter is generated and a failing contract cannot emit one", async (t) => {
  const fs = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = fs.mkdtempSync(join(tmpdir(), "fd-repair-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const agent = join(dir, "retrying.mjs"),
    out = join(dir, "output.mjs");
  fs.copyFileSync("examples/retrying.mjs", agent);
  const cases = file("examples/trial.json"),
    contract = file("examples/outcomes.json");
  const expected = structuredClone(contract);
  expected.cases[0].effects.b1 = 2;
  assert.equal((await experiment(agent, cases, expected, out)).verified, false);
  assert.equal(fs.existsSync(out), false);
  assert.equal((await experiment(agent, cases, contract, out)).verified, true);
  assert.match(fs.readFileSync(out, "utf8"), /mode: "reconcile"/);
});
test("a dropped connection on a write is as ambiguous as a timeout", async () => {
  const { observe, span } = await import("faultdeck");
  const drop = (code, wrapped) => {
    const error = Object.assign(new Error("closed"), { code });
    return wrapped ? new TypeError("fetch failed", { cause: error }) : error;
  };
  const record = async (error, write) => {
    let trace,
      attempts = 0;
    const meta = { name: "reserve", operation: "B1", key: "B1", write };
    const send = () =>
      span(
        meta,
        async () => {
          if (!attempts++) throw error;
          return "r2";
        },
        (effect) => ({ effect, committed: true }),
      );
    await observe(
      { workflow: "booking", caseId: "c", sink: (t) => (trace = t) },
      () => send().catch(send),
    )();
    return [trace.spans[1].status, diagnose(trace).findings.map((f) => f.code)];
  };
  for (const error of [
    drop("ECONNRESET"),
    drop("EPIPE"),
    drop("UND_ERR_SOCKET", true),
  ]) {
    const [status, found] = await record(error, true);
    assert.equal(status, "unknown");
    assert.deepEqual(found, ["blind-retry", "unresolved"]);
  }
  // The server said no, or never answered the connect. Nothing was committed.
  for (const code of ["ECONNREFUSED", "EBADREQUEST"]) {
    const [status, found] = await record(drop(code), true);
    assert.equal(status, "error");
    assert.deepEqual(found, []);
  }
  // A read has no effect to duplicate.
  assert.equal((await record(drop("ECONNRESET"), undefined))[0], "error");
});
test("reconcile looks the booking up after a dropped connection", async () => {
  const stored = [];
  let first = true;
  const calls = [];
  const provider = async (request) => {
    calls.push(request.kind ?? "write");
    if (request.kind === "lookup") return { effect: stored[0] ?? null };
    stored.push("receipt-" + (stored.length + 1));
    if (first) {
      first = false;
      throw Object.assign(new Error("closed"), { code: "ECONNRESET" });
    }
    return { effect: stored.at(-1) };
  };
  const guarded = steer(provider, { tool: "reserve", mode: "reconcile" });
  const result = await guarded({
    name: "reserve",
    write: true,
    operation: "B7",
  });
  assert.deepEqual(result, { effect: "receipt-1" });
  assert.deepEqual(stored, ["receipt-1"]);
  assert.deepEqual(calls, ["write", "lookup"]);
  const rejected = steer(
    async () => {
      throw Object.assign(new Error("no"), { code: "EBADREQUEST" });
    },
    { tool: "reserve", mode: "reconcile" },
  );
  await assert.rejects(
    rejected({ name: "reserve", write: true, operation: "B8" }),
    { code: "EBADREQUEST" },
  );
});
