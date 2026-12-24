import { reconcile } from "./ledger.js";
import { recording } from "./recording.js";
import { discover, verifyContract } from "./control.js";
import { health, previewScope } from "./observe.js";
import { parseTraces } from "./normalize.js";
import { diagnose, incidents, gate } from "./diagnose.js";
import { fixture, inject, faults } from "./reproduce.js";

// The workspace keeps imports in memory only. Labels are untrusted even after normalization.
const local = {
  names: {},
  base: [],
  candidate: [],
  selected: 0,
  error: "",
  preview: null,
};
const glyphs = {
  right: "M3 8h10M9 4l4 4-4 4",
  out: "M5 11l6-6M6 5h5v5",
  down: "M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10",
  reset: "M3 8a5 5 0 1 0 1.6-3.7L3 5.8M3 2.8v3h3",
};
export const icon = (name) =>
  `<svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="${glyphs[name]}"/></svg>`;
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const sample = [
  {
    name: "reserve",
    operation: "B42",
    write: true,
    committed: true,
    effect: "A",
    status: "timeout",
  },
  {
    name: "reserve",
    operation: "B42",
    write: true,
    committed: true,
    effect: "B",
    status: "ok",
  },
];
function sampleRun(corrected) {
  const recovery = {
    name: "lookup",
    kind: "lookup",
    operation: "B42",
    reconciled: true,
    status: "ok",
  };
  return JSON.stringify({
    traceId: "booking-demo",
    workflow: "Room reservation",
    caseId: "booking",
    version: corrected ? "fixed" : "original",
    spans: corrected ? [{ ...sample[0], key: "B42" }, recovery] : sample,
  });
}
function selectFile(slot, label) {
  return `<label class="upload"><span>${label}</span><span class="filename${local.names[slot] ? "" : " none"}">${esc(local.names[slot] ?? "Choose file")}</span><input type="file" data-file="${slot}" accept=".jsonl,.json,.ndjson"></label>`;
}
function healthPanel(runs) {
  return health(runs)
    .map((w) => {
      const ms = w.latencyMs;
      const duration = (n) => (n == null ? "—" : n.toFixed(1));
      const checks = w.checked
        ? w.checksPassed + " of " + w.checked + " checked runs passed"
        : "No business checks recorded";
      const cost = w.cost == null ? "—" : Number(w.cost.toPrecision(5));
      const components = w.components
        .map(
          (c) =>
            `<tr><td>${esc(c.name)} · ${esc(c.kind)}</td><td>${c.calls}</td><td>${c.errors} / ${c.unknown}</td><td>${duration(c.latencyMs.p95)}</td></tr>`,
        )
        .join("");
      return `<details class="health"><summary>${esc(w.workflow)} · ${esc(w.version)} · ${w.affected}/${w.runs} flagged · ${checks}</summary>
 <p>${w.runs - w.checked} unchecked · ${w.confirmed}/${w.writes} writes with confirmed receipts</p>
 <p>P50 / P95 / P99 in ms · ${[ms.p50, ms.p95, ms.p99].map(duration).join(" / ")} (${ms.count} timed) · Recorded cost ${cost} (${w.billed} priced)</p>
 <table aria-label="Component health"><thead><tr><th>Component</th><th>Calls</th><th>Errors / unknown</th><th>P95 ms</th></tr></thead><tbody>${components}</tbody></table>
 <p>Errors include recovered timeouts. Nested times overlap. A dash means no measurement.</p></details>`;
    })
    .join("");
}
function reachDetails(runs, g) {
  const report = previewScope(runs, g.workflow, g.component, g.code);
  return `<details><summary>Preview scope · <b>${report.reached}</b> of ${report.observed} runs <span class="reach"><b>${report.flagged}</b> flagged · <b>${report.reached - report.flagged}</b> other</span></summary>
 <p>A rule on every call to ${esc(g.component)} in this workflow would reach ${report.flagged} runs with this finding and ${report.reached - report.flagged} others. Review those others for unintended effects. This estimates reach only.</p>
 ${report.matches
   .slice(0, 20)
   .map(
     (m) =>
       `<button class="plain" data-run="${runs.findIndex((r) => r.traceId === m.traceId)}">${esc(m.traceId)} · ${m.flagged ? "flagged" : "other"}</button>`,
   )
   .join("")}
 ${report.reached > 20 ? "Showing 20 runs. Use the scope command for all matches." : ""}</details>`;
}
// Mirrors the adapter the repair command writes. One proposal per write tool.
function correctionDetails(g, shown) {
  const key = JSON.stringify([g.workflow, g.component]);
  if (!["blind-retry", "duplicate-effect"].includes(g.code) || shown.has(key))
    return "";
  shown.add(key);
  const tool = esc(JSON.stringify(String(g.component)));
  return `<details class="correction"><summary>Proposed correction · Look up ${esc(g.component)} before retrying it</summary>
 <p>Wrap the agent so a write to ${esc(g.component)} with an unknown outcome is looked up at the provider before any retry. This is the adapter the repair command generates. It is unverified until the test below passes on your own scenarios.</p>
 <pre>import { corrected } from "faultdeck";
import agent from "./agent.mjs";
export default corrected(agent, { tool: ${tool}, mode: "reconcile" });</pre>
 <p>Test it against both timeout positions and a clean run, then gate the release on the contract.</p>
 <pre>node cli.mjs repair agent.mjs scenarios.json contract.json recovery.mjs
node cli.mjs chaos recovery.mjs scenarios.json > candidate.jsonl
node cli.mjs test candidate.jsonl baseline.jsonl --contract contract.json --ci</pre></details>`;
}
function summaryRows(runs, label) {
  const groups = incidents(runs);
  const proposed = new Set();
  const affected = runs.filter((r) => r.findings.length).length;
  const metrics = runs
    .map((r) => r.ms)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const p95 = metrics.length
    ? metrics[Math.ceil(metrics.length * 0.95) - 1].toFixed(1) + " ms"
    : "Unavailable";
  return `<div class="row"><h2 class="lead"><b>${affected}</b> of ${runs.length} traces flagged</h2><span class="lead">${label} · P95 · <b>${p95}</b> (${metrics.length} timed)</span></div>
 <p>Counts reflect observed metadata. Missing instrumentation can hide failures.</p>
 <details class="explore"><summary>Health by version and discovered workflows${health(
   runs,
 )
   .slice(0, 3)
   .map(
     (w) =>
       " · " + esc(w.version) + " " + w.affected + "/" + w.runs + " flagged",
   )
   .join("")}</summary>${healthPanel(runs)}
 <details class="health"><summary>Discovered workflows · inferred from tool calls</summary>
 ${discover(runs)
   .slice(0, 30)
   .map(
     (f) =>
       `<p><b>${esc(f.label)}</b> · ${f.flagged}/${f.runs} flagged · ${f.paths.length} paths<br>${f.paths
         .slice(0, 5)
         .map(
           (p) => esc(p.steps.join(" → ") || "No tool calls") + " × " + p.count,
         )
         .join("<br>")}</p>`,
   )
   .join("")}</details></details>
 ${groups
   .slice(0, 30)
   .map(
     (g) =>
       `<button class="result" data-run="${runs.findIndex((r) => r.traceId === g.traces[0])}"><span><b>${esc(g.title)}</b> · ${esc(g.component)} · ${esc(g.workflow)}</span><span class="sev sev-${g.severity}">${g.severity} · <b>${g.traces.length}</b>${icon("out")}</span></button>${reachDetails(runs, g)}${correctionDetails(g, proposed)}`,
   )
   .join("")}`;
}
function diffRows() {
  if (!local.candidate.length) return "";
  const result = gate(local.base, local.candidate);
  const outcome = local.contract
    ? verifyContract(local.candidate, local.contract)
    : null;
  const violations = outcome?.violations ?? [];
  result.pass = result.pass && !violations.length;
  const fixed = result.rows.filter((x) => x.delta === "fixed").length;
  const uncovered = local.candidate.filter(
    (r) => !r.spans.some((s) => s.passed != null),
  ).length;
  const failures = result.rows.filter((x) => x.issues.length);
  return `<h2>${result.pass ? "Checks clear" : "Hold release"} · ${fixed} fixed · ${failures.length} blocking comparisons</h2>
 ${
   outcome
     ? `<p>Contract · ${outcome.expected} expected · ${violations.length} violations</p>${violations
         .slice(0, 20)
         .map(
           (v) =>
             `<p class="diagnostic">${esc(v.caseId)} · ${esc(v.issues.join(", "))}</p>`,
         )
         .join("")}`
     : "<p>Exploratory comparison. Add an outcome contract for release review.</p>"
 }
  ${uncovered ? `<p class="diagnostic">${uncovered} candidate runs have no business checks. Verify the outcome before release.</p>` : ""}
 ${failures
   .slice(0, 30)
   .map(
     (x) =>
       `<p class="diagnostic">${esc(x.workflow)} / ${esc(x.caseId)} · ${esc(x.issues.join(", "))}</p>`,
   )
   .join("")}`;
}
function timeline(run) {
  const flagged = new Set(run.findings.map((f) => f.span));
  return `<h3>${esc(run.workflow)} · ${esc(run.version)}</h3>
 <p>Trace ${esc(run.traceId)} · Case ${esc(run.caseId ?? "unpaired")}</p>
 ${run.findings.map((f) => `<p class="diagnostic sev-${esc(f.severity)}"><b>${esc(f.title)}</b> · Span ${esc(f.span)}${f.source ? " · <code>" + esc(f.source) + "</code>" : ""}${f.related ? " after " + esc(f.related) : ""}<br><span class="fix">${esc(f.fix)}</span></p>`).join("")}
 <table aria-label="Imported trace"><thead><tr><th>Span</th><th>Action</th><th>Result</th><th>Time</th></tr></thead>
 <tbody>${run.spans.map((s) => `<tr class="${flagged.has(s.id) ? "diff" : ""}${s.kind === "ledger" ? " receipt" : ""}"><td>${s.parent ? esc(s.parent) + " → " : ""}${esc(s.id)}</td><td><details><summary>${s.kind === "ledger" ? "Provider receipt · " : ""}${esc(s.name)}</summary><pre>${esc(JSON.stringify(s, null, 2))}</pre></details></td><td${s.status === "ok" && s.passed !== false ? "" : ' class="odd"'}>${esc(s.status)}${s.passed === false ? " · failed check" : ""}</td><td>${s.ms == null ? "—" : s.ms.toFixed(1) + " ms"}</td></tr>`).join("")}</tbody></table>`;
}
function inspector(runs) {
  const trace = runs[local.selected];
  const display = local.preview ?? trace;
  return `<details class="explore" id="inspect"><summary>Inspect a trace step by step</summary><div class="row"><h2>Inspect trace</h2><select id="trace-index" aria-label="Trace">${runs.map((r, i) => `<option value="${i}" ${r === trace ? "selected" : ""}>${esc(r.caseId ?? r.traceId)} · ${r.findings.length} findings</option>`).join("")}</select></div>
 <div id="timeline" tabindex="-1">${local.preview ? "<b>Injected event · Later steps unchanged</b>" : ""}${timeline(display)}</div>
 <div class="row"><select aria-label="Target span" id="target">${trace.spans.map((s, i) => `<option value="${i}" ${local.preview && i === local.injected.index ? "selected" : ""}>${esc(s.id)} · ${esc(s.name)}</option>`).join("")}</select>
 <select id="fault" aria-label="Fault">${faults.map((f) => `<option ${local.preview && f === local.injected.fault ? "selected" : ""}>${f}</option>`).join("")}</select>
 <button id="inject-fault">Inject event</button><button id="restore">Restore</button></div>
 <p>Event injection edits a copy for diagnosis. Use the chaos CLI to run agent logic with failing tools.</p>
 <button class="plain" id="download-trace">${icon("down")}Download regression fixture</button></details>`;
}
function downloadFixture() {
  const active = local.candidate.length ? local.candidate : local.base;
  const a = document.createElement("a");
  a.download = "regression.json";
  a.href =
    "data:application/json;charset=utf-8," +
    encodeURIComponent(
      JSON.stringify(fixture(local.preview ?? active[local.selected]), null, 2),
    );
  a.click();
}
function preview(root, runs) {
  const index = Number(root.querySelector("#target").value);
  const run = runs[local.selected],
    name = run.spans[index].name;
  const occurrence = run.spans
    .slice(0, index + 1)
    .filter((s) => s.name === name).length;
  const fault = root.querySelector("#fault").value;
  local.preview = diagnose(inject(run, name, fault, occurrence));
  local.injected = { index, fault };
}
function loadBatch(slot, source) {
  local.recorded = false;
  local.provider = null;
  if (slot === "base") local.names = {};
  if (slot === "ledger") {
    const key = local.candidate.length ? "candidate" : "base";
    local[key] = reconcile(local[key], JSON.parse(source)).map((r) =>
      diagnose(r),
    );
    local.preview = null;
    return;
  }
  if (slot === "candidate") delete local.names.ledger;
  if (slot === "contract") {
    const contract = JSON.parse(source);
    verifyContract(local.candidate, contract);
    local.contract = contract;
    return;
  }
  if (slot === "base") local.contract = null;
  const rows = parseTraces(source).map((r) => diagnose(r));
  if (slot === "candidate") gate(local.base, rows);
  else local.candidate = [];
  local[slot] = rows;
  local.selected = Math.max(
    0,
    rows.findIndex((r) => r.findings.length),
  );
  local.preview = null;
}
function recordedPanel() {
  if (!local.recorded) return "";
  const report = JSON.parse(recording["experiment.json"]);
  const labels = {
    baseline: "Blind retry",
    hold: "Stop on timeout",
    recovery: "Reconcile",
  };
  const rows = Object.entries(labels).map(([key, label]) => {
    const s = report[key];
    return `<tr><td>${label}</td><td${s.duplicateRuns ? ' class="bad"' : ""}>${s.duplicateRuns}</td><td${s.contractFailures ? ' class="bad"' : ""}>${s.contractFailures}</td><td>${s.tools}</td></tr>`;
  });
  return `<h2>One booking per request</h2>
 <p>Recorded simulation · Timeout before commit, lost reply after commit and a clean control.</p>
 <table aria-label="Recovery experiment"><thead><tr><th>Policy</th><th>Duplicate runs</th><th>Failed cases</th><th>Calls</th></tr></thead><tbody>${rows.join("")}</tbody></table>
 <p>Blocking retries left one customer without a booking. A provider lookup resolved the ambiguity.</p>
 <details class="health"><summary>Generated recovery adapter</summary><pre>${esc(recording["recovery.mjs.txt"])}</pre></details>
 <button id="original-trial" aria-pressed="${!local.candidate.length}">Inspect original</button> <button id="recovered-trial" aria-pressed="${!!local.candidate.length}">Inspect recovery</button>`;
}
function openTrial(original) {
  loadBatch("base", recording["original.jsonl"]);
  if (!original) {
    loadBatch("candidate", recording["recovered.jsonl"]);
    loadBatch("contract", recording["outcomes.json"]);
  }
  local.selected = 1;
  local.recorded = true;
}
function providerPanel() {
  if (!local.provider) return "";
  const counts = (code) =>
    local.base.filter((r) => r.findings.some((f) => f.code === code)).length;
  return `<section class="proof"><h2>Can we prove a duplicate?</h2>
 <p>36 recorded SDK runs · Local SQLite provider · Injected timeout errors</p>
 <div class="proof-switch"><button id="raw-proof" aria-pressed="${local.provider === "raw"}">SDK only</button>
 <button id="joined-proof" aria-pressed="${local.provider === "joined"}">Add provider receipts</button></div>
 <p class="figs ${local.provider}${local.fresh ? " fresh" : ""}"><b><span><i>${counts("blind-retry")}</i> blind retries</span> · <span><i>${counts("duplicate-effect")}</i> confirmed duplicate runs</span></b></p>
 <p>${local.provider === "raw" ? "A missing reply hides the first receipt. Zero confirmed duplicates leaves the actual outcome unknown." : "The provider stored six duplicate bookings. Ledger rows below are later evidence, unavailable to the agent at decision time."}</p></section>`;
}
function providerDemo(joined) {
  loadBatch("base", recording["traces.jsonl"]);
  local.provider = joined ? "joined" : "raw";
  if (joined)
    local.base = reconcile(
      local.base,
      JSON.parse(recording["ledger.json"]),
    ).map((r) => diagnose(r));
  local.selected = 1;
}
function resetWorkspace() {
  Object.assign(local, {
    base: [],
    candidate: [],
    selected: 0,
    recorded: false,
    provider: null,
    contract: null,
    preview: null,
    names: {},
  });
}
function remember(root) {
  const open = new Set(
    [...root.querySelectorAll(".workspace details[open]")].map(
      (d) => d.querySelector("summary")?.textContent,
    ),
  );
  const active = document.activeElement;
  const focus = active?.id;
  const file = active?.dataset?.file;
  return () => {
    for (const d of root.querySelectorAll(".workspace details"))
      if (open.has(d.querySelector("summary")?.textContent)) d.open = true;
    const next = focus
      ? document.getElementById(focus)
      : file
        ? root.querySelector('[data-file="' + file + '"]')
        : null;
    next?.focus({ preventScroll: true });
  };
}
function applyWorkspaceAction(root, runs, btn) {
  if (["trial", "original-trial", "recovered-trial"].includes(btn.id))
    openTrial(btn.id === "original-trial");
  if (["provider", "raw-proof", "joined-proof"].includes(btn.id)) {
    providerDemo(btn.id === "joined-proof");
    local.fresh = true;
  }
  if (btn.id === "sample") loadBatch("base", sampleRun(false));
  if (btn.id === "sample-fix") loadBatch("candidate", sampleRun(true));
  if (btn.id === "clear") resetWorkspace();
  if (btn.id === "inject-fault") preview(root, runs);
  else local.preview = null;
  if (btn.dataset.run) local.selected = Number(btn.dataset.run);
}
function wireWorkspace(root, runs) {
  const box = root.querySelector(".workspace");
  box.onchange = async ({ target }) => {
    try {
      local.error = "";
      if (target.dataset.file) {
        const file = target.files[0];
        if (!file) return;
        if (file.size > 16000000) throw Error("Choose a file up to 16 MB");
        const source = await file.text();
        if (!box.isConnected) return;
        loadBatch(target.dataset.file, source);
        local.names[target.dataset.file] = file.name ?? "Loaded";
      } else if (target.id === "trace-index") {
        local.selected = Number(target.value);
        local.preview = null;
      } else return;
    } catch (e) {
      if (!box.isConnected) return;
      resetWorkspace();
      local.error = e.message;
    }
    const restore = remember(root);
    root.removeAttribute("data-enter");
    mountWorkspace(root);
    restore();
  };
  box.onclick = (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    e.stopPropagation();
    if (btn.id === "download-trace") return downloadFixture();
    local.error = "";
    try {
      applyWorkspaceAction(root, runs, btn);
    } catch (err) {
      local.error = err.message;
    }
    const restore = remember(root);
    root.removeAttribute("data-enter");
    mountWorkspace(root);
    restore();
    if (btn.id === "clear") root.querySelector("#provider").focus();
    local.fresh = false;
    reveal(root, btn);
  };
}
// A chosen trace opens the folded inspector and takes focus.
function reveal(root, btn) {
  const opens = [
    "inject-fault",
    "restore",
    "original-trial",
    "recovered-trial",
  ];
  const fold = root.querySelector("#inspect");
  if (fold && (btn.dataset.run || opens.includes(btn.id))) fold.open = true;
  if (btn.dataset.run || btn.id === "inject-fault")
    root.querySelector("#timeline")?.focus();
}
export function mountWorkspace(root) {
  // Open on the recorded lost reply so the first screen is never blank.
  if (!local.opened) providerDemo(true);
  local.opened = true;
  const runs = local.candidate.length ? local.candidate : local.base;
  root.innerHTML = `<section class="workspace"><h1>Where did the agent fail?</h1>
 ${providerPanel()}
 ${recordedPanel()}
 <div class="row own"><p>Open a Faultdeck JSONL or OpenTelemetry JSON export. Files stay in this tab. Compare by workflow and case ID using default limits.</p>${runs.length ? '<button id="clear">Clear data</button>' : ""}</div>
 <div class="row tools">${selectFile("base", "Open baseline")}${local.base.length ? selectFile("candidate", "Compare candidate") : ""}
 ${local.candidate.length ? selectFile("contract", "Outcome contract") : ""}
 ${runs.length && !local.provider && !local.recorded ? selectFile("ledger", local.candidate.length ? "Candidate receipts" : "Baseline receipts") : ""}
 <button id="provider">Trace a lost reply</button>
 <button id="trial">Compare three policies</button>
 <button id="sample">Try booking incident</button>
 ${local.base[0]?.traceId === "booking-demo" ? '<button id="sample-fix">Compare recovery</button>' : ""}
 </div>
 <p role="alert">${esc(local.error)}</p>
 ${runs.length ? diffRows() + summaryRows(runs, local.candidate.length ? "Candidate" : "Baseline") + inspector(runs) : ""}
 </section>`;
  wireWorkspace(root, runs);
}
