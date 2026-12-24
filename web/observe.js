// Keep denominators explicit. Missing telemetry must never become zero cost or success.
function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = (p) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}
function groupsBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return [...groups.values()];
}
function workflowStats(rows) {
  const [first] = rows;
  const checked = rows.filter((r) => r.spans.some((s) => s.passed != null));
  const billed = rows.filter((r) => r.cost != null);
  const writes = rows.flatMap((r) => r.spans.filter((s) => s.write));
  return {
    workflow: first.workflow,
    version: first.version,
    runs: rows.length,
    affected: rows.filter((r) => r.findings.length).length,
    checked: checked.length,
    checksPassed: checked.filter(
      (r) => !r.spans.some((s) => s.passed === false),
    ).length,
    writes: writes.length,
    confirmed: writes.filter((s) => s.committed && s.effect).length,
    latencyMs: distribution(rows.map((r) => r.ms)),
    billed: billed.length,
    cost: billed.length ? billed.reduce((sum, r) => sum + r.cost, 0) : null,
  };
}
function componentStats(rows) {
  const [s] = rows;
  const errors = rows.filter((x) => ["error", "timeout"].includes(x.status));
  return {
    name: s.name,
    kind: s.kind,
    calls: rows.length,
    errors: errors.length,
    unknown: rows.filter((x) => x.status === "unknown").length,
    latencyMs: distribution(rows.map((x) => x.ms)),
  };
}
export function health(runs) {
  const groups = groupsBy(runs, (r) => JSON.stringify([r.workflow, r.version]));
  return groups.map((rows) => ({
    ...workflowStats(rows),
    components: groupsBy(
      rows.flatMap((r) => r.spans),
      (s) => JSON.stringify([s.kind, s.name]),
    )
      .map(componentStats)
      .sort(
        (a, b) =>
          b.errors - a.errors ||
          (b.latencyMs.p95 ?? 0) - (a.latencyMs.p95 ?? 0),
      ),
  }));
}
// Historical reach only. Match on information available before the component runs.
// Outcome labels are used for scoring the trigger, never for selecting its targets.
export function previewScope(runs, workflow, component, code) {
  const matches = [];
  let observed = 0;
  for (const run of runs) {
    if (run.workflow !== workflow) continue;
    observed++;
    if (!run.spans.some((s) => s.name === component)) continue;
    const flagged = run.findings.some(
      (f) => f.code === code && f.component === component,
    );
    matches.push({ traceId: run.traceId, version: run.version, flagged });
  }
  return {
    workflow,
    component,
    code,
    observed,
    reached: matches.length,
    flagged: matches.filter((r) => r.flagged).length,
    matches,
  };
}
