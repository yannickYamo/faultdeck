import { site } from "./site.js";
import { ensure, normalizeRun } from "../web/normalize.js";
import { diagnose } from "../web/diagnose.js";
// Tool doubles model a durable downstream receipt. This is dependency injection,
// not process isolation. Supply only trusted application code with no live clients.
function write(state, meta, fail) {
  ensure(meta.operation, "A simulated write needs an operation");
  const id = meta.key
    ? JSON.stringify([meta.name, meta.operation, meta.key])
    : null;
  const receipt = state.receipts.get(id) ?? "effect-" + state.events.length;
  if (id) state.receipts.set(id, receipt);
  state.paid.set(meta.operation, receipt);
  Object.assign(meta, { effect: receipt, committed: true });
  if (fail === "timeout-after") raise(meta, "timeout");
  return { effect: receipt };
}
function raise(meta, code) {
  meta.code = code;
  meta.status = code === "timeout" ? "timeout" : "error";
  throw Object.assign(new Error(code), { code });
}
function invoke(state, request) {
  const meta = {
    ...request,
    committed: undefined,
    effect: undefined,
    reconciled: undefined,
    passed: undefined,
    status: "ok",
    id: String(state.events.length + 1),
  };
  state.events.push(meta);
  const hit = meta.name === state.tool && ++state.calls === state.index;
  const fail = hit ? state.fault : null;
  // A matched tool is insufficient if the double cannot deliver this fault.
  if (hit)
    state.triggered = !(
      (meta.write || meta.kind === "lookup") &&
      ["schema", "stale"].includes(fail)
    );
  if (fail === "timeout-before") raise(meta, "timeout");
  if (fail === "error" || fail === "rate-limit") raise(meta, fail);
  if (meta.write) return write(state, meta, fail);
  if (meta.kind === "lookup") {
    if (fail === "timeout-after") raise(meta, "timeout");
    meta.reconciled = true;
    return { effect: state.paid.get(meta.operation) ?? null };
  }
  if (!Object.hasOwn(state.responses, meta.name)) {
    state.missing = true;
    raise(meta, "missing-mock");
  }
  const result = structuredClone(state.responses[meta.name]);
  if (fail === "timeout-after") raise(meta, "timeout");
  if (fail === "schema") return null;
  if (fail === "stale") return { stale: true };
  return result;
}
function makeState(spec) {
  const { tool, fault, index = 1, responses = {} } = spec;
  ensure(
    [
      "none",
      "timeout-before",
      "timeout-after",
      "error",
      "rate-limit",
      "schema",
      "stale",
    ].includes(fault),
    "Unsupported simulation",
  );
  return {
    tool,
    fault,
    index,
    responses,
    paid: new Map(),
    receipts: new Map(),
    events: [],
    calls: 0,
    triggered: false,
  };
}
function verify(state, spec) {
  const required = spec.expectedWrites ?? {};
  const check = (name, passed) =>
    state.events.push({
      id: String(state.events.length + 1),
      kind: "check",
      name,
      passed,
    });
  check("fault reached", state.triggered);
  check("mock coverage", !state.missing);
  for (const [op, count] of Object.entries(required)) {
    const effects = state.events
      .filter((e) => e.operation === op && e.committed)
      .map((e) => e.effect);
    check("effects " + op, new Set(effects).size === count);
  }
}
export async function simulate(spec, agent) {
  const state = makeState(spec);
  try {
    await agent({
      call: (request) => invoke(state, { ...request, source: site() }),
      input: structuredClone(spec.input),
    });
  } catch {
    state.events.push({
      id: String(state.events.length + 1),
      kind: "agent",
      name: "uncaught",
      status: "error",
    });
  }
  verify(state, spec);
  const trace = normalizeRun({
    workflow: spec.workflow,
    caseId: spec.id,
    traceId: spec.id,
    spans: state.events,
  });
  return diagnose(trace);
}
