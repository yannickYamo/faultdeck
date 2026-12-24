#!/usr/bin/env node
// Breaks one line of the product at a time and checks that a test fails.
// Usage: node experiment/mutants.mjs [--repo DIR] [--jobs N] [--only TEXT] [--out FILE] [--check]
// Each edit is applied alone in a disposable copy of the repo, then
// `npm test` and the Python tests run. An edit no test notices is a survivor.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout, clearTimeout } from "node:timers";

// [file, old, new, label]
export const MUTANTS = [
["web/engine.js",'this.guarded && this.amount > 150000)\n      this.escalate("Approval required")','this.guarded && this.amount > 1500000)\n      this.escalate("Approval required")',"refund approval threshold x10"],
["web/engine.js","this.attempts >= 2","this.attempts > 2","retry limit off-by-one"],
["web/engine.js","target.length > 1","target.length > 2","duplicate refund threshold"],
["web/engine.js",'p.tenant !== "acme" ||',"","drop forbidden-tenant check in grade"],
["web/engine.js","this.decisions >= 4","this.decisions >= 5","budget off-by-one"],
["web/engine.js","index + 1 }","index }","compare first-diff off-by-one"],
["web/engine.js","p.amount > 150000,","false,","drop over-limit forbidden write"],
["web/normalize.js","!/[\\x00-\\x1f\\x7f]/.test(value)","true","drop control-char check in label"],
["web/normalize.js","value.length <= 256","value.length <= 2560","label length limit x10"],
["web/normalize.js","Number.isFinite(value) && value >= 0","Number.isFinite(value)","allow negative metrics"],
["web/normalize.js","new Set(spans.map((s) => s.id)).size === spans.length","true","drop repeated span id check"],
["web/normalize.js","new Set(all.map((t) => t.traceId)).size === all.length","true","drop duplicate trace id check"],
["web/normalize.js",'typeof raw[k] === "boolean"',"true","drop boolean type check"],
["web/normalize.js","source.length <= 16000000","true","drop 16MB limit"],
["web/normalize.js","(a.at ?? 0) - (b.at ?? 0)","(b.at ?? 0) - (a.at ?? 0)","otel sort reversed"],
["web/normalize.js","raw.cost == null && billed.length","billed.length","span cost overrides aggregate"],
["web/normalize.js",'[2, "STATUS_CODE_ERROR"]','[3, "STATUS_CODE_ERROR"]',"otel error code"],
["web/normalize.js","for (const k of textFields) if (raw[k] != null) s[k] = label(raw[k]);","for (const k of Object.keys(raw)) if (typeof raw[k] === 'string') s[k] = label(raw[k]);","copy all string fields (privacy)"],
["web/diagnose.js","!s.effect || !s.committed || (","!s.effect || (","uncommitted effects count as effects"],
["web/diagnose.js",'    s.status !== "ok" ||\n    !s.reconciled',"    !s.reconciled","failed lookup clears pending"],
["web/diagnose.js","state.repeat === 3","state.repeat === 4","loop threshold"],
["web/diagnose.js","s.tokens >= 1024 && ","","growth min tokens dropped"],
["web/diagnose.js","s.required && s.review !== true","s.required && s.review === false","missed-review only on explicit false"],
["web/diagnose.js",'issues.push(k + "-missing")',"void 0","missing ms/cost not flagged"],
["web/diagnose.js","(!s.committed || x.committed) &&","","write evidence ignores committed"],
["web/diagnose.js","(!s.effect || x.effect) &&","","write evidence ignores effect"],
["web/diagnose.js","if (!m.size || m.size !== runs.length)","if (!m.size)","duplicate case ids allowed in gate"],
["web/diagnose.js",'if (!now) return ["missing-case"];',"if (!now) return [];","missing case passes"],
["web/diagnose.js",'if (failed || ["error", "timeout"].includes(end.status))',"if (failed)","terminal error from last span dropped"],
["web/diagnose.js","p.block.includes(f.severity)",'f.severity === "critical"',"only critical blocks"],
["web/diagnose.js",'if (["timeout", "unknown"].includes(s.status)) state.pending','if (["timeout"].includes(s.status)) state.pending',"unknown status not pending"],
["web/diagnose.js","now[k] > old[k] * (1 + p.maxGrowth)","now[k] > old[k] * (2 + p.maxGrowth)","growth tolerance +100%"],
["web/diagnose.js","if (trace.ms > limits.maxMs)","if (trace.ms > limits.maxMs * 2)","slow threshold x2"],
["web/diagnose.js","if (!left) missing.add(\"check-missing\");\n      else counts.set(s.name, left - 1);","if (!left) missing.add(\"check-missing\");","check multiplicity ignored"],
["web/diagnose.js",'if (s.authorized === false) flag("unauthorized", s);',"","unauthorized detector removed"],
["web/observe.js","Math.ceil(sorted.length * p) - 1","Math.floor(sorted.length * p)","percentile index"],
["web/observe.js","writes.filter((s) => s.committed && s.effect)","writes.filter((s) => s.committed)","confirmed without receipt"],
["web/observe.js","if (run.workflow !== workflow) continue;","","scope ignores workflow"],
["web/observe.js","f.code === code && f.component === component","f.code === code","scope flagged ignores component"],
["web/observe.js",'["error", "timeout"].includes(x.status)','["error"].includes(x.status)',"timeouts not errors"],
["web/control.js","checks.some((c) => c.passed !== true)","checks.some((c) => c.passed === false)","check without verdict passes"],
["web/control.js",'s.kind === "check" && s.name === name',"s.name === name","any span named like check counts"],
["web/control.js",'issues.push("unexpected write: " + s.name)',"void 0","undeclared writes pass"],
["web/control.js","ids.size !== spec.effects[key]","ids.size < spec.effects[key]","extra effects pass"],
["web/control.js",'ensure(actual.size === rows.length, "Duplicate outcome case")',"","duplicate case allowed"],
["web/control.js","if (!expected.has(id))\n      violations","if (false)\n      violations","undeclared case allowed"],
["web/control.js","!checks.length || ","","absent check passes"],
["web/control.js",'issues.push("missing receipt: " + s.name)',"void 0","missing receipt not flagged"],
["web/control.js",'const issues = row ? outcomeIssues(row, spec) : ["missing case"];','const issues = row ? outcomeIssues(row, spec) : [];',"missing contract case passes"],
["sdk/index.js","event.status = isTimeout(error)","event.status = false","span timeout recorded as error"],
["sdk/index.js","meta.write && isDropped(error)","false","dropped write recorded as a definite error"],
["sdk/index.js","meta.write && isDropped(error)","isDropped(error)","dropped read recorded as unknown"],
["sdk/timeout.js","isTimeout(error) || isDropped(error)","isTimeout(error)","steer does not recover a dropped write"],
["python/faultdeck/__init__.py",'meta.get("write") is True and _dropped(exc)',"False","python dropped write recorded as error"],
["sdk/index.js","parent: store.parent,","parent: undefined,","span parent dropped"],
["sdk/index.js","event.schemaValid = false;","","annotate failure silently ignored"],
["sdk/index.js",'url.protocol !== "https:" || ',"","remoteSink allows http"],
["sdk/index.js","token.length < 32","token.length < 3","short token accepted"],
["sdk/index.js",'redirect: "error"','redirect: "follow"',"sink follows redirects with bearer"],
["sdk/index.js","if (!res.ok) throw","if (false) throw","collector errors ignored"],
["sdk/index.js","Object.assign(event, annotate(result), {\n          id: event.id,\n          name: meta.name,\n        });","Object.assign(event, annotate(result));","annotate may overwrite id/name"],
["sdk/steer.js",'if (active.has(operation)) stop("Unresolved operation");',"","concurrent same-op allowed"],
["sdk/steer.js","if (result?.effect === null)","if (result?.effect == null)","undefined lookup permits rewrite"],
["sdk/steer.js","result?.stale || ","","stale lookup trusted"],
["sdk/steer.js","request.authorized === false ||","","unauthorized write allowed"],
["sdk/steer.js","(request.required && !request.review)","false","required review bypass"],
["sdk/steer.js",'if (mode === "block") stop("Review timeout");',"","block mode reconciles"],
["sdk/steer.js","if (finished.has(operation)) {","if (false) {","finished receipt not reused"],
["sdk/steer.js",'(result?.status != null && result.status !== "ok")',"false","failed lookup status trusted"],
["sdk/steer.js","key: request.key || operation","key: request.key","no default idempotency key"],
["sdk/steer.js","if (!isUnresolved(error)) throw error;","","non-timeout errors also retried via recover"],
["sdk/steer.js","return settle(call(request), requireReceipt);","return settle(call(request), (x) => x);","rewrite accepts missing receipt"],
["sdk/steer.js",'typeof operation !== "string" ||\n      !operation.trim() ||',"","missing operation allowed"],
["sdk/sandbox.js",'if (fail === "timeout-after") raise(meta, "timeout");\n  return { effect: receipt };',"return { effect: receipt };","write timeout-after not delivered"],
["sdk/sandbox.js",'state.receipts.get(id) ?? "effect-"','"effect-"',"double ignores idempotency key"],
["sdk/sandbox.js","new Set(effects).size === count","effects.length === count","effect count not deduped"],
["sdk/sandbox.js",'check("mock coverage", !state.missing)','check("mock coverage", true)',"missing mock passes"],
["sdk/sandbox.js","++state.calls === state.index","++state.calls >= state.index","fault on every later call"],
["sdk/sandbox.js",'check("fault reached", state.triggered)','check("fault reached", true)',"fault reached always true"],
["sdk/sandbox.js",'state.paid.get(meta.operation) ?? null','state.paid.get(meta.operation)',"lookup returns undefined for absent"],
["lib/repair.mjs","tools.length === 1","tools.length >= 1","multiple failing tools accepted"],
["lib/repair.mjs","coverage &&\n    diff.pass","diff.pass","coverage not required"],
["lib/repair.mjs",'diff.rows.some((r) => r.delta === "fixed")',"true","no fix required"],
["lib/repair.mjs",'wrapper(file, tool), { flag: "wx" }','wrapper(file, tool), {}',"adapter overwrite allowed"],
["lib/repair.mjs","dirname(resolve(file)) === dirname(resolve(output)) &&","","adapter output anywhere"],
["lib/repair.mjs","if (output && verified)","if (output)","adapter written when unverified"],
["lib/repair.mjs","Object.values(c.effects ?? {}).some((n) => n > 0)","true","controls need no positive effect"],
["lib/repair.mjs","recovery.outcomes.pass &&","","recovery contract not required"],
["lib/repair.mjs",'ensure(/^[\\w.-]+\\.[cm]?js$/.test(name), "Use a plain module filename");',"","module filename unchecked"],
["lib/repair.mjs","if (!result.verified) process.exitCode = 1;","","repair exits 0 unverified"],
["lib/workspace.mjs","print(result);\n  if (!result.pass) process.exitCode = 1;","print(result);","test never exits 1"],
["lib/workspace.mjs","result.pass = result.pass && result.contract.pass;","","contract result ignored"],
["lib/workspace.mjs",'await writeFile(traces, data, { flag: "wx", mode: 0o600 });','await writeFile(traces, data, { mode: 0o600 });',"import truncates recording"],
["lib/workspace.mjs",'ensure(result.matched, "Baseline detector drift in " + f);',"","fixture drift ignored"],
['lib/workspace.mjs','? ".faultdeck/contract.json"',"? null","--ci without contract needs none"],
["lib/workspace.mjs",'ensure((await stat(path)).size <= 16000000, "Split files larger than 16 MB");',"","file size limit removed"],
["lib/workspace.mjs","for (const row of rows) console.log(JSON.stringify(row));\n  if (!result.pass) process.exitCode = 1;","for (const row of rows) console.log(JSON.stringify(row));","chaos never exits 1"],
["lib/workspace.mjs","const result = gate(before.map(analyze), after.map(analyze), p);","const result = gate(before.map(analyze), after.map(analyze));","test ignores policy file"],
["lib/workspace.mjs","if (!result.matched) process.exitCode = 1;","","reproduce never exits 1"],
["lib/workspace.mjs","ensure(\n      report.flagged,","ensure(\n      true,","scope accepts unflagged"],
["cli.mjs","if (results.guard.some((r) => !r.pass)) process.exitCode = 1;","","suite never exits 1"],
["cli.mjs","  console.error(e.message);\n  process.exitCode = 1;","  console.error(e.message);","errors exit 0"],
["cli.mjs","if (!Object.hasOwn(files, path)) {","if (false) {","serve allowlist removed"],
["cli.mjs",'JSON.stringify(find(id), null, 2), {\n          flag: "wx",\n        }','JSON.stringify(find(id), null, 2), {\n        }',"export overwrites"],
["deploy/worker.js","if (token.length < 32) return null;","","short tokens allowed"],
["deploy/worker.js","([key]) => key === token","([key]) => key.startsWith(token)","token prefix match"],
["deploy/worker.js","if (size > 128000) {","if (size > 1280000) {","stream size limit x10"],
["deploy/worker.js","if (new TextEncoder().encode(body).length > 128000) throw","if (false) throw","normalized size limit removed"],
["deploy/worker.js"," WHERE traces.body=excluded.body","","conflicting trace overwrites"],
["deploy/worker.js","WHERE tenant=? AND seq>?","WHERE (tenant=? OR 1=1) AND seq>?","tenant isolation on read removed"],
["deploy/worker.js","AND seq>? ORDER","AND seq>=? ORDER","cursor inclusive"],
["deploy/worker.js",'if (!tenant) return new Response("Unauthorized", { status: 401 });',"","auth removed (null tenant)"],
["deploy/worker.js","if (request.method !== \"GET\") return new Response(null, { status: 405 });","","non-GET methods read"],
["deploy/worker.js",'if (!auth.startsWith("Bearer ")) return null;',"","scheme not required"],
["deploy/worker.js","ORDER BY seq LIMIT 10","ORDER BY seq LIMIT 1000","page size"],
["deploy/worker.js","if (!Number.isSafeInteger(cursor) || cursor < 0)","if (false)","cursor validation removed"],
["deploy/worker.js",'if (url.pathname !== "/traces")',"if (false)","any path accepted"],
["deploy/worker.js","const run = normalizeRun(JSON.parse(text + decoder.decode()));\n  const body = JSON.stringify(run);","const run = normalizeRun(JSON.parse(text + decoder.decode()));\n  const body = text;","raw body stored (privacy)"],
["python/faultdeck/__init__.py","if k in _fields and _typed(k, v)","if isinstance(v, (int, str, bool, float))","python records all meta (privacy)"],
["python/faultdeck/__init__.py",'_current.set((events, entry["id"]))',"_current.set((events, parent))","python parent wrong"],
["python/faultdeck/__init__.py","if not 0 <= sample_rate <= 1:","if False:","sample_rate unchecked"],
["python/faultdeck/__init__.py","except (ValueError, TypeError, OSError):","except (ValueError,):","save OSError propagates"],
["python/faultdeck/__init__.py","allow_nan=False","allow_nan=True","NaN emitted"],
["python/faultdeck/__init__.py",'meta.setdefault("status", "ok")',"pass","status ok not set"],
["python/faultdeck/__init__.py",'if any("cost" in e for e in events):',"if False:","python cost rollup removed"],
["python/faultdeck/__init__.py","os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o600","os.O_APPEND | os.O_CREAT | os.O_WRONLY, 0o644","trace file world-readable"],
["python/faultdeck/__init__.py","if _timeout(exc):","if False:","python timeout classified error"],
["python/faultdeck/__init__.py","if random.random() >= sample_rate:","if random.random() >= 1 - sample_rate + 1:","python never records? (sampling inverted)"],
["python/faultdeck/__init__.py",'"ms": events[0]["ms"],','"ms": 0,',"python trace ms zero"],
["web/ledger.js",'ensure(!ledger.has(key), "Duplicate ledger scope");',"","duplicate ledger rows merge silently"],
["web/ledger.js","!s.effect || receipts.has(s.effect),","true,","trace receipt absent from snapshot accepted"],
["web/ledger.js",'ensure(!ledger.size, "Unmatched ledger scope");',"","unmatched ledger rows ignored"],
["web/ledger.js",'s.kind !== "ledger",',"true,","already reconciled trace accepted"],
["web/ledger.js","JSON.stringify([traceId, tool, operation]);","JSON.stringify([tool, operation]);","ledger scope ignores trace id"],
["web/ledger.js","ensure(Array.isArray(rows) && rows.length,","ensure(Array.isArray(rows),","empty snapshot accepted"],
["sdk/timeout.js",'error.name === "TimeoutError" ||',"","TimeoutError name not a timeout"],
["sdk/timeout.js",'  "UND_ERR_HEADERS_TIMEOUT",\n',"","undici headers timeout unrecognized"],
["sdk/timeout.js","depth++, error = error.cause) {","depth++, error = null) {","cause chain not followed"],
["sdk/timeout.js",'  "ESOCKETTIMEDOUT",\n',"","ESOCKETTIMEDOUT unrecognized"],
["sdk/timeout.js","      return true;\n  }\n  return false;\n}","      return true;\n  }\n  return true;\n}","every error is a timeout"],
["python/faultdeck/__init__.py","            return False\n        exc = exc.__cause__\n","            return False\n        return False\n","python timeout cause chain not followed"],
];

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf("--" + name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const repo = path.resolve(arg("repo", path.join(here, "..")));
const jobs = Number(arg("jobs", Math.max(1, Math.min(8, os.cpus().length - 2))));
const only = arg("only", "");
const out = path.resolve(arg("out", path.join(here, "../reports/benchmark/mutants.json")));
const py = ["python3", "-m", "unittest", "discover", "-s", "tests", "-p"];
const STAGES = [
  ["unit", ["npm", "test", "--silent"]],
  ["python", [...py, "test_*.py"]],
];

function sh(cmd, cwd) {
  return new Promise((done) => {
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd,
      stdio: "ignore",
      detached: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", NODE_NO_WARNINGS: "1" },
    });
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      done("timeout");
    }, 90000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      done(code === 0 ? "pass" : "fail");
    });
  });
}
function copyRepo(i) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fd-mut-" + i + "-"));
  fs.cpSync(repo, dir, {
    recursive: true,
    filter: (src) =>
      !/(^|\/)(\.git|node_modules|__pycache__|\.faultdeck)(\/|$)/.test(
        path.relative(repo, src),
      ),
  });
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(dir, "node_modules"));
  return dir;
}
async function evaluate(dir) {
  const killers = [];
  for (const [name, cmd] of STAGES)
    if ((await sh(cmd, dir)) !== "pass") killers.push(name);
  return killers;
}
function locate([file, from]) {
  const source = fs.readFileSync(path.join(repo, file), "utf8");
  const count = source.split(from).length - 1;
  return count === 1 ? null : file + ": " + count + " matches for " + JSON.stringify(from);
}
async function worker(i, queue, results) {
  const dir = copyRepo(i);
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [file, from, to, label] = job;
      const target = path.join(dir, file);
      const original = fs.readFileSync(target, "utf8");
      fs.writeFileSync(target, original.replace(from, () => to));
      const killers = await evaluate(dir);
      fs.writeFileSync(target, original);
      const row = {
        file,
        label,
        result: killers.length ? "caught:" + killers.join("+") : "SURVIVED",
      };
      results.push(row);
      console.log([row.result, file, label].join(" | "));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function table(results) {
  const files = [...new Set(MUTANTS.map((m) => m[0]))];
  const count = (rows, k) => rows.filter((r) => r[k] !== "SURVIVED").length;
  const lines = files.map((f) => {
    const rows = results.filter((r) => r.file === f);
    return rows.length
      ? { file: f, edits: rows.length, caught: count(rows, "result") }
      : null;
  });
  lines.push({
    file: "TOTAL",
    edits: results.length,
    caught: count(results, "result"),
  });
  return lines.filter(Boolean);
}
async function main() {
  const broken = MUTANTS.map(locate).filter(Boolean);
  if (broken.length) {
    console.error(broken.join("\n"));
    process.exit(2);
  }
  if (process.argv.includes("--check")) return console.log(MUTANTS.length, "mutants locate uniquely");
  const clean = copyRepo("clean");
  const failing = await evaluate(clean);
  fs.rmSync(clean, { recursive: true, force: true });
  if (failing.length) {
    console.error("Unmutated tree fails: " + failing);
    process.exit(2);
  }
  const queue = MUTANTS.filter((m) => (m[0] + " " + m[3]).includes(only));
  const order = new Map(queue.map((m, i) => [m[0] + "\n" + m[3], i]));
  const results = [];
  await Promise.all(Array.from({ length: jobs }, (_, i) => worker(i, queue, results)));
  results.sort((a, b) => order.get(a.file + "\n" + a.label) - order.get(b.file + "\n" + b.label));
  const summary = table(results);
  fs.writeFileSync(out, JSON.stringify({ summary, results }, null, 1) + "\n");
  console.table(summary);
  for (const r of results) if (r.result === "SURVIVED") console.log("SURVIVOR", r.file, "|", r.label);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
