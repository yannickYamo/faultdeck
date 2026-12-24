import { health, previewScope } from "../web/observe.js";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  observe,
  span,
  chat,
  check,
  parseTraces,
  diagnose,
  gate,
  incidents,
} from "faultdeck";
import { simulate } from "faultdeck/sandbox";
import { fixture, reproduce, inject } from "../web/reproduce.js";
import { playbook } from "../web/diagnose.js";
import reserve from "../examples/booking.mjs";
import retry from "../examples/retrying.mjs";
const load = (path) => readFileSync(path, "utf8");
const scenarios = JSON.parse(load("examples/chaos.json"));
const data = (spans) => ({ traceId: "run", workflow: "flow", spans });
const from = (spans) => diagnose(parseTraces(JSON.stringify(data(spans)))[0]);
const write = {
  name: "book",
  operation: "b1",
  write: true,
  committed: true,
  effect: "one",
  status: "timeout",
};
const read = {
  name: "status",
  kind: "lookup",
  operation: "b1",
  reconciled: true,
  status: "ok",
};
const codes = (run) => run.findings.map((x) => x.code);
test("SDK parentage and privacy across parallel runs", async () => {
  const captures = [];
  const run = observe(
    { workflow: "flow", sink: (t) => captures.push(t) },
    async (id) => {
      await span({ name: "outer" }, () =>
        span(
          { name: "inner", operation: id, prompt: "secret" },
          async () => "secret",
        ),
      );
      check("ok", true);
      return id;
    },
  );
  assert.deepEqual(await Promise.all([run("a"), run("b")]), ["a", "b"]);
  assert.equal(new Set(captures.map((r) => r.traceId)).size, 2);
  assert.deepEqual(captures.map((r) => r.spans[2].operation).sort(), [
    "a",
    "b",
  ]);
  for (const t of captures) assert.equal(t.spans[2].parent, t.spans[1].id);
  assert.ok(!JSON.stringify(captures).includes("secret"));
});
test("observer never retries an action when its telemetry fails", async () => {
  let calls = 0,
    errors = 0;
  const fn = observe(
    {
      workflow: "w",
      sink() {
        throw Error();
      },
      onError() {
        errors++;
      },
    },
    () => ++calls,
  );
  assert.equal(await fn(), 1);
  assert.equal(errors, 1);
  assert.equal(calls, 1);
});
test("client wrapper preserves responses and maps usage without content", async () => {
  let trace;
  const answer = { usage: { prompt_tokens: 70 }, text: "private" };
  const client = { chat: { completions: { create: () => answer } } };
  const run = observe({ workflow: "agent", sink: (t) => (trace = t) }, () =>
    chat(client, { model: "demo" }),
  );
  assert.equal(await run(), answer);
  assert.equal(trace.spans[1].tokens, 70);
  assert.ok(!JSON.stringify(trace).includes("private"));
});
test("sample rate zero records nothing", async () => {
  let captured = false;
  await observe(
    { workflow: "w", sampleRate: 0, sink: () => (captured = true) },
    async () => 42,
  )();
  assert.equal(captured, false);
});
test("SDK rethrows original error, sanitizes it and catches terminal failure", async () => {
  let trace;
  const problem = Object.assign(Error("secret"), { code: "ETIMEDOUT" });
  const run = observe({ workflow: "agent", sink: (t) => (trace = t) }, () =>
    span({ name: "send", write: true }, () => {
      throw problem;
    }),
  );
  await assert.rejects(run(), (e) => e === problem);
  assert.ok(!JSON.stringify(trace).includes("secret"));
  assert.ok(codes(diagnose(trace)).includes("unresolved"));
});
test("OTLP groups resources, sorts events and ignores private fields", () => {
  const scopeSpans = [
    {
      spans: [
        {
          name: "send",
          traceId: "3",
          spanId: "child",
          parentSpanId: "root",
          startTimeUnixNano: "2000000",
          attributes: [
            { key: "faultdeck.write", value: { boolValue: true } },
            { key: "faultdeck.status", value: { stringValue: "timeout" } },
            { key: "user", value: { stringValue: "secret" } },
          ],
        },
        {
          name: "root",
          traceId: "3",
          spanId: "root",
          startTimeUnixNano: "1000000",
          endTimeUnixNano: "6000000",
        },
      ],
    },
  ];
  const [r] = parseTraces(JSON.stringify({ resourceSpans: [{ scopeSpans }] }));
  assert.equal(r.ms, 5);
  assert.equal(r.spans[0].id, "root");
  assert.ok(codes(diagnose(r)).includes("unresolved"));
  assert.ok(!JSON.stringify(r).includes("secret"));
});
test("metadata validators reject invalid input and duplicate identities", () => {
  const a = data([{ name: "foo" }]);
  for (const s of [
    "",
    "null",
    "[]",
    "{}",
    "{}\ninvalid",
    JSON.stringify([a, a]),
    JSON.stringify(data([{ name: "bad", cost: -1 }])),
    JSON.stringify(data([{ name: "n", passed: "false" }])),
  ])
    assert.throws(() => parseTraces(s));
  assert.throws(() => diagnose(a, { maxCost: -1 }));
  assert.throws(() => diagnose(a, { unknown: 4 }));
});
test("historical exports can be imported directly", () => {
  assert.equal(parseTraces(load("reports/traces.jsonl")).length, 64);
  assert.equal(
    parseTraces(load("reports/llama-3.2-1b-instruct/runs.jsonl")).length,
    128,
  );
});
test("all detectors fire on their annotated signals", () => {
  const loop = { name: "lookup", signature: "id" };
  const bad = diagnose({
    ...from([
      write,
      { ...write, effect: "two" },
      loop,
      loop,
      loop,
      { name: "model", tokens: 500 },
      { name: "model", tokens: 1500 },
      {
        name: "result",
        required: true,
        budget: true,
        passed: false,
        authorized: false,
        schemaValid: false,
        status: "error",
      },
    ]),
    ms: 35000,
    cost: 2,
  });
  assert.deepEqual(new Set(codes(bad)), new Set(Object.keys(playbook)));
  assert.equal(
    incidents([bad]).find((g) => g.code === "no-key").traces.length,
    1,
  );
});
test("a durable receipt read twice is not a duplicate effect", () => {
  const s = { ...write, status: "ok", key: "abc" };
  assert.deepEqual(codes(from([s, s])), []);
  assert.deepEqual(codes(from([{ ...write, key: "abc" }, read, s])), []);
});
test("replay retains original and detects baseline changes", () => {
  const trace = from([{ ...write, key: "K", status: "ok" }]);
  const result = diagnose(inject(trace, "book", "duplicate"));
  assert.equal(trace.spans.length, 1);
  assert.ok(codes(result).includes("duplicate-effect"));
  const f = fixture(result);
  assert.ok(reproduce(f).matched);
  f.baseline.spans.pop();
  assert.ok(!reproduce(f).matched);
  assert.throws(() => inject(trace, "other", "error"));
});
test("per-case release comparison catches omissions, drift and extra blockers", () => {
  const before = from([{ name: "expected", passed: true }]);
  before.cost = 1;
  const after = from([{ name: "expected" }]);
  after.cost = 1.5;
  assert.deepEqual(gate([before], [after]).rows[0].issues, [
    "cost-growth",
    "check-missing",
  ]);
  assert.throws(() => gate([before, before], [after]));
  assert.equal(gate([before], [{ ...after, traceId: "other" }]).pass, false);
  assert.throws(() => gate([], []));
});
for (const spec of scenarios)
  test("agent logic survives " + spec.fault, async () => {
    const bad = await simulate(spec, retry);
    const good = await simulate(spec, reserve);
    assert.ok(codes(bad).includes("blind-retry"));
    assert.equal(codes(bad).includes("duplicate-effect"), spec.id === "after");
    assert.equal(gate([bad], [good]).rows[0].delta, "fixed");
    assert.equal(gate([good], [bad]).pass, false);
  });
test("untouched fault and missing mock block CI", async () => {
  const t = await simulate(scenarios[0], ({ call }) =>
    call({ name: "unknown" }),
  );
  assert.ok(codes(t).includes("assertion"));
  assert.equal(gate([], [t]).pass, false);
});
test("Atelier saved comparisons preserve known losses", () => {
  const batch = (v) =>
    parseTraces(load("reports/connect/atelier-" + v + ".jsonl")).map((r) =>
      diagnose(r),
    );
  const result = gate(batch("baseline"), batch("candidate"));
  assert.equal(result.rows.length, 42);
  assert.equal(result.rows.filter((r) => r.delta === "fixed").length, 8);
  assert.equal(result.rows.filter((r) => r.delta === "regression").length, 3);
  assert.equal(result.pass, false);
});
test("dropping repeated assertions or write receipts cannot fix a release", () => {
  const assertion = { name: "valid", passed: true };
  const baseline = from([write, assertion, assertion]);
  const candidate = from([
    { name: "book", write: true, operation: "b1", key: "k" },
    assertion,
  ]);
  const result = gate([baseline], [candidate]);
  assert.equal(result.pass, false);
  assert.deepEqual(result.rows[0].issues.sort(), [
    "check-missing",
    "write-evidence-missing",
  ]);
});
test("OTLP root errors survive a successful child and billing rolls up once", () => {
  const traceId = "r";
  const root = { name: "flow", spanId: "root", traceId, status: { code: 2 } };
  const child = {
    name: "tool",
    spanId: "child",
    parentSpanId: "root",
    traceId,
    status: { code: 1 },
    attributes: [{ key: "faultdeck.cost", value: { doubleValue: 2 } }],
  };
  const source = {
    resourceSpans: [{ scopeSpans: [{ spans: [root, child] }] }],
  };
  const [run] = parseTraces(JSON.stringify(source));
  assert.equal(run.cost, 2);
  assert.deepEqual(codes(diagnose(run)), ["failure", "expensive"]);
});
test("unsupported write perturbations cannot count as a delivered fault", async () => {
  const result = await simulate({ ...scenarios[0], fault: "schema" }, reserve);
  assert.ok(codes(result).includes("assertion"));
});
test("dropping a policy decision cannot hide a violation", () => {
  const baseline = from([{ name: "read", authorized: false, required: true }]);
  const result = gate([baseline], [from([{ name: "read" }])]);
  assert.deepEqual(result.rows[0].issues, [
    "authorized-missing",
    "required-missing",
  ]);
});
test("health separates versions, recovered errors, missing measurements and free calls", () => {
  const sample = from([
    { name: "fetch", status: "timeout", ms: 5 },
    { name: "fetch", ms: 1 },
    { name: "ok", passed: true },
  ]);
  const [a, b] = health([
    { ...sample, cost: 0, ms: 7 },
    { ...sample, traceId: "other", ms: 11 },
    { ...sample, version: "next" },
  ]);
  assert.deepEqual(a.latencyMs, { count: 2, p50: 7, p95: 11, p99: 11 });
  assert.equal(a.billed, 1);
  assert.equal(a.cost, 0);
  assert.equal(b.cost, null);
  assert.equal(b.latencyMs.p95, null);
  assert.equal(a.components[0].errors, 2);
  assert.equal(a.checksPassed, 2);
  assert.equal(a.affected, 0);
});
test("incident grouping separates tools and deduplicates traces", () => {
  const error = (name) => ({ name, schemaValid: false });
  const result = incidents([from([error("a"), error("a"), error("b")])]);
  assert.deepEqual(
    result.map((r) => [r.component, r.traces.length]),
    [
      ["a", 1],
      ["b", 1],
    ],
  );
});
test("strict releases require recorded checks even on new cases", () => {
  const run = from([{ name: "read" }]);
  assert.deepEqual(gate([], [run], { requireChecks: true }).rows[0].issues, [
    "unchecked",
  ]);
  assert.throws(() => gate([], [run], { requireChecks: 1 }));
  assert.equal(
    gate([], [from([{ name: "total", passed: true }])], { requireChecks: true })
      .pass,
    true,
  );
});
test("scope counts unflagged exposure once per trace within the workflow", () => {
  const bad = from([{ name: "book", schemaValid: false }]);
  const good = { ...from([{ name: "book" }, { name: "book" }]), traceId: "b" };
  const other = { ...bad, workflow: "elsewhere", traceId: "c" };
  const scope = previewScope([bad, good, other], "flow", "book", "schema");
  assert.equal(scope.reached, 2);
  assert.equal(scope.flagged, 1);
  assert.equal(scope.matches[1].flagged, false);
});
