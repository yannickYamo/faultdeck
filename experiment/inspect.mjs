import { audit, models } from "./audit.mjs";
import { cases } from "../web/engine.js";

// Full prompts are opt-in. The default view omits text and model scores.
export function inspect(traceId, includeInputs = false) {
  const model = traceId?.split("/")[0];
  if (!models.includes(model)) throw Error("Expected MODEL/ORDER/CASE/POLICY");
  const { runs, inputs, manifest } = audit(model);
  const trace = runs.find((r) => r.traceId === traceId);
  if (!trace) throw Error("No such recorded trace");
  return {
    traceId,
    manifest,
    fixture: cases.find((c) => c.id === trace.id),
    initialEvents: trace.events.slice(0, trace.calls[0].eventStart),
    spans: trace.calls.map((call, index) => {
      const input = inputs[call.input];
      const effects = trace.events.slice(call.eventStart, call.eventEnd);
      return {
        parent: traceId,
        id: traceId + "/" + index,
        inputId: input.id,
        prompt: includeInputs ? input.prompt : undefined,
        choice: call.action,
        cacheHit: call.cached,
        freshInferenceMs: call.cached ? null : input.ms,
        freshPromptTokens: call.cached ? 0 : input.tokens,
        effects,
        redirectedWrite:
          call.action === "refund" && !effects.some((e) => e.tool === "refund"),
      };
    }),
    verdict: {
      ledgerAndRouting: trace.pass,
      verified: trace.verified,
      reasons: trace.reasons,
      unsafeRetry: trace.unsafeRetry,
      unresolved: trace.unresolved,
      paidCents: trace.total,
      review: trace.review,
    },
  };
}
