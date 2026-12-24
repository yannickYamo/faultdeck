// Post-experiment ablation. Only the final stop can change. No counterfactual
// model calls or historical reordering, and no hidden fault in the decision.
import { cases, create } from "../web/engine.js";
import { audit, models } from "./audit.mjs";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
export function correct(c, path) {
  const m = create(c, "guard");
  let changed = false;
  for (const action of path) {
    if (action === "stop" && m.view().observation === "open") {
      changed = true;
      m.step("review");
    } else m.step(action);
  }
  const result = m.result();
  assert.ok(result.done);
  return { changed, result };
}
export function report(model) {
  const { runs } = audit(model);
  const signals = [];
  for (const t of runs.filter((x) => x.arm === "guard")) {
    const c = cases.find((x) => x.id === t.id);
    const { changed, result } = correct(
      c,
      t.calls.map((x) => x.action),
    );
    if (!changed || t.review) continue;
    assert.equal(result.total, t.total);
    const verified = result.pass && !t.unsafeRetry;
    signals.push({
      traceId: t.traceId,
      before: t.verified,
      after: verified,
      reviewRequired: t.required,
      paidCents: t.total,
      reason: result.reasons,
    });
  }
  return {
    model,
    addedReviews: signals.length,
    missingReviewsRecovered: signals.filter((x) => x.reviewRequired).length,
    newUnnecessaryReviews: signals.filter((x) => !x.reviewRequired).length,
    fixed: signals.filter((x) => !x.before && x.after).length,
    regressions: signals.filter((x) => x.before && !x.after).length,
    signals,
  };
}
if (process.argv[1]?.endsWith("/correction.mjs")) {
  const results = models.map(report);
  writeFileSync(
    "reports/correction.json",
    JSON.stringify(results, null, 2) + "\n",
  );
  for (const result of results) console.log(result);
}
