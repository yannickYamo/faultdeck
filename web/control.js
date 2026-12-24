import { ensure } from "./normalize.js";

// Keep inferred paths separate from stable contract identifiers. A new lookup
// after a correction should be visible as a variant of the same write intent.
export function discover(rows) {
  const families = new Map();
  for (const r of rows) {
    const calls = r.spans.filter(
      (s) => !["agent", "check", "model"].includes(s.kind) && s.passed == null,
    );
    const anchor = calls.find((s) => s.write) ?? calls[0] ?? r.spans[0];
    const label = (anchor.write ? "write" : "entry") + " · " + anchor.name;
    if (!families.has(label))
      families.set(label, { label, runs: 0, flagged: 0, paths: new Map() });
    const f = families.get(label);
    f.runs++;
    if (r.findings?.length) f.flagged++;
    const path = JSON.stringify(calls.map((s) => s.name));
    f.paths.set(path, (f.paths.get(path) ?? 0) + 1);
  }
  return [...families.values()]
    .map((f) => ({
      ...f,
      paths: [...f.paths].map(([path, count]) => ({
        steps: JSON.parse(path),
        count,
      })),
    }))
    .sort((a, b) => b.flagged - a.flagged);
}
function identity(r) {
  return JSON.stringify([r.workflow, r.caseId]);
}
function validName(s) {
  return typeof s === "string" && s.trim().length > 0;
}
function outcomeIssues(row, spec) {
  const issues = [];
  for (const name of spec.checks) {
    const checks = row.spans.filter(
      (s) => s.kind === "check" && s.name === name,
    );
    if (!checks.length || checks.some((c) => c.passed !== true))
      issues.push("check: " + name);
  }
  if (spec.effects) {
    const receipts = new Map(
      Object.keys(spec.effects).map((k) => [k, new Set()]),
    );
    for (const s of row.spans.filter((s) => s.write || s.kind === "ledger")) {
      if (!receipts.has(s.operation))
        issues.push("unexpected write: " + s.name);
      else if (s.committed === true && s.effect)
        receipts.get(s.operation).add(JSON.stringify([s.name, s.effect]));
      else if (
        s.committed !== false &&
        !["timeout", "unknown"].includes(s.status)
      )
        issues.push("missing receipt: " + s.name);
    }
    for (const [key, ids] of receipts)
      if (ids.size !== spec.effects[key]) issues.push("effects: " + key);
  }
  return issues;
}
function validateCase(spec) {
  const { workflow, caseId, checks, effects } = spec;
  ensure(
    validName(workflow) &&
      validName(caseId) &&
      Array.isArray(checks) &&
      checks.length &&
      checks.every(validName),
    "Every case needs a workflow, caseId and named checks",
  );
  ensure(
    Object.keys(spec).every((k) =>
      ["workflow", "caseId", "checks", "effects"].includes(k),
    ),
    "Unknown contract field",
  );
  if (effects !== undefined)
    ensure(
      effects &&
        typeof effects === "object" &&
        !Array.isArray(effects) &&
        Object.values(effects).every((n) => Number.isSafeInteger(n) && n >= 0),
      "Invalid effect counts",
    );
  return spec;
}
// The manifest is reviewed independently of both batches. Omitting a case
// from both baseline and candidate must never turn the gate green.
export function verifyContract(rows, manifest) {
  ensure(
    manifest?.version === 1 &&
      Array.isArray(manifest.cases) &&
      manifest.cases.length,
    "Need a version 1 contract with cases",
  );
  const actual = new Map(rows.map((r) => [identity(r), r]));
  ensure(actual.size === rows.length, "Duplicate outcome case");
  const expected = new Set();
  const violations = [];
  for (const spec of manifest.cases) {
    const { workflow, caseId } = validateCase(spec);
    const id = identity(spec);
    ensure(!expected.has(id), "Repeated contract case");
    expected.add(id);
    const row = actual.get(id);
    const issues = row ? outcomeIssues(row, spec) : ["missing case"];
    if (issues.length) violations.push({ workflow, caseId, issues });
  }
  for (const [id, r] of actual)
    if (!expected.has(id))
      violations.push({
        workflow: r.workflow,
        caseId: r.caseId,
        issues: ["undeclared case"],
      });
  return { pass: !violations.length, expected: expected.size, violations };
}
