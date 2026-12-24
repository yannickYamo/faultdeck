// Replay saved evaluation labels, without ingesting any original prompt or response.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { observe, check, diagnose, gate } from "../sdk/index.js";
const source =
  process.argv[2] ??
  "../atelier/bench/runs/0.7.0/full-rc1/scores-runtime.jsonl";
const rows = (await readFile(source, "utf8"))
  .trim()
  .split("\n")
  .map((x) => JSON.parse(x));
const byVersion = { baseline: [], candidate: [], comparator: [] };
for (const row of rows) {
  if (
    !Object.hasOwn(byVersion, row.condition) ||
    typeof row.blocker !== "boolean"
  )
    throw Error("Unknown Atelier record");
  const caseId = row.case_id + "-" + row.trial;
  const capture = observe(
    {
      workflow: "atelier",
      caseId,
      version: row.condition,
      sink: (t) => {
        // This is historical evidence. Adapter wall time is not agent latency.
        byVersion[row.condition].push({
          traceId: row.condition + "-" + caseId,
          workflow: t.workflow,
          caseId,
          version: t.version,
          spans: [t.spans[1]].map(({ name, kind, passed }) => ({
            name,
            kind,
            passed,
          })),
        });
      },
    },
    () => check("no evaluation blocker", !row.blocker),
  );
  await capture();
}
await mkdir("reports/connect", { recursive: true });
for (const [version, batch] of Object.entries(byVersion)) {
  await writeFile(
    "reports/connect/atelier-" + version + ".jsonl",
    batch.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
}
for (const candidate of ["candidate", "comparator"]) {
  const analyze = (r) => diagnose(r);
  const { rows: paired } = gate(
    byVersion.baseline.map(analyze),
    byVersion[candidate].map(analyze),
  );
  console.log(
    candidate,
    Object.fromEntries(
      ["fixed", "regression", "clear", "still failing"].map((k) => [
        k,
        paired.filter((x) => x.delta === k).length,
      ]),
    ),
  );
}
