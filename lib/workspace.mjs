import { reconcile } from "../web/ledger.js";
import { repair } from "./repair.mjs";
import { discover, verifyContract } from "../web/control.js";
import { health, previewScope } from "../web/observe.js";
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseTraces, ensure } from "../web/normalize.js";
import { diagnose, incidents, validateLimits, gate } from "../web/diagnose.js";
import { inject, fixture, reproduce } from "../web/reproduce.js";
import { simulate } from "../sdk/sandbox.js";
const home = ".faultdeck";
const traces = join(home, "traces.jsonl");
const regressions = join(home, "regressions");
const print = (value) => console.log(JSON.stringify(value, null, 2));
const read = async (path) => {
  ensure(path, "Pass a file path");
  ensure((await stat(path)).size <= 16000000, "Split files larger than 16 MB");
  return readFile(path, "utf8");
};
async function batch(path = traces) {
  return parseTraces(await read(path));
}
async function config(path = join(home, "policy.json")) {
  try {
    return validateLimits(JSON.parse(await read(path)));
  } catch (e) {
    if (e.code === "ENOENT" && path === join(home, "policy.json"))
      return validateLimits();
    throw e;
  }
}
async function init() {
  await mkdir(regressions, { recursive: true });
  await writeFile(
    join(home, "policy.json"),
    JSON.stringify(validateLimits(), null, 2),
    { flag: "wx" },
  );
  console.log(
    "Created .faultdeck/policy.json. Capture traces or use faultdeck import FILE.",
  );
}
async function ingest(file) {
  const rows = await batch(file);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const data = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  // Never truncate an SDK recording with an import.
  await writeFile(traces, data, { flag: "wx", mode: 0o600 });
  console.log("Imported", rows.length, "traces");
}
async function findRun(id, file) {
  const r = (await batch(file)).find((r) => r.traceId === id);
  ensure(r, "Unknown trace ID");
  return r;
}
async function diagnostic(file) {
  const p = await config();
  const rows = (await batch(file)).map((r) => diagnose(r, p));
  return {
    runs: rows.length,
    affected: rows.filter((r) => r.findings.length).length,
    incidents: incidents(rows),
    health: health(rows),
  };
}
async function regression(sub, id, file) {
  ensure(sub === "create", "Use regression create ID [file]");
  const run = diagnose(await findRun(id, file));
  const data = fixture(run);
  await mkdir(regressions, { recursive: true });
  const name = join(
    regressions,
    encodeURIComponent(id).slice(0, 180) + ".json",
  );
  await writeFile(name, JSON.stringify(data, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  console.log(name);
}
async function fixtures() {
  const files = (await readdir(regressions)).filter((f) => f.endsWith(".json"));
  ensure(files.length, "No regression cases recorded");
  const rows = [];
  for (const f of files) {
    const result = reproduce(JSON.parse(await read(join(regressions, f))));
    ensure(result.matched, "Baseline detector drift in " + f);
    rows.push(result.run);
  }
  return rows;
}
async function test(args) {
  const idx = args.indexOf("--contract");
  const file =
    idx < 0
      ? args.includes("--ci")
        ? ".faultdeck/contract.json"
        : null
      : args.splice(idx, 2)[1];
  ensure(idx < 0 || file, "Supply a contract path");
  const paths = args.filter((x) => x !== "--ci");
  ensure(
    paths.length === 1 || paths.length === 2,
    "test CANDIDATE [BASELINE] [--ci]",
  );
  const p = await config();
  const before = paths[1] ? await batch(paths[1]) : await fixtures();
  const after = await batch(paths[0]);
  const analyze = (r) => diagnose(r, p);
  const result = gate(before.map(analyze), after.map(analyze), p);
  if (file) {
    result.contract = verifyContract(after, JSON.parse(await read(file)));
    result.pass = result.pass && result.contract.pass;
  }
  print(result);
  if (!result.pass) process.exitCode = 1;
}
async function chaos(file, specFile) {
  ensure(file && specFile, "chaos TRUSTED_MODULE SCENARIOS.json");
  const specs = JSON.parse(await read(specFile));
  ensure(Array.isArray(specs) && specs.length > 0, "Expected scenarios");
  const agent = (await import(pathToFileURL(resolve(file)))).default;
  ensure(typeof agent === "function", "Expected a default agent function");
  const rows = [];
  for (const spec of specs) rows.push(await simulate(spec, agent));
  const p = await config();
  const result = gate(
    [],
    rows.map((r) => diagnose(r, p)),
    p,
  );
  for (const row of rows) console.log(JSON.stringify(row));
  if (!result.pass) process.exitCode = 1;
}
async function watch(file = traces) {
  let previous = "";
  for (;;) {
    try {
      const result = await diagnostic(file);
      const next = JSON.stringify(result);
      if (next !== previous) console.log(next);
      previous = next;
    } catch (e) {
      if (e.code !== "ENOENT")
        console.error("Waiting for a complete trace batch");
    }
    await sleep(2000);
  }
}
export const commands = {
  reconcile: async (file, snapshot) => {
    const rows = reconcile(await batch(file), JSON.parse(await read(snapshot)));
    for (const r of rows) console.log(JSON.stringify(r));
  },
  repair,
  discover: async (file) =>
    print(discover((await batch(file)).map((r) => diagnose(r)))),
  init,
  import: ingest,
  watch,
  regression,
  chaos,
  scope: async (file, workflow, component, code) => {
    const p = await config();
    const rows = (await batch(file)).map((r) => diagnose(r, p));
    const report = previewScope(rows, workflow, component, code);
    ensure(
      report.flagged,
      "Select a workflow, component and code from diagnose",
    );
    print(report);
  },
  diagnose: async (file) => print(await diagnostic(file)),
  trace: async (id, file) =>
    print(diagnose(await findRun(id, file), await config())),
  reproduce: async (file) => {
    const result = reproduce(JSON.parse(await read(file)));
    print(result);
    if (!result.matched) process.exitCode = 1;
  },
  inject: async (file, id, tool, fault, index) =>
    print(
      diagnose(
        inject(await findRun(id, file), tool, fault, Number(index ?? 1)),
      ),
    ),
  test: (...args) => test(args),
};
