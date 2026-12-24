// Batch CPU and allocation benchmark. Excludes I/O, inference, browser and network.
import { readFileSync } from "node:fs";
import { parseTraces } from "../web/normalize.js";
import { diagnose, incidents } from "../web/diagnose.js";
import { health } from "../web/observe.js";
const templates = ["before", "after"].flatMap((name) =>
  parseTraces(
    readFileSync(
      new URL("../examples/" + name + ".jsonl", import.meta.url),
      "utf8",
    ),
  ),
);
const count = 10000;
const batch = Array.from({ length: count }, (_, i) =>
  JSON.stringify({
    ...templates[i % templates.length],
    traceId: String(i),
    caseId: String(i),
  }),
).join("\n");
function measure() {
  const start = performance.now();
  const rows = parseTraces(batch).map((r) => diagnose(r));
  const groups = incidents(rows);
  const [stats] = health(rows);
  if (stats.runs !== count || stats.affected !== 5000 || !groups.length)
    throw Error("Unexpected aggregate");
  return Math.round((performance.now() - start) * 10) / 10;
}
measure();
const samples = Array.from({ length: 9 }, measure).sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      count,
      bytes: batch.length,
      samplesMs: samples,
      medianMs: samples[4],
      maxRSSKiB: process.resourceUsage().maxRSS,
    },
    null,
    2,
  ),
);
