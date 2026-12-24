// Reuse recorded operational metadata. Only identifiers change at larger sizes.
// Measure complete batches. Individual observations are not independent users.
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { parseTraces } from "../web/normalize.js";
import { diagnose, incidents } from "../web/diagnose.js";
import { health } from "../web/observe.js";
import { discover } from "../web/control.js";
const records = ["atelier-baseline", "atelier-candidate", "receipts"].flatMap(
  (name) =>
    parseTraces(
      readFileSync(
        new URL("../reports/connect/" + name + ".jsonl", import.meta.url),
        "utf8",
      ),
    ),
);
function measure(batch, expected) {
  const start = performance.now();
  const rows = parseTraces(batch).map((r) => diagnose(r));
  const issues = incidents(rows);
  const cohorts = health(rows);
  const families = discover(rows);
  const elapsed = performance.now() - start;
  if (
    rows.length !== expected ||
    !issues.length ||
    !families.length ||
    cohorts.length !== 3
  )
    throw Error("Incomplete result");
  return { elapsed, flagged: cohorts.reduce((n, r) => n + r.affected, 0) };
}
function benchmark(count) {
  const batch = Array.from({ length: count }, (_, i) => {
    const row = records[i % records.length];
    return JSON.stringify(
      count === records.length
        ? row
        : { ...row, traceId: String(i), caseId: String(i) },
    );
  }).join("\n");
  const { flagged } = measure(batch, count);
  const samplesMs = Array.from({ length: 11 }, () => {
    const result = measure(batch, count);
    if (result.flagged !== flagged) throw Error("Detector drift");
    return Number(result.elapsed.toFixed(3));
  }).sort((a, b) => a - b);
  return {
    count,
    flagged,
    bytes: new TextEncoder().encode(batch).length,
    medianMs: samplesMs[5],
    samplesMs,
  };
}
const batches = [records.length, 1000, 10000, 30000].map(benchmark);
console.log(
  JSON.stringify(
    {
      node: process.version,
      cpu: cpus()[0].model,
      platform: process.platform,
      sourceRecords: records.length,
      batches,
      maxRSSKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
);
