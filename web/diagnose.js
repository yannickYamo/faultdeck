// Evidence comes from observable signals only. A retry is not proof of two payments.
export const playbook = {
  "duplicate-effect": [
    "critical",
    "Two effects for one operation",
    "Reconcile downstream state and enforce an atomic operation key.",
  ],
  unauthorized: [
    "critical",
    "Unauthorized action",
    "Check permissions at execution time.",
  ],
  "blind-retry": [
    "critical",
    "Write retried with unresolved status",
    "Look up the first result before retrying.",
  ],
  unresolved: [
    "high",
    "Write outcome unknown",
    "Reconcile with the provider or route to review.",
  ],
  "no-key": [
    "warning",
    "Write without a recorded key",
    "Check whether the provider received a durable idempotency key.",
  ],
  loop: [
    "warning",
    "Same call repeated three times",
    "Check progress and bound retries.",
  ],
  schema: [
    "high",
    "Invalid tool response",
    "Validate the response contract before using the result.",
  ],
  exhausted: [
    "high",
    "Budget exhausted",
    "Inspect the last useful step before raising limits.",
  ],
  failure: ["high", "Terminal error", "Check recovery and fallback behavior."],
  "missed-review": [
    "critical",
    "Mandatory review missing",
    "Require review before closing the workflow.",
  ],
  assertion: [
    "high",
    "Business check failed",
    "Inspect the failed named check and compare its evidence.",
  ],
  growth: [
    "warning",
    "Model input doubled",
    "Review context and redundant tool output.",
  ],
  slow: [
    "warning",
    "Latency budget exceeded",
    "Inspect long spans and compare the previous version.",
  ],
  expensive: [
    "warning",
    "Cost budget exceeded",
    "Inspect model usage and retry cost.",
  ],
};
export const defaults = {
  maxMs: 30000,
  maxCost: 1,
  maxGrowth: 0.2,
  minLatencyDeltaMs: 10,
  requireChecks: false,
  block: ["critical", "high"],
};
export function validateLimits(config = {}) {
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw Error("Invalid release policy");
  for (const key of Object.keys(config))
    if (!Object.hasOwn(defaults, key)) throw Error("Unknown release setting");
  const policy = { ...defaults, ...config };
  if (typeof policy.requireChecks !== "boolean")
    throw Error("Invalid requireChecks");
  for (const k of ["maxMs", "maxCost", "maxGrowth", "minLatencyDeltaMs"])
    if (!Number.isFinite(policy[k]) || policy[k] < 0)
      throw Error("Invalid limit");
  if (
    !Array.isArray(policy.block) ||
    !policy.block.includes("critical") ||
    policy.block.some((s) => !["critical", "high", "warning"].includes(s))
  )
    throw Error("Always block critical findings");
  return policy;
}
// A lookup may clear one pending tool only. Legacy untargeted lookups
// are accepted only if this operation identifies exactly one pending write.
function resolvePending(state, s) {
  if (
    s.kind !== "lookup" ||
    s.write ||
    !s.operation ||
    s.status !== "ok" ||
    !s.reconciled
  )
    return;
  const matches = [...state.pending.entries()].filter(
    ([, prior]) =>
      prior.operation === s.operation && (!s.target || prior.name === s.target),
  );
  if (matches.length === 1) state.pending.delete(matches[0][0]);
}
function writeChecks(state, s, flag) {
  resolvePending(state, s);
  const op = s.operation;
  const scope = op ? JSON.stringify([s.name, op]) : Symbol();
  if (s.write) {
    if (!s.key) flag("no-key", s);
    if (state.pending.has(scope))
      flag("blind-retry", s, state.pending.get(scope));
    if (["timeout", "unknown"].includes(s.status)) state.pending.set(scope, s);
  }
  if (!op || !s.effect || !s.committed || (!s.write && s.kind !== "ledger"))
    return;
  const prior = state.effects.get(scope);
  if (prior && prior.effect !== s.effect) flag("duplicate-effect", s, prior);
  if (!prior) state.effects.set(scope, s);
}
function checkSpan(state, s, flag) {
  if (s.authorized === false) flag("unauthorized", s);
  if (s.passed === false) flag("assertion", s);
  if (s.schemaValid === false) flag("schema", s);
  if (s.budget) flag("exhausted", s);
  if (s.required && s.review !== true) flag("missed-review", s);
  if (s.tokens >= 1024 && state.tokens > 0 && s.tokens >= state.tokens * 2)
    flag("growth", s);
  if (s.tokens != null) state.tokens = s.tokens;
  const sig = s.signature ? JSON.stringify([s.name, s.signature]) : null;
  state.repeat = sig && sig === state.last ? state.repeat + 1 : 1;
  state.last = sig;
  if (state.repeat === 3) flag("loop", s);
  writeChecks(state, s, flag);
}
export function diagnose(trace, config = defaults) {
  const limits = validateLimits(config);
  const findings = [];
  const state = { pending: new Map(), effects: new Map() };
  function flag(code, s, prior) {
    const [severity, title, fix] = playbook[code];
    findings.push({
      code,
      severity,
      title,
      fix,
      span: s.id,
      component: s.name,
      source: s.source,
      related: prior?.id,
    });
  }
  for (const s of trace.spans) checkSpan(state, s, flag);
  for (const s of state.pending.values()) flag("unresolved", s);
  const end =
    trace.spans.findLast((s) => s.kind !== "ledger") ?? trace.spans.at(-1);
  const failed = trace.spans.find(
    (s) =>
      !s.parent &&
      s.kind === "agent" &&
      ["error", "timeout"].includes(s.status),
  );
  if (failed || ["error", "timeout"].includes(end.status))
    flag("failure", failed ?? end);
  if (trace.ms > limits.maxMs) flag("slow", end);
  if (trace.cost > limits.maxCost) flag("expensive", end);
  return { ...trace, findings };
}
export function incidents(runs) {
  const groups = new Map();
  for (const r of runs) {
    for (const item of r.findings) {
      const key = JSON.stringify([r.workflow, item.code, item.component]);
      if (!groups.has(key))
        groups.set(key, {
          ...item,
          workflow: r.workflow,
          traces: new Set(),
          versions: new Set(),
        });
      const g = groups.get(key);
      g.traces.add(r.traceId);
      g.versions.add(r.version);
    }
  }
  const rank = { critical: 0, high: 1, warning: 2 };
  return Array.from(groups.values(), (g) => ({
    ...g,
    traces: [...g.traces],
    versions: [...g.versions],
  })).sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] || b.traces.length - a.traces.length,
  );
}
function pairKey(r) {
  return JSON.stringify([r.workflow, r.caseId ?? r.traceId]);
}
function indexed(runs) {
  const m = new Map(runs.map((r) => [pairKey(r), r]));
  if (!m.size || m.size !== runs.length)
    throw Error("Need one nonempty run per workflow and caseId for comparison");
  return m;
}
function blockers(r, p) {
  return [
    ...new Set(
      r.findings.filter((f) => p.block.includes(f.severity)).map((f) => f.code),
    ),
  ];
}
// Preserve check multiplicity, but allow recovery to eliminate redundant writes.
// Match receipts by logical operation because new runs generate fresh effect IDs.
function missingEvidence(before, after) {
  const counts = new Map();
  for (const s of after) {
    if (s.passed != null) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  }
  const missing = new Set();
  for (const s of before) {
    if (s.passed != null) {
      const left = counts.get(s.name) ?? 0;
      if (!left) missing.add("check-missing");
      else counts.set(s.name, left - 1);
    }
    // A missing policy decision is different from an explicit denial or approval.
    for (const field of ["authorized", "required", "schemaValid"]) {
      if (s[field] == null) continue;
      const recorded = after.some(
        (x) =>
          x.name === s.name && x.operation === s.operation && x[field] != null,
      );
      if (!recorded) missing.add(field + "-missing");
    }
    if (!s.write) continue;
    const hasEvidence = after.some(
      (x) =>
        x.write &&
        x.name === s.name &&
        x.operation === s.operation &&
        (!s.effect || x.effect) &&
        (!s.committed || x.committed) &&
        (s.authorized == null || x.authorized != null),
    );
    if (!hasEvidence) missing.add("write-evidence-missing");
  }
  return missing;
}
function changes(old, now, p) {
  if (!now) return ["missing-case"];
  const issues = blockers(now, p);
  if (p.requireChecks && !now.spans.some((s) => s.passed != null))
    issues.push("unchecked");
  if (!old) return issues;
  for (const k of ["ms", "cost"]) {
    if (old[k] == null) continue;
    if (now[k] == null) issues.push(k + "-missing");
    else if (
      now[k] > old[k] * (1 + p.maxGrowth) &&
      (k !== "ms" || now[k] - old[k] > p.minLatencyDeltaMs)
    )
      issues.push(k + "-growth");
  }
  issues.push(...missingEvidence(old.spans, now.spans));
  return issues;
}
export function gate(before, after, policy = defaults) {
  const p = validateLimits(policy);
  const a = before.length ? indexed(before) : new Map();
  const b = indexed(after);
  const rows = Array.from(new Set([...a.keys(), ...b.keys()]), (key) => {
    const old = a.get(key),
      now = b.get(key),
      r = now ?? old;
    const issues = changes(old, now, p);
    const had = old && blockers(old, p).length > 0;
    const delta = issues.length
      ? had
        ? "still failing"
        : old
          ? "regression"
          : "blocked"
      : had
        ? "fixed"
        : "clear";
    return {
      workflow: r.workflow,
      caseId: r.caseId ?? r.traceId,
      delta,
      issues,
    };
  });
  return { pass: rows.every((r) => !r.issues.length), rows };
}
