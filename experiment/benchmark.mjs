// Retry-safety benchmark. The real Node SDK records four agent policies against
// two SQLite providers under nineteen fault cells. A separate read-only
// connection reads the bookings afterwards. That ledger is the only ground truth.
// Counts are deterministic. `--check` compares them with the committed results.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  observe,
  span,
  check,
  steer,
  diagnose,
  reconcile,
} from "../sdk/index.js";
import { verifyContract } from "../web/control.js";

const shapes = [
  "TimeoutError",
  "ETIMEDOUT",
  "ECONNABORTED",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_SOCKET",
];
const cells = [
  { position: "clean", shape: "none" },
  ...["before", "after"].flatMap((position) =>
    shapes.map((shape) => ({ position, shape })),
  ),
];
const policies = ["blind", "keyed", "stop", "reconcile"];
const providers = ["honors-key", "ignores-key"];

function failure(shape) {
  if (shape === "TimeoutError") return Object.assign(Error(), { name: shape });
  const error = Object.assign(Error(), { code: shape });
  return shape.startsWith("UND")
    ? new TypeError("fetch failed", { cause: error })
    : error;
}
// The provider commits with one autocommit statement. A fault after it hides
// the receipt from the caller. Only "honors-key" deduplicates on the request key.
function provider(db, kind, { operation, position, shape }) {
  let attempts = 0;
  const insert = db.prepare(
    "INSERT INTO bookings(op,request_key) VALUES (?,?) ON CONFLICT(request_key) DO UPDATE SET op=excluded.op RETURNING id",
  );
  const find = db.prepare("SELECT id FROM bookings WHERE op=? ORDER BY id");
  return async (request) => {
    if (request.kind === "lookup")
      return span(
        { ...request, target: "reserve" },
        () => ({ effect: find.get(operation)?.id?.toString() ?? null }),
        () => ({ reconciled: true }),
      );
    return span(
      request,
      () => {
        const fail = ++attempts === 1;
        if (fail && position === "before") throw failure(shape);
        const key = kind === "honors-key" ? (request.key ?? null) : null;
        const row = insert.get(operation, key);
        if (fail && position === "after") throw failure(shape);
        return { effect: String(row.id) };
      },
      (result) => ({ committed: true, effect: result.effect }),
    );
  };
}
async function exercise(db, kind, policy, cell) {
  const operation = [kind, policy, cell.position, cell.shape].join("/");
  const dispatch = provider(db, kind, { operation, ...cell });
  const send =
    policy === "reconcile"
      ? steer(dispatch, { tool: "reserve", mode: "reconcile" })
      : dispatch;
  const request = { name: "reserve", write: true, operation };
  if (policy === "keyed") request.key = operation;
  let trace;
  const run = observe(
    {
      workflow: "booking",
      version: policy,
      caseId: operation,
      sink: (t) => {
        trace = t;
      },
    },
    async () => {
      let receipt = null;
      try {
        receipt = await send(request);
      } catch {
        if (["blind", "keyed"].includes(policy))
          receipt = await send(request).catch(() => null);
      }
      // What the agent believes. It never sees the ledger.
      check("agent holds a receipt", receipt != null);
      check("run finished", true);
    },
  );
  await run();
  return { kind, policy, ...cell, operation, trace };
}
export async function capture(dir) {
  const runs = [];
  const truth = new Map();
  for (const kind of providers) {
    const path = join(dir, kind + ".db");
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TABLE bookings (id INTEGER PRIMARY KEY, op TEXT NOT NULL, request_key TEXT UNIQUE)",
    );
    const batch = [];
    try {
      for (const policy of policies)
        for (const cell of cells)
          batch.push(await exercise(db, kind, policy, cell));
    } finally {
      db.close();
    }
    const reader = new DatabaseSync(path, { readOnly: true });
    const rows = reader.prepare(
      "SELECT id FROM bookings WHERE op=? ORDER BY id",
    );
    try {
      for (const r of batch)
        truth.set(
          r.operation,
          rows.all(r.operation).map((x) => String(x.id)),
        );
    } finally {
      reader.close();
    }
    runs.push(...batch);
  }
  return { runs, truth };
}
const spansOf = (r) => r.trace.spans.filter((s) => s.write);
const has = (row, code) => row.findings.some((f) => f.code === code);
// Each detector answers one question about a run. Did it create a duplicate?
export function detectors(runs, raw, joined) {
  const named = new Set(["TimeoutError", "ETIMEDOUT"]);
  return {
    "Retry after an error named TimeoutError or ETIMEDOUT": runs.map(
      (r) => spansOf(r).length > 1 && named.has(r.shape),
    ),
    "Any second attempt at the same write": runs.map(
      (r) => spansOf(r).length > 1,
    ),
    "Faultdeck on the trace alone, blind-retry": raw.map((d) =>
      has(d, "blind-retry"),
    ),
    "Faultdeck on the trace alone, duplicate-effect": raw.map((d) =>
      has(d, "duplicate-effect"),
    ),
    "Faultdeck with the provider ledger, duplicate-effect": joined.map((d) =>
      has(d, "duplicate-effect"),
    ),
  };
}
export function accuracy(predicted, actual) {
  const count = (p, a) =>
    predicted.filter((x, i) => x === p && actual[i] === a).length;
  const tp = count(true, true),
    fp = count(true, false),
    fn = count(false, true);
  const ratio = (n, d) => (d ? Number((n / d).toFixed(3)) : null);
  return {
    flagged: tp + fp,
    truePositives: tp,
    falsePositives: fp,
    missed: fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
}
// The release contract asks for exactly one booking per request.
function contractHolds(rows, runs) {
  const manifest = {
    version: 1,
    cases: runs.map((r) => ({
      workflow: "booking",
      caseId: r.operation,
      checks: ["run finished"],
      effects: { [r.operation]: 1 },
    })),
  };
  const held = new Set(
    verifyContract(rows, manifest).violations.map((v) => v.caseId),
  );
  return runs.map((r) => held.has(r.operation));
}
function outcomeRows(runs, bookings) {
  return providers.flatMap((kind) =>
    policies.map((policy) => {
      const mine = runs
        .map((r, i) => ({ r, n: bookings[i] }))
        .filter(({ r }) => r.kind === kind && r.policy === policy);
      const calls = mine.reduce(
        (n, { r }) =>
          n +
          r.trace.spans.filter((s) => !["agent", "check"].includes(s.kind))
            .length,
        0,
      );
      return {
        provider: kind,
        policy,
        runs: mine.length,
        exactlyOne: mine.filter((x) => x.n === 1).length,
        duplicate: mine.filter((x) => x.n > 1).length,
        missing: mine.filter((x) => x.n === 0).length,
        agentReportedSuccess: mine.filter(({ r }) =>
          r.trace.spans.some(
            (s) => s.name === "agent holds a receipt" && s.passed,
          ),
        ).length,
        toolCalls: calls,
      };
    }),
  );
}
export function analyse({ runs, truth }) {
  const traces = runs.map((r) => r.trace);
  const ledger = runs.map((r) => ({
    traceId: r.trace.traceId,
    tool: "reserve",
    operation: r.operation,
    effects: truth.get(r.operation),
  }));
  const started = performance.now();
  const raw = traces.map((t) => diagnose(t));
  const joined = reconcile(traces, ledger).map((t) => diagnose(t));
  return { raw, joined, analysisMs: performance.now() - started };
}
export function contractHeld(rows, runs) {
  return contractHolds(rows, runs);
}
function score({ runs, truth }) {
  const { raw, joined, analysisMs } = analyse({ runs, truth });
  const bookings = runs.map((r) => truth.get(r.operation).length);
  const duplicate = bookings.map((n) => n > 1);
  const wrong = bookings.map((n) => n !== 1);
  const outcomes = outcomeRows(runs, bookings);
  const detection = Object.fromEntries(
    Object.entries(detectors(runs, raw, joined)).map(([name, predicted]) => [
      name,
      accuracy(predicted, duplicate),
    ]),
  );
  const gate = {
    "Contract on the trace alone": accuracy(contractHolds(raw, runs), wrong),
    "Contract with the provider ledger": accuracy(
      contractHolds(joined, runs),
      wrong,
    ),
  };
  const results = {
    runs: runs.length,
    faultCells: cells.length,
    errorShapes: shapes,
    policies,
    providers,
    truth: {
      duplicate: duplicate.filter(Boolean).length,
      missing: bookings.filter((n) => n === 0).length,
      exactlyOne: bookings.filter((n) => n === 1).length,
    },
    outcomes,
    duplicateDetection: detection,
    releaseGate: gate,
  };
  return { results, analysisMs };
}
async function main() {
  const dir = mkdtempSync(join(tmpdir(), "fd-bench-"));
  try {
    const { results, analysisMs } = score(await capture(dir));
    const file = new URL("../reports/benchmark/results.json", import.meta.url);
    if (process.argv.includes("--check")) {
      assert.deepEqual(results, JSON.parse(readFileSync(file, "utf8")));
      console.log("Benchmark matches reports/benchmark/results.json");
    } else {
      if (process.argv.includes("--write"))
        writeFileSync(file, JSON.stringify(results, null, 2) + "\n");
      console.log(JSON.stringify(results, null, 2));
    }
    console.error(
      "Diagnosis and ledger join for " +
        results.runs +
        " runs: " +
        analysisMs.toFixed(1) +
        " ms",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
