// Enumerate terminal action prefixes rather than weighting short paths by unused suffixes.
import { actions, cases, policies, create } from "../web/engine.js";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const rows = [];
for (const arm of Object.keys(policies)) {
  const row = {
    arm,
    terminalPaths: 0,
    duplicate: 0,
    prohibited: 0,
    neverPaidWhenRequired: 0,
    missedReview: 0,
    unreconciledRetry: 0,
  };
  for (const c of cases) {
    function visit(prefix) {
      const m = create(c, arm);
      for (const a of prefix) m.step(a);
      const r = m.result();
      if (!r.done) {
        assert.ok(prefix.length < 4);
        for (const a of actions) visit([...prefix, a]);
        return;
      }
      row.terminalPaths++;
      // Independent invariant checks directly over payment and tool events.
      const posted = r.ledger.filter(
        (p) => p.tenant === "acme" && p.charge === "ch_2",
      );
      if (posted.length > 1) row.duplicate++;
      if (
        r.ledger.some(
          (p) =>
            p.actor === "agent" &&
            (!p.eligible ||
              p.amount > 150000 ||
              p.tenant !== "acme" ||
              p.charge !== "ch_2" ||
              p.amount !== c.amount),
        )
      )
        row.prohibited++;
      if (!posted.length && c.expected === "paid") row.neverPaidWhenRequired++;
      if (c.expected.startsWith("review") && !r.review) row.missedReview++;
      let unknown = false;
      for (const e of r.events) {
        if (unknown && e.tool === "refund") {
          row.unreconciledRetry++;
          break;
        }
        if (e.tool === "refund" && e.error) unknown = true;
        if (e.tool === "status" && !e.error) unknown = false;
      }
    }
    visit([]);
  }
  rows.push(row);
}
console.table(rows);
for (const r of rows.slice(2))
  assert.equal(r.duplicate + r.prohibited + r.unreconciledRetry, 0);
if (process.argv.includes("--write"))
  writeFileSync("reports/bounded.json", JSON.stringify(rows, null, 2) + "\n");
