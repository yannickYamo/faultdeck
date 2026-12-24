// Pair the same SDK workflow against itself, then apply a known delay to each
// measured trace to exercise the positive control without scheduler jitter.
import { observe, span, gate, diagnose } from "../sdk/index.js";
const captured = [];
const run = observe(
  {
    workflow: "timing",
    caseId: "read",
    sink: (r) => captured.push(diagnose(r)),
  },
  () =>
    span(
      { name: "read" },
      () => new Promise((resolve) => setTimeout(resolve, 2)),
    ),
);
await run();
captured.length = 0;
for (let i = 0; i < 100; i++) await run();
const pairs = [];
for (let i = 0; i < captured.length; i += 2) {
  const a = captured[i],
    b = captured[i + 1];
  const holds = (now, policy) => !gate([a], [now], policy).pass;
  pairs.push({
    ms: [a.ms, b.ms],
    relativeOnly: holds(b, { minLatencyDeltaMs: 0 }),
    current: holds(b),
    positive: holds({ ...b, ms: b.ms + 50 }),
  });
}
const counts = Object.fromEntries(
  ["relativeOnly", "current", "positive"].map((k) => [
    k,
    pairs.filter((p) => p[k]).length,
  ]),
);
console.log(JSON.stringify({ count: pairs.length, counts, pairs }, null, 2));
