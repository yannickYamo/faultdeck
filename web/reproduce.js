// Replay is a pure transformation of captured metadata. No dynamic imports,
// callbacks, URLs, payment services or recorded payloads are executed.
import { ensure, normalizeRun } from "./normalize.js";
import { diagnose } from "./diagnose.js";

export const faults = [
  "timeout-before",
  "timeout-after",
  "error",
  "schema",
  "rate-limit",
  "duplicate",
  "stale",
];
export function inject(trace, tool, fault, occurrence = 1) {
  ensure(faults.includes(fault), "Unknown fault: " + faults.join(", "));
  const copy = structuredClone(trace);
  const hit = copy.spans.filter((s) => s.name === tool)[occurrence - 1];
  ensure(hit, "No such tool occurrence");
  if (["timeout-after", "timeout-before", "duplicate"].includes(fault))
    ensure(hit.write && hit.operation, "Expected an annotated write");
  if (fault.startsWith("timeout")) {
    hit.status = "timeout";
    hit.committed = fault === "timeout-after";
    if (!hit.committed) delete hit.effect;
    else hit.effect ??= "simulated:" + hit.id;
  }
  if (fault === "duplicate") {
    hit.committed = true;
    hit.effect ??= "simulated:" + hit.id;
    copy.spans.splice(copy.spans.indexOf(hit) + 1, 0, {
      ...hit,
      id: hit.id + "-copy",
      effect: hit.effect + "-copy",
    });
  }
  if (fault === "schema") hit.schemaValid = false;
  if (["rate-limit", "error", "stale"].includes(fault)) {
    hit.code = fault;
    hit.status = "error";
  }
  return normalizeRun(copy);
}
export function fixture(run) {
  return {
    format: "faultdeck/1",
    baseline: normalizeRun(run),
    expected: run.findings.map((f) => [f.code, f.span]),
  };
}
export function reproduce(input) {
  ensure(
    input.format === "faultdeck/1" && Array.isArray(input.expected),
    "Expected a Faultdeck regression fixture",
  );
  const run = diagnose(normalizeRun(input.baseline));
  const observed = run.findings.map((f) => [f.code, f.span]);
  return {
    matched: JSON.stringify(observed) === JSON.stringify(input.expected),
    observed,
    run,
  };
}
