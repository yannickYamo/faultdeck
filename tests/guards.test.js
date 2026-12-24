// Guards for behaviour the docs promise and a single wrong edit could remove.
// Every expected value is written from CONTROL.md and WORKSPACE.md.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  observe,
  span,
  parseTraces,
  diagnose,
  gate,
  steer,
  reconcile,
  remoteSink,
} from "faultdeck";
import { simulate } from "faultdeck/sandbox";
import { health, previewScope } from "../web/observe.js";
import { verifyContract } from "../web/control.js";
import { experiment } from "../lib/repair.mjs";
import worker from "../deploy/worker.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...parts) => join(root, ...parts);
const json = (path) => JSON.parse(fs.readFileSync(at(path), "utf8"));
function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), "fd-guards-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const scope = { workflow: "flow", caseId: "c1" };
const trace = (spans, extra) => ({ traceId: "t1", ...scope, spans, ...extra });
const parse = (spans, extra) =>
  parseTraces(JSON.stringify(trace(spans, extra)))[0];
const run = (spans, extra) => diagnose(parse(spans, extra));
const diagnosed = (spans) => run(spans);
const codes = (spans, extra) => run(spans, extra).findings.map((f) => f.code);
const pay = { name: "pay", operation: "o1", key: "k1", write: true };
const paid = { ...pay, committed: true, effect: "r1" };
const uncommitted = { ...paid, committed: false };
const second = { ...paid, effect: "r2" };
const unknown = { ...pay, status: "unknown" };
const verdict = { kind: "check", name: "receipt", passed: true };
const token = "a".repeat(32);
const rejected = () =>
  Object.assign(new Error("rejected"), { code: "EBADREQUEST" });
const slow = () => Object.assign(new Error("slow"), { name: "TimeoutError" });

test("import rejects unsafe labels, repeated span ids and oversized batches", () => {
  assert.equal(parse([{ name: "n".repeat(256) }]).spans[0].name.length, 256);
  for (const spans of [
    [{ name: "n".repeat(257) }],
    [{ name: "line\nbreak" }],
    [
      { name: "a", id: "same" },
      { name: "b", id: "same" },
    ],
  ])
    assert.throws(() => parse(spans));
  const small = JSON.stringify(trace([{ name: "a" }]));
  assert.equal(parseTraces(small + " ".repeat(1000)).length, 1);
  assert.throws(() => parseTraces(small + " ".repeat(16000001)));
});

test("only committed receipts are effects and an unknown write stays pending", () => {
  assert.deepEqual(codes([uncommitted, second]), []);
  assert.deepEqual(codes([paid, second]), ["duplicate-effect"]);
  assert.deepEqual(codes([unknown]), ["unresolved"]);
  assert.ok(codes([unknown, paid]).includes("blind-retry"));
});

test("a candidate cannot pass by dropping a measurement or weakening a receipt", () => {
  const measured = { cost: 1, ms: 5 };
  const before = run([paid], measured);
  const issues = (spans, extra) =>
    gate([before], [run(spans, extra)]).rows[0].issues;
  assert.deepEqual(issues([paid], measured), []);
  assert.deepEqual(issues([paid], { ms: 5 }), ["cost-missing"]);
  assert.deepEqual(issues([paid], { cost: 1 }), ["ms-missing"]);
  const weak = ["write-evidence-missing"];
  assert.deepEqual(issues([{ ...pay, committed: true }], measured), weak);
  assert.deepEqual(issues([uncommitted], measured), weak);
});

test("health confirms only writes with a receipt and scope labels by component", () => {
  const [stats] = health([run([paid, { ...pay, committed: true }])]);
  assert.equal(stats.writes, 2);
  assert.equal(stats.confirmed, 1);
  const mixed = run([{ name: "book" }, { name: "parse", schemaValid: false }]);
  const reach = previewScope([mixed], "flow", "book", "schema");
  assert.equal(reach.reached, 1);
  assert.equal(reach.flagged, 0);
});

test("contract needs a verdict per check, a receipt per successful write and one run per case", () => {
  const one = { ...scope, checks: ["receipt"], effects: { o1: 1 } };
  const verify = (...rows) =>
    verifyContract(rows.map(diagnosed), { version: 1, cases: [one] });
  assert.equal(verify([paid, verdict]).pass, true);
  assert.equal(verify([paid, { kind: "check", name: "receipt" }]).pass, false);
  assert.equal(verify([paid, pay, verdict]).pass, false);
  assert.throws(() => verify([paid, verdict], [paid, verdict]));
});

test("ledger join is scoped per trace and refuses an already joined batch", () => {
  const batch = [
    trace([paid]),
    trace([{ ...paid, effect: "r9" }], { traceId: "t2", caseId: "c2" }),
  ];
  const rows = [
    { traceId: "t1", tool: "pay", operation: "o1", effects: ["r1"] },
    { traceId: "t2", tool: "pay", operation: "o1", effects: ["r9", "r10"] },
  ];
  const joined = reconcile(batch, rows);
  const receipts = (t) =>
    t.spans.filter((s) => s.kind === "ledger").map((s) => s.effect);
  assert.deepEqual(joined.map(receipts), [["r1"], ["r9", "r10"]]);
  assert.deepEqual(
    joined.map((t) => diagnose(t).findings.map((f) => f.code)),
    [[], ["duplicate-effect"]],
  );
  assert.throws(() => reconcile(joined, rows));
});

async function recorded(body) {
  let saved;
  const result = await observe(
    { workflow: "flow", sink: (t) => (saved = t) },
    body,
  )().then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  return { ...result, spans: saved.spans };
}
test("annotations cannot rename a span and a failing annotator is recorded", async () => {
  const { value, spans } = await recorded(async () => {
    await span(
      { name: "pay", write: true, operation: "o1" },
      () => "done",
      () => ({ id: "99", name: "other", effect: "r1" }),
    );
    return span(
      { name: "parse" },
      () => "value",
      () => {
        throw new Error("bad shape");
      },
    );
  });
  assert.equal(value, "value");
  const { id, name, effect } = spans[1];
  assert.deepEqual([id, name, effect], ["2", "pay", "r1"]);
  assert.equal(spans[2].schemaValid, false);
  assert.equal(spans[2].status, "ok");
});

test("span status separates timeouts from definite failures", async () => {
  const status = async (error) => {
    const result = await recorded(() =>
      span({ name: "send" }, () => {
        throw error;
      }),
    );
    assert.equal(result.error, error);
    return result.spans[1].status;
  };
  const coded = Object.assign(new Error("slow"), { code: "ESOCKETTIMEDOUT" });
  assert.equal(await status(coded), "timeout");
  const wrapped = new TypeError("fetch failed", { cause: slow() });
  assert.equal(await status(wrapped), "timeout");
  assert.equal(await status(rejected()), "error");
});

test("remote sink refuses weak tokens, never follows redirects and reports collector errors", async (t) => {
  const url = "https://collector.example/traces";
  assert.throws(() => remoteSink(url, "t".repeat(31)));
  const calls = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (target, init) => {
    calls.push(init);
    return new Response("", { status });
  });
  const send = remoteSink(url, token);
  await send(trace([{ name: "a" }]));
  assert.equal(calls[0].redirect, "error");
  assert.equal(calls[0].headers.authorization, "Bearer " + token);
  status = 500;
  await assert.rejects(send(trace([{ name: "a" }])));
});

test("steer never looks up after a definite failure and never accepts a retry without a receipt", () => {
  const policy = { tool: "pay", mode: "reconcile" };
  const error = rejected();
  const seen = [];
  const failing = steer((request) => {
    seen.push(request.kind ?? "write");
    throw error;
  }, policy);
  assert.throws(
    () => failing(pay),
    (e) => e === error,
  );
  assert.deepEqual(seen, ["write"]);
  let writes = 0;
  const lossy = steer((request) => {
    if (request.kind === "lookup") return { effect: null };
    if (++writes === 1) throw slow();
    return {};
  }, policy);
  assert.throws(() => lossy(pay), { code: "FAULTDECK_HOLD" });
  assert.equal(writes, 2);
});

test("an enforcing policy holds a write with no operation before it is sent", () => {
  for (const mode of ["block", "reconcile"]) {
    let sent = 0;
    const guarded = steer(() => ({ effect: "r" + ++sent }), {
      tool: "pay",
      mode,
    });
    for (const operation of [undefined, "", "  "])
      assert.throws(() => guarded({ name: "pay", write: true, operation }), {
        code: "FAULTDECK_HOLD",
      });
    assert.equal(sent, 0);
    assert.deepEqual(guarded(pay), { effect: "r1" });
  }
});

test("tool doubles honour a repeated key and report a mock the agent swallowed", async () => {
  const spec = {
    id: "c1",
    workflow: "flow",
    tool: "pay",
    fault: "none",
    expectedWrites: { o1: 1 },
  };
  const named = (r, name) => r.spans.find((s) => s.name === name);
  const twice = await simulate(spec, ({ call }) => [call(pay), call(pay)]);
  const receipts = twice.spans.filter((s) => s.write).map((s) => s.effect);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0], receipts[1]);
  assert.equal(named(twice, "effects o1").passed, true);
  const keyless = { ...pay, key: undefined };
  const double = await simulate(spec, ({ call }) => [
    call(keyless),
    call(keyless),
  ]);
  assert.equal(named(double, "effects o1").passed, false);
  const hidden = await simulate(spec, ({ call }) => {
    call(pay);
    try {
      call({ name: "rates" });
    } catch {
      return null;
    }
  });
  assert.equal(named(hidden, "fault reached").passed, true);
  assert.equal(named(hidden, "mock coverage").passed, false);
});

test("repair refuses a control without a write, an unsafe module name and two failing tools", async (t) => {
  const dir = scratch(t);
  const specs = json("examples/trial.json");
  const outcomes = json("examples/outcomes.json");
  const agent = at("examples/retrying.mjs");
  const loose = structuredClone(outcomes);
  delete loose.cases[2].effects;
  const report = await experiment(agent, specs, loose);
  assert.equal(report.coverage, false);
  assert.equal(report.verified, false);
  const odd = join(dir, "my agent.mjs");
  fs.copyFileSync(agent, odd);
  await assert.rejects(experiment(odd, specs, outcomes, join(dir, "out.mjs")));
  assert.equal(fs.existsSync(join(dir, "out.mjs")), false);
  const both = join(dir, "both.mjs");
  fs.writeFileSync(
    both,
    `export default function agent({ call, input }) {
      for (const name of ["reserve", "charge"]) {
        const request = { name, operation: input.booking, write: true };
        try { call(request); } catch { call(request); }
      }
    }`,
  );
  const two = [specs[0], { ...specs[1], tool: "charge" }];
  await assert.rejects(experiment(both, two, outcomes), /one failing write/);
});

function cli(cwd, ...args) {
  const result = spawnSync(process.execPath, [at("cli.mjs"), ...args], {
    cwd,
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout };
}
test("chaos and scope exit codes follow the documented walkthrough", (t) => {
  const dir = scratch(t);
  const scenarios = at("examples/chaos.json");
  const bad = cli(dir, "chaos", at("examples/retrying.mjs"), scenarios);
  assert.equal(bad.code, 1);
  assert.equal(parseTraces(bad.out).length, 2);
  const fixed = cli(dir, "chaos", at("examples/booking.mjs"), scenarios);
  assert.equal(fixed.code, 0);
  const exposure = (file) =>
    cli(dir, "scope", at(file), "reservations", "reserve", "duplicate-effect");
  const exposed = exposure("examples/before.jsonl");
  assert.equal(exposed.code, 0);
  assert.equal(JSON.parse(exposed.out).flagged, 1);
  assert.equal(exposure("examples/after.jsonl").code, 1);
});

test("reproduce, fixture baselines and the policy file all hold the CLI gate", (t) => {
  const dir = scratch(t);
  const save = (name, value) => {
    const file = join(dir, name);
    fs.mkdirSync(dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const baseline = trace([paid, verdict]);
  const good = { format: "faultdeck/1", baseline, expected: [] };
  const drifted = { ...good, expected: [["schema", "1"]] };
  const matched = cli(dir, "reproduce", save("good.json", good));
  assert.deepEqual([matched.code, JSON.parse(matched.out).matched], [0, true]);
  const moved = cli(dir, "reproduce", save("drift.json", drifted));
  assert.deepEqual([moved.code, JSON.parse(moved.out).matched], [1, false]);
  const big = join(dir, "big.json");
  fs.writeFileSync(big, JSON.stringify(good) + " ".repeat(16000001));
  assert.equal(cli(dir, "reproduce", big).code, 1);
  const candidate = save("candidate.jsonl", baseline);
  save(".faultdeck/regressions/c1.json", good);
  assert.equal(cli(dir, "test", candidate).code, 0);
  save(".faultdeck/regressions/c1.json", drifted);
  assert.equal(cli(dir, "test", candidate).code, 1);
  const unchecked = save("unchecked.jsonl", trace([paid]));
  assert.equal(cli(dir, "test", unchecked, unchecked).code, 0);
  save(".faultdeck/policy.json", { requireChecks: true });
  const strict = cli(dir, "test", unchecked, unchecked);
  assert.equal(strict.code, 1);
  assert.deepEqual(JSON.parse(strict.out).rows[0].issues, ["unchecked"]);
});

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
test("export never overwrites and the dashboard serves only its own files", async (t) => {
  const dir = scratch(t);
  fs.writeFileSync(join(dir, "lost.json"), "mine");
  assert.equal(cli(dir, "export", "lost").code, 1);
  assert.equal(fs.readFileSync(join(dir, "lost.json"), "utf8"), "mine");
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [at("cli.mjs"), "serve", String(port)],
    {
      cwd: dir,
    },
  );
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.once("data", resolve);
    server.once("exit", reject);
  });
  const get = async (path) =>
    (await fetch("http://127.0.0.1:" + port + path)).status;
  assert.equal(await get("/"), 200);
  assert.equal(await get("/package.json"), 404);
  assert.equal(await get("/normalize.js"), 200);
});

// The real handler and SQL against in-memory SQLite, as in connect.test.js.
function collector(tokens) {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(at("deploy/schema.sql"), "utf8"));
  const DB = {
    prepare: (sql) => ({
      bind: (...args) => ({
        first: () => db.prepare(sql).get(...args),
        all: () => ({ results: db.prepare(sql).all(...args) }),
      }),
    }),
  };
  const env = { DB, TOKENS: JSON.stringify(tokens) };
  return (init = {}, path = "/traces", authorization = "Bearer " + token) =>
    worker.fetch(
      new Request("https://collector.example" + path, {
        ...init,
        headers: { authorization },
      }),
      env,
    );
}
const post = (body) => ({ method: "POST", body: JSON.stringify(body) });
const ids = async (response) =>
  (await response.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).traceId);

test("collector accepts only an exact bearer token of 32+ characters", async () => {
  const long = "c".repeat(40);
  const send = collector({ [token]: "one", [long]: "two", short: "three" });
  const status = async (authorization) =>
    (await send({}, "/traces", authorization)).status;
  assert.equal(await status("Bearer " + token), 200);
  assert.equal(await status("Bearer short"), 401);
  assert.equal(await status("Bearer " + long.slice(0, 32)), 401);
  assert.equal(await status("Basic1 " + token), 401);
});

test("collector limits paths, methods, cursors and page size", async () => {
  const send = collector({ [token]: "one" });
  assert.equal((await send({}, "/other")).status, 404);
  assert.equal((await send({ method: "DELETE" })).status, 405);
  for (const after of ["abc", "-1", "1.5"])
    assert.equal((await send({}, "/traces?after=" + after)).status, 400);
  const names = Array.from({ length: 12 }, (_, i) => "t" + (i + 1));
  for (const traceId of names) {
    const sent = await send(post(trace([{ name: "a" }], { traceId })));
    assert.equal(sent.status, 200);
  }
  const first = await send();
  assert.deepEqual(await ids(first), names.slice(0, 10));
  const next = "/traces?after=" + first.headers.get("x-next");
  assert.deepEqual(await ids(await send({}, next)), names.slice(10));
});

test("collector enforces 128 KB on the request and on the stored record", async () => {
  const send = collector({ [token]: "one" });
  const small = trace([{ name: "a" }]);
  const padded = (traceId, size) =>
    post({ ...small, traceId, prompt: "x".repeat(size) });
  assert.equal((await send(padded("t1", 1000))).status, 200);
  assert.equal((await send(padded("t2", 130000))).status, 400);
  const spans = Array.from({ length: 6000 }, () => ({ name: "a" }));
  const many = post(trace(spans, { traceId: "t3" }));
  assert.ok(many.body.length < 128000);
  assert.equal((await send(many)).status, 400);
  assert.deepEqual(await ids(await send()), ["t1"]);
});

test("collector cursors count one tenant and reveal nothing about another", async () => {
  const other = "d".repeat(40);
  const send = collector({ [token]: "one", [other]: "two" });
  const seq = async (traceId, authorization) =>
    (
      await (
        await send(
          post(trace([{ name: "a" }], { traceId })),
          "/traces",
          authorization,
        )
      ).json()
    ).seq;
  for (const id of ["a1", "a2", "a3"]) await seq(id);
  assert.equal(await seq("b1", "Bearer " + other), 1);
  assert.equal(await seq("a4"), 4);
  assert.equal(await seq("a2"), 2);
  const page = await send({}, "/traces", "Bearer " + other);
  assert.deepEqual(await ids(page), ["b1"]);
  assert.equal(page.headers.get("x-next"), "1");
});
