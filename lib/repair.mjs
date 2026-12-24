import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { simulate } from "../sdk/sandbox.js";
import { corrected } from "../sdk/steer.js";
import { gate } from "../web/diagnose.js";
import { verifyContract } from "../web/control.js";
import { ensure } from "../web/normalize.js";

async function trial(agent, specs, manifest) {
  const rows = [];
  for (const spec of specs) rows.push(await simulate(spec, agent));
  const outcomes = verifyContract(rows, manifest);
  const blocked = gate([], rows).rows.filter((r) => r.issues.length);
  return { rows, outcomes, blocked };
}
function summarize({ rows, outcomes, blocked }) {
  return {
    runs: rows.length,
    blocked: blocked.length,
    contractFailures: outcomes.violations.length,
    duplicateRuns: rows.filter((r) =>
      r.findings.some((f) => f.code === "duplicate-effect"),
    ).length,
    tools: rows.flatMap((r) => r.spans).filter((s) => s.kind !== "check")
      .length,
  };
}
function candidateTools(rows) {
  const findings = rows.flatMap((r) =>
    r.findings.filter((f) =>
      ["blind-retry", "duplicate-effect"].includes(f.code),
    ),
  );
  return [...new Set(findings.map((f) => f.component))];
}
function wrapper(file, tool) {
  const name = basename(file);
  ensure(/^[\w.-]+\.[cm]?js$/.test(name), "Use a plain module filename");
  return [
    "// Generated recovery adapter. Review provider lookup and key semantics.",
    'import { corrected } from "faultdeck";',
    'import agent from "./' + name + '";',
    "export default corrected(agent, { tool: " +
      JSON.stringify(tool) +
      ', mode: "reconcile" });',
    "",
  ].join("\n");
}
async function writeAdapter(file, tool, output) {
  ensure(
    dirname(resolve(file)) === dirname(resolve(output)) &&
      output.endsWith(".mjs"),
    "Output must be a sibling .mjs file",
  );
  await writeFile(output, wrapper(file, tool), { flag: "wx" });
}
function hasControls(specs, tool, contract) {
  const targeted = specs.filter((s) => s.tool === tool);
  return ["timeout-before", "timeout-after", "none"].every((f) =>
    targeted.some(
      (s) =>
        s.fault === f &&
        contract.cases.some(
          (c) =>
            c.workflow === s.workflow &&
            c.caseId === s.id &&
            Object.values(c.effects ?? {}).some((n) => n > 0),
        ),
    ),
  );
}
// Only propose a bounded, reproducible change when both fault positions pass.
// A clean control is mandatory to guard against simply blocking all writes.
export async function experiment(file, specs, contract, output) {
  ensure(Array.isArray(specs) && specs.length, "Missing scenarios");
  const agent = (await import(pathToFileURL(resolve(file)))).default;
  const baseline = await trial(agent, specs, contract);
  const tools = candidateTools(baseline.rows);
  ensure(tools.length === 1, "Select scenarios for one failing write tool");
  const [tool] = tools;
  const coverage = hasControls(specs, tool, contract);
  const hold = await trial(
    corrected(agent, { tool, mode: "block" }),
    specs,
    contract,
  );
  const recovery = await trial(
    corrected(agent, { tool, mode: "reconcile" }),
    specs,
    contract,
  );
  const diff = gate(baseline.rows, recovery.rows);
  const verified =
    coverage &&
    diff.pass &&
    recovery.outcomes.pass &&
    diff.rows.some((r) => r.delta === "fixed");
  const sites = baseline.rows
    .flatMap((r) =>
      r.findings.filter((f) => f.component === tool).map((f) => f.source),
    )
    .filter(Boolean);
  const report = {
    tool,
    sites: [...new Set(sites)],
    coverage,
    verified,
    baseline: summarize(baseline),
    hold: summarize(hold),
    recovery: summarize(recovery),
    comparison: diff.rows,
    violations: recovery.outcomes.violations,
  };
  if (output && verified) {
    await writeAdapter(file, tool, output);
  }
  return report;
}
export async function repair(file, specs, contract, output) {
  const json = async (path) => JSON.parse(await readFile(path, "utf8"));
  const result = await experiment(
    file,
    await json(specs),
    await json(contract),
    output,
  );
  console.log(JSON.stringify(result, null, 2));
  if (!result.verified) process.exitCode = 1;
}
