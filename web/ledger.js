import { normalizeRun, ensure } from "./normalize.js";
// Snapshot rows are supplied by the provider-side reader. Require complete
// coverage, including explicit empty arrays. Never infer absence from a gap.
const ledgerIdentity = (traceId, tool, operation) =>
  JSON.stringify([traceId, tool, operation]);
function indexLedger(rows) {
  ensure(Array.isArray(rows) && rows.length, "Expected provider snapshot rows");
  const ledger = new Map();
  for (const { traceId, tool, operation, effects } of rows) {
    const key = ledgerIdentity(traceId, tool, operation);
    ensure(
      [traceId, tool, operation].every(
        (s) => typeof s === "string" && s.trim(),
      ) && Array.isArray(effects),
      "Invalid ledger row",
    );
    ensure(!ledger.has(key), "Duplicate ledger scope");
    ensure(
      effects.every((s) => typeof s === "string" && s.trim()),
      "Invalid effect",
    );
    ledger.set(key, new Set(effects));
  }
  return ledger;
}
function attach(raw, ledger) {
  const trace = normalizeRun(raw);
  const groups = new Map();
  for (const s of trace.spans) {
    ensure(
      s.kind !== "ledger",
      "Supply original traces without prior reconciliation",
    );
    if (!s.write) continue;
    const key = ledgerIdentity(trace.traceId, s.name, s.operation);
    const receipts = ledger.get(key);
    ensure(receipts, "Missing ledger scope");
    ensure(
      !s.effect || receipts.has(s.effect),
      "Trace contradicts provider snapshot",
    );
    groups.set(key, s);
  }
  for (const [key, s] of groups) {
    for (const effect of ledger.get(key)) {
      trace.spans.push({
        id: "ledger-" + trace.spans.length,
        kind: "ledger",
        name: s.name,
        operation: s.operation,
        effect,
        committed: true,
        status: "ok",
      });
    }
    ledger.delete(key);
  }
  return normalizeRun(trace);
}
export function reconcile(traces, rows) {
  const ledger = indexLedger(rows);
  const result = traces.map((t) => attach(t, ledger));
  ensure(!ledger.size, "Unmatched ledger scope");
  return result;
}
