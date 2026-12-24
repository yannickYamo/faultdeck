import { isUnresolved } from "./timeout.js";
// One instance per task. The tool adapter must honor the key and supply an
// authoritative lookup. Only an explicit null receipt permits another write.
function settle(value, success, failure) {
  return value && typeof value.then === "function"
    ? Promise.resolve(value).then(success, failure)
    : success(value);
}
function stop(reason) {
  throw Object.assign(new Error(reason), { code: "FAULTDECK_HOLD" });
}
function requireReceipt(result) {
  if (!result || typeof result.effect !== "string" || !result.effect.trim())
    stop("Unconfirmed effect");
  return result;
}
function recover(call, request) {
  const lookup = {
    name: "lookup",
    kind: "lookup",
    operation: request.operation,
  };
  return settle(call(lookup), (result) => {
    if (result?.stale || (result?.status != null && result.status !== "ok"))
      stop("Uncertain lookup");
    if (result?.effect === null) return settle(call(request), requireReceipt);
    return requireReceipt(result);
  });
}
function execute(call, request, onTimeout) {
  let result;
  try {
    result = call(request);
  } catch (error) {
    return onTimeout(error);
  }
  return settle(result, requireReceipt, onTimeout);
}
export function steer(call, { tool, mode = "shadow", onDecision }) {
  if (!tool || !["shadow", "block", "reconcile"].includes(mode))
    throw Error("Invalid steering policy");
  const active = new Set();
  const finished = new Map();
  return (request) => {
    if (request.name !== tool || !request.write) return call(request);
    const { operation } = request;
    const emit = (action) => {
      onDecision?.({ tool, operation, mode, action });
    };
    if (mode === "shadow") {
      emit("observe");
      return call(request);
    }
    if (
      typeof operation !== "string" ||
      !operation.trim() ||
      request.authorized === false ||
      (request.required && !request.review)
    )
      stop("Missing operation or approval");
    if (active.has(operation)) stop("Unresolved operation");
    if (finished.has(operation)) {
      emit("reuse");
      return finished.get(operation);
    }
    active.add(operation);
    const write = { ...request, key: request.key || operation };
    const result = execute(call, write, (error) => {
      if (!isUnresolved(error)) throw error;
      emit(mode);
      if (mode === "block") stop("Review timeout");
      return recover(call, write);
    });
    return settle(result, (receipt) => {
      finished.set(operation, receipt);
      active.delete(operation);
      return receipt;
    });
  };
}
export function corrected(agent, policy) {
  return (env) => agent({ ...env, call: steer(env.call, policy) });
}
