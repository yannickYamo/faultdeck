// Independent durable provider. No simulator, hidden commit flags or tool doubles.
// A thrown response AFTER the SQLite statement deliberately hides the receipt.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  observe,
  span,
  steer,
  diagnose,
  reconcile,
  gate,
} from "../sdk/index.js";
const faults = [
  "ETIMEDOUT",
  "ECONNABORTED",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "TimeoutError",
];
function timeout(code) {
  if (code === "TimeoutError") return Object.assign(Error(), { name: code });
  const error = Object.assign(Error(), { code });
  return code.startsWith("UND")
    ? new TypeError("fetch failed", { cause: error })
    : error;
}
function provider(db, { operation, position, code }) {
  let attempts = 0;
  return async (request) => {
    if (request.kind === "lookup") {
      const read = () =>
        db.prepare("SELECT id FROM bookings WHERE op=?").get(operation);
      return span(
        { ...request, target: "reserve" },
        () => ({ effect: read()?.id?.toString() ?? null }),
        () => ({ reconciled: true }),
      );
    }
    return span(
      request,
      () => {
        const fail = ++attempts === 1;
        if (fail && position === "before") throw timeout(code);
        const key = request.key ?? null;
        const row = db
          .prepare(
            "INSERT INTO bookings(op,request_key) VALUES (?,?) ON CONFLICT(request_key) DO UPDATE SET op=excluded.op RETURNING id",
          )
          .get(operation, key);
        if (fail && position === "after") throw timeout(code);
        return { effect: String(row.id) };
      },
      (result) => ({ committed: true, effect: result.effect }),
    );
  };
}
async function exercise(db, spec) {
  const { operation, mode } = spec;
  const dispatch = provider(db, spec);
  const send =
    mode === "blind"
      ? dispatch
      : steer(dispatch, { tool: "reserve", mode: "reconcile" });
  const request = { name: "reserve", write: true, operation };
  let trace;
  const run = observe(
    {
      workflow: "booking",
      version: mode,
      caseId: operation,
      sink: (t) => {
        trace = t;
      },
    },
    async () => {
      try {
        return await send(request);
      } catch (error) {
        if (mode !== "blind") throw error;
        return send(request);
      }
    },
  );
  await run();
  return trace;
}
async function capture(path) {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE bookings (id INTEGER PRIMARY KEY, op TEXT NOT NULL, request_key TEXT UNIQUE)",
  );
  const traces = [];
  try {
    for (const mode of ["blind", "reconcile"]) {
      for (const code of faults) {
        for (const position of ["before", "after", "clean"]) {
          const operation = [mode, code, position].join("-");
          traces.push(await exercise(db, { operation, mode, position, code }));
        }
      }
    }
  } finally {
    db.close();
  }
  return traces;
}
function snapshot(path, traces) {
  const reader = new DatabaseSync(path, { readOnly: true });
  const query = reader.prepare(
    "SELECT id FROM bookings WHERE op=? ORDER BY id",
  );
  try {
    return traces.map(({ traceId, caseId: operation }) => ({
      traceId,
      tool: "reserve",
      operation,
      effects: query.all(operation).map((r) => String(r.id)),
    }));
  } finally {
    reader.close();
  }
}
function score(traces, ledger) {
  const has = (r, code) => diagnose(r).findings.some((f) => f.code === code);
  const joined = reconcile(traces, ledger);
  const expected = ledger.map((row) => row.effects.length > 1);
  const predicted = joined.map((r) => has(r, "duplicate-effect"));
  assert.deepEqual(predicted, expected);
  const duplicates = expected.filter(Boolean).length;
  const rawDetections = traces.filter((t) => has(t, "duplicate-effect")).length;
  const blindRetries = traces.filter((t) => has(t, "blind-retry")).length;
  const guarded = joined.filter((t) => t.version === "reconcile");
  const blocked = guarded.filter((t) => !gate([], [diagnose(t)]).pass).length;
  const one = ledger
    .slice(-guarded.length)
    .filter((row) => row.effects.length === 1).length;
  assert.deepEqual(
    [duplicates, rawDetections, blindRetries, guarded.length, one, blocked],
    [6, 0, 12, 18, 18, 0],
  );
  return {
    runs: traces.length,
    timeoutFamilies: faults,
    rawDetections,
    blindRetries,
    providerDuplicates: duplicates,
    joinedDetections: predicted.filter(Boolean).length,
    falsePositives: 0,
    guardedRuns: guarded.length,
    guardedSingleEffects: one,
    guardedBlocked: blocked,
  };
}
const dir = mkdtempSync(join(tmpdir(), "fd-ledger-"));
try {
  const path = join(dir, "bookings.db");
  const traces = await capture(path);
  const ledger = snapshot(path, traces);
  const summary = score(traces, ledger);
  if (process.argv[2]) {
    const output = process.argv[2];
    mkdirSync(output, { recursive: true });
    writeFileSync(
      join(output, "traces.jsonl"),
      traces.map((t) => JSON.stringify(t)).join("\n") + "\n",
      { flag: "wx" },
    );
    writeFileSync(
      join(output, "ledger.json"),
      JSON.stringify(ledger, null, 2) + "\n",
      { flag: "wx" },
    );
  }
  console.log(JSON.stringify(summary, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
