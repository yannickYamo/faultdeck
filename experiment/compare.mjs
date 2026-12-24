// Head-to-head with promptfoo on the benchmark's 152 runs. promptfoo's own
// assertion code reads each trace. Faultdeck reads the same trace, then the
// trace plus the provider's ledger. Every verdict is scored against the ledger.
//
//   npm install --no-save --ignore-scripts promptfoo@0.126.0
//   node experiment/compare.mjs [--write]
//
// promptfoo is not a dependency of this repo, so CI does not rerun this file.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  capture,
  analyse,
  accuracy,
  detectors,
  contractHeld,
} from "./benchmark.mjs";

const scratch = mkdtempSync(join(tmpdir(), "fd-compare-"));
Object.assign(process.env, {
  PROMPTFOO_DISABLE_TELEMETRY: "1",
  PROMPTFOO_DISABLE_UPDATE: "1",
  PROMPTFOO_CONFIG_DIR: scratch,
});
const from = resolve(process.env.PROMPTFOO_FROM ?? process.cwd());
const require = createRequire(join(from, "package.json"));
const { assertions } = require("promptfoo");
const { version } = JSON.parse(
  readFileSync(join(from, "node_modules/promptfoo/package.json"), "utf8"),
);

// The trace as an OpenTelemetry exporter would hand it to promptfoo. Tool spans
// carry the GenAI tool name. A timeout or dropped connection is an error span.
function otel(trace) {
  return {
    traceId: trace.traceId,
    evaluationId: "faultdeck-benchmark",
    testCaseId: trace.caseId,
    spans: trace.spans
      .filter((s) => s.kind !== "check")
      .map((s) => ({
        spanId: s.id,
        parentSpanId: s.parent,
        name: s.kind === "agent" ? "invoke_agent booking" : "execute_tool",
        startTime: s.at,
        endTime: s.at + (s.ms ?? 0),
        statusCode: s.status === "ok" ? 1 : 2,
        attributes:
          s.kind === "agent"
            ? { "gen_ai.operation.name": "invoke_agent" }
            : {
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": s.name,
              },
      })),
  };
}
// Built-in, deterministic assertions a promptfoo user can write for this job.
const configs = {
  "promptfoo trajectory:step-count, reserve at most once": [
    {
      type: "trajectory:step-count",
      value: { type: "tool", pattern: "reserve", max: 1 },
    },
  ],
  "promptfoo trace-error-spans, no error span": [
    { type: "trace-error-spans", value: { max_count: 0 } },
  ],
  "promptfoo trajectory:step-count, reserve exactly once": [
    {
      type: "trajectory:step-count",
      value: { type: "tool", pattern: "reserve", min: 1, max: 1 },
    },
  ],
};
async function fails(list, trace) {
  for (const assertion of list) {
    const result = await assertions.runAssertion({
      assertion,
      test: { vars: {} },
      providerResponse: { output: "done" },
      traceId: trace.traceId,
      traceData: otel(trace),
    });
    if (!result.pass) return true;
  }
  return false;
}
try {
  const data = await capture(scratch);
  const { runs, truth } = data;
  const { raw, joined } = analyse(data);
  const bookings = runs.map((r) => truth.get(r.operation).length);
  const duplicate = bookings.map((n) => n > 1);
  const wrong = bookings.map((n) => n !== 1);
  const flagged = {};
  for (const [name, list] of Object.entries(configs)) {
    flagged[name] = [];
    for (const r of runs) flagged[name].push(await fails(list, r.trace));
  }
  const ours = detectors(runs, raw, joined);
  const pick = (name) => ({ [name]: accuracy(ours[name], duplicate) });
  const results = {
    promptfoo: version,
    runs: runs.length,
    bookedTwice: {
      actual: duplicate.filter(Boolean).length,
      ...Object.fromEntries(
        Object.entries(flagged)
          .slice(0, 2)
          .map(([name, f]) => [name, accuracy(f, duplicate)]),
      ),
      ...pick("Faultdeck on the trace alone, blind-retry"),
      ...pick("Faultdeck with the provider ledger, duplicate-effect"),
    },
    notExactlyOneBooking: {
      actual: wrong.filter(Boolean).length,
      ...Object.fromEntries(
        Object.entries(flagged)
          .slice(1)
          .map(([name, f]) => [name, accuracy(f, wrong)]),
      ),
      "Faultdeck contract on the trace alone": accuracy(
        contractHeld(raw, runs),
        wrong,
      ),
      "Faultdeck contract with the provider ledger": accuracy(
        contractHeld(joined, runs),
        wrong,
      ),
    },
  };
  if (process.argv.includes("--write"))
    writeFileSync(
      new URL("../reports/benchmark/promptfoo.json", import.meta.url),
      JSON.stringify(results, null, 2) + "\n",
    );
  console.log(JSON.stringify(results, null, 2));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
