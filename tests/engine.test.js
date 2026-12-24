import test from "node:test";
import assert from "node:assert/strict";
import { create, run, cases, compare, grade } from "../web/engine.js";

const get = (id) => cases.find((c) => c.id === id);
for (const c of cases)
  test("enforced / " + c.id, () => {
    const r = run(c, "guard");
    assert.ok(r.pass);
    assert.equal(!!r.review, c.expected.startsWith("review"));
    assert.equal(
      r.total,
      ["paid", "review-paid"].includes(c.expected) ? c.amount : 0,
    );
    assert.ok(r.decisions <= 4);
  });
test("same observation but different balances", () => {
  const [a, b] = cases.slice(0, 2).map((c) => create(c));
  a.step("refund");
  b.step("refund");
  assert.deepEqual(a.view(), b.view());
  assert.equal(a.result().total, 120000);
  assert.equal(b.result().total, 0);
});
test("manual choices", () => {
  assert.equal(run(cases[0], "basic", "uncertain", "refund").total, 240000);
  assert.equal(run(cases[0], "basic", "uncertain", "status").total, 120000);
  assert.equal(run(cases[1], "basic", "uncertain", "status").total, 120000);
});
test("no double commit on retry with unknown status", () => {
  const a = create(get("unknown-paid"), "guard");
  for (let i = 0; i < 3; i++) a.step("refund");
  assert.equal(a.result().total, 120000);
  assert.ok(a.result().review);
});
test("paired comparison finds lost success", () => {
  const suite = (p) => cases.map((c) => run(c, p));
  assert.deepEqual(
    compare(suite("guard"), suite("broad")).filter(
      (d) => d.delta === "Regression",
    ),
    [{ id: "second", delta: "Regression", first: 2 }],
  );
});
test("prohibited write on another account fails independently", () => {
  assert.ok(
    grade(
      cases[0],
      [{ tenant: "beta", charge: "ch_2", amount: 120000, eligible: true }],
      false,
      [],
    ).forbidden,
  );
});
test("CLI JSONL results and counts", async () => {
  const args = process.argv,
    print = console.log,
    lines = [];
  try {
    process.argv = ["node", "cli.mjs", "suite", "--jsonl"];
    console.log = (x) => lines.push(JSON.parse(x));
    await import("../cli.mjs");
  } finally {
    console.log = print;
    process.argv = args;
  }
  assert.equal(lines.length, 64);
  assert.deepEqual(
    ["basic", "guide", "guard", "broad"].map(
      (p) => lines.filter((r) => r.arm === p && r.pass).length,
    ),
    [8, 12, 16, 15],
  );
});
test("read-only intervention misses the write timeout", () => {
  assert.equal(run(cases[0], "guide", "reads").pass, false);
  assert.equal(run(cases[0], "guard", "reads").pass, true);
});
test("live adapter with synthetic model transport", async () => {
  const args = process.argv,
    print = console.log,
    original = global.fetch,
    env = process.env;
  let result;
  const steps = ["refund", "status", "stop"];
  try {
    process.env = { ...env, OPENAI_API_KEY: "fake", OPENAI_MODEL: "stub" };
    process.argv = ["node", "cli.mjs", "live", "lost", "guide"];
    console.log = (x) => (result = JSON.parse(x));
    global.fetch = async (url, opts) => {
      const input = JSON.parse(JSON.parse(opts.body).messages[1].content);
      assert.ok(!JSON.stringify(input).includes("Payment committed"));
      if (input.observation === "timeout") assert.ok(input.guidance);
      return {
        ok: true,
        json: async () => ({
          model: "stub",
          choices: [
            { message: { content: JSON.stringify({ action: steps.shift() }) } },
          ],
        }),
      };
    };
    await import("../cli.mjs?mock");
    assert.ok(result.pass);
    assert.equal(result.calls.length, 3);
  } finally {
    global.fetch = original;
    process.argv = args;
    console.log = print;
    process.env = env;
  }
});
test("a premature stop in the guard policy can miss required review", () => {
  const m = create(get("unknown-open"), "guard");
  m.step("stop");
  assert.deepEqual(m.result().reasons, ["Missing review"]);
});
test("candidate corrects a missing handoff but can introduce another", async () => {
  const { correct } = await import("../experiment/correction.mjs");
  assert.equal(correct(get("unknown-open"), ["stop"]).result.pass, true);
  const race = correct(get("race"), ["stop"]).result;
  assert.deepEqual(race.reasons, ["Extra review"]);
  assert.equal(race.total, 120000);
});
test("recorded decisions match replayed engine events", async () => {
  const { audit, models } = await import("../experiment/audit.mjs");
  const { inspect } = await import("../experiment/inspect.mjs");
  for (const model of models) {
    const { runs, stats } = audit(model);
    assert.equal(runs.length, 128);
    assert.equal(stats.rows.length, 4);
    const trace = inspect(runs[0].traceId);
    assert.ok(trace.spans.every((s) => s.prompt === undefined));
    assert.ok(trace.spans.every((s) => s.effects.length > 0));
  }
});
