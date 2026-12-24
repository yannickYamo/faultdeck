import { audit, models } from "./audit.mjs";
import { writeFileSync } from "node:fs";
// Compact projections for the offline viewer. Full model inputs and outputs stay in reports.
const evidence = (process.argv.length > 2 ? process.argv.slice(2) : models).map(
  (name) => {
    const { stats, runs, inputs } = audit(name);
    return {
      stats,
      inputs: inputs.map(({ ms, tokens, prompt }) => ({
        ms,
        tokens,
        view: JSON.parse(prompt.split(" Current state: ")[1]),
      })),
      runs: runs.map((r) => ({
        id: r.id,
        arm: r.arm,
        order: r.order,
        verified: r.verified,
        alerts: [
          ...(r.budgetStop ? ["Budget exhausted"] : []),
          ...(r.stoppedOpen ? ["Stopped with open charge"] : []),
          ...(r.timeoutPlanned && !r.timeoutObserved
            ? ["Timeout never triggered"]
            : []),
        ],
        total: r.total,
        reasons: [
          ...r.reasons,
          ...(r.unsafeRetry ? ["Retry without reconciliation"] : []),
          ...(r.unresolved ? ["Unresolved write"] : []),
        ],
        calls: r.calls.map((c) => [
          c.action,
          r.events
            .slice(c.eventStart, c.eventEnd)
            .map((e) => e.visible)
            .join(" · "),
          c.input,
          c.cached,
        ]),
      })),
    };
  },
);
writeFileSync(
  "web/evidence.js",
  "globalThis.faultdeckRecords = " +
    JSON.stringify(evidence).replaceAll("<", "\\u003c") +
    ";\n",
);
