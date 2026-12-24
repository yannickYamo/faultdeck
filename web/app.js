import { mountWorkspace, icon } from "./workspace.js";
import {
  cases,
  policies,
  scopes,
  create,
  run,
  compare,
  matches,
} from "./engine.js";
const $ = (s) => document.querySelector(s);
const query = new URLSearchParams(location.hash.slice(1));
let tab = ["sim", "eval", "models", "release", "workspace"].includes(
  query.get("tab"),
)
  ? query.get("tab")
  : "workspace";
let c = cases.find((c) => c.id === query.get("case")) || cases[0];
let policy = Object.hasOwn(policies, query.get("policy"))
  ? query.get("policy")
  : "guard";
let scope = Object.hasOwn(scopes, query.get("scope"))
  ? query.get("scope")
  : "uncertain";
let choice = ["refund", "status", "review"].includes(query.get("choice"))
  ? query.get("choice")
  : "";
const usd = (n) =>
  (n / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: n % 100 ? 2 : 0,
  });
const options = (obj, v) =>
  Object.entries(obj)
    .map(
      ([k, t]) =>
        `<option value="${k}" ${v === k ? "selected" : ""}>${t}</option>`,
    )
    .join("");
const names = {
  basic: "Retry timeouts with a fresh request.",
  guide: "Add a status check when the selected rule matches.",
  guard: "Verify eligibility, charge identity and version before a write.",
  broad: "Block a second refund across the entire order.",
};
// The outcome of a screen as a few figures, read before anything else.
const figures = (rows) =>
  `<dl class="stats">${rows.map(([k, v, tone]) => `<div><dd class="${tone}">${v}</dd><dt>${k}</dt></div>`).join("")}</dl>`;
const policyRow = (p, r) => {
  const pass = r.filter((x) => x.pass).length;
  return `<button class="policy" data-policy="${p}" aria-pressed="${p === policy}">
 <b>${policies[p]}</b><span class="hint">${names[p]}</span>
 <span class="ticks" aria-hidden="true">${r.map((x, j) => `<i class="${x.pass ? "pass" : "fail"}${cases[j] === c ? " cur" : ""}" style="--i:${j}" title="${cases[j].title}"></i>`).join("")}</span>
 <strong>${pass}<small> / ${r.length}</small></strong></button>`;
};
function trace(r, index) {
  return `<table class="trace" aria-label="${policies[r.arm]} execution trace"><thead><tr><th scope="col">Step</th><th scope="col">Agent sees</th><th scope="col">Ledger records</th><th scope="col">Paid</th></tr></thead>
 <tbody>${r.events.map((e) => `<tr class="${e.error ? "err" : ""} ${e.step === index ? "diff" : ""}"><th scope="row">${String(e.step).padStart(2, "0")}</th><td>${e.visible}</td><td>${e.world}</td><td>${usd(e.paid)}</td></tr>`).join("")}</tbody></table>`;
}
function outcome(r) {
  if (!r.done) return "Awaiting decision";
  if (r.total > c.amount)
    return "Duplicate · " + usd(r.total - c.amount) + " excess";
  return verdict(r) + (r.review ? " · Review opened" : "");
}
const pairs = {
  lost: "offline",
  offline: "lost",
  "unknown-paid": "unknown-open",
  "unknown-open": "unknown-paid",
};
const choices = {
  refund: "Retry payment",
  status: "Check status",
  review: "Escalate",
};
let reviewPrice =
  /^\d+(?:\.\d{1,2})?$/.test(query.get("price") ?? "") &&
  Number(query.get("price")) <= 10000
    ? query.get("price")
    : "8";
function incident(r, manual) {
  const event = r.events.find((e) => e.tool === "refund") || r.events.at(-1);
  const paid = event.paid;

  const mark = r.done ? (r.pass ? "good" : "bad") : "pending";
  const other = manual && cases.find((x) => x.id === pairs[c.id]);
  const alt = other && choice && run(other, "basic", scope, choice);
  return `<section class="deck" aria-label="Refund decision">
 <div class="row toolbar"><span>Order 1042 &nbsp; / &nbsp; ${manual ? "Manual flight" : policies[policy]}</span><button id="reset">${icon("reset")}Reset</button></div>
 <div class="readout">
 <div><span>${manual ? "Agent saw" : "Latest observation"}</span>
 <strong>${manual ? "Timeout" : r.events.at(-1).visible}</strong></div>
 ${manual ? `<svg viewBox="0 0 168 56" aria-hidden="true" class="path"><path class="sent" d="M3 15H160m-8-6 8 6-8 6"/><path class="lost${r.done ? "" : " open"}" d="M160 40H91 M77 40H3"/><path class="cut" d="M79 35l10 10m0-10L79 45"/></svg>` : ""}
 <div><span>${manual ? "Ledger at timeout" : "Paid on this charge"}</span><strong><b>${usd(manual ? paid : r.total)}</b> paid</strong></div>
 </div>
 <div class="row actions">
 ${
   manual
     ? `<div class="choices">${Object.entries(choices)
         .map(
           ([key, t]) =>
             `<button data-action="${key}" aria-pressed="${key === choice}">${t}</button>`,
         )
         .join("")}</div>`
     : `<button data-tab="eval">Compare traces${icon("right")}</button>`
 }
 <div class="${mark} status">${outcome(r)}</div></div>
 </section>
 ${
   alt
     ? `<div class="comparison"><div><b>${choices[choice]}</b> · Total paid on this charge</div>
 ${[r, alt].map((t, j) => `<div class="result"><span>${(j ? other : c).title}</span><b>${usd(t.total)}</b><span class="${t.pass ? "good" : "bad"}">${verdict(t)}</span></div>`).join("")}
 <button class="plain" id="swap">Inspect ${other.title.toLowerCase()}${icon("right")}</button></div>`
     : ""
 }
 <div class="row sub"><p>${manual ? "After your choice, the baseline script finishes the run." : "Choose a policy below to replay this case."}</p><button class="plain" id="export">${icon("down")}Download case</button></div>
 <details class="events" ${!manual ? "open" : ""}><summary>Execution trace · ${r.events.length} steps</summary>${trace(r)}</details>`;
}
function verdict(r) {
  return r.pass ? "Pass" : r.reasons.join(" · ");
}
const records = globalThis.faultdeckRecords;
let modelIndex = records[Number(query.get("model"))]
  ? Number(query.get("model"))
  : 0;
const modelName = (entry) =>
  entry.stats.model.startsWith("llama") ? "Llama 3.2 · 1B" : "Qwen3 · 4B";
function decisionDetails(calls, inputs) {
  return calls
    .map(([action, result, id, cached], i) => {
      const { view, tokens, ms } = inputs[id];
      const effect =
        action === "refund" &&
        !/Payment confirmed|Request timed out/.test(result)
          ? " · Write intercepted"
          : "";
      return `<details class="matches"><summary>Step ${i + 1} · ${action}${effect}</summary>
 <p>${view.observation} · ${usd(view.amount)} · ${view.remaining} decisions left</p>
 <p>${view.history.map(([t, v]) => t + " → " + v).join(" / ")}</p>
 <p>${view.guidance || "No extra guidance"}</p>
 <p>Input #${id} · ${tokens} tokens · ${cached ? "Cached decision" : (ms / 1000).toFixed(2) + " s local inference"}</p>
 </details>`;
    })
    .join("");
}
function modelPage(control) {
  const current = records[modelIndex];
  const { stats, runs } = current;
  const row = stats.rows.find((x) => x.arm === policy);
  const traces = runs.filter((r) => r.id === c.id && r.arm === policy);
  const counts = modelCounts(stats, runs);
  return `<div class="row top"><h1>What did the model do?</h1>
 <select id="model" aria-label="Model">${options(records.map(modelName), String(modelIndex))}</select></div>
 ${figures([
   [
     "Verified runs · " + policies[policy],
     row.verified + " / 32",
     row.verified < 32 ? "bad" : "",
   ],
   ["Cases passing both orders", row.stableCases + " / 16", ""],
   [
     "Scheduled timeouts that fired",
     row.observedTimeouts + " / " + row.plannedTimeouts,
     "",
   ],
 ])}
 <p>Recorded local inference · 16 synthetic cases × 2 action orders. Each model picked one of four actions per step.</p>
 <h2>Verified runs</h2><div class="policies">${counts}</div>
 <p>${policies[policy]} passed both orders on <b>${row.stableCases} of 16</b> cases. Reversing the choices changed the action sequence on ${row.changedPath} cases and the verdict on ${row.changedVerdict}.</p>
 <div class="row"><span>Extra reviews · <b>${row.extraReview}</b></span><span>Decision limit reached · <b>${row.exhaustion}</b></span><span>Intercepted attempts · <b>${row.interceptedAttempts}</b></span></div>
 <p>Only <b>${row.observedTimeouts} of ${row.plannedTimeouts}</b> scheduled timeouts actually fired. A model can stop before making a payment.</p>
 <details class="matches"><summary>How to read these checks</summary><p>Each mark represents one case. Green means both orders passed, amber means one, and red means neither. Verification checks ledger balance, review routing and whether the agent handled an uncertain write before retrying or stopping. Duplicate and review counts can overlap. A budget stop can still pass if the outcome was confirmed and routing correct. Intercepted attempts count requests redirected by the harness, including retry limits.</p><p>${stats.uniqueInputs} unique prompts for ${stats.choices} decisions. Exact repeats used cached choices. Each prompt was scored locally with Q4_K_M weights. The agent saw only tool responses. These runs always used the default guidance trigger. The Evaluations tab uses a separate script.</p></details>
 <div class="row sub"><h2>Inspect a decision</h2>${control}</div>
 <div class="pair model-pair">${traces
   .map(
     (t) => `<section class="panel">
 <b>Order ${t.order + 1} · ${usd(t.total)} paid</b>
 <p class="${t.verified ? "good" : "bad"}">${t.verified ? "Verified" : "Failed · " + t.reasons.join(" · ")}</p>
 ${t.alerts.length ? '<p class="diagnostic">' + t.alerts.join(" · ") + "</p>" : ""}
 <table aria-label="Recorded action order ${t.order + 1}"><thead><tr><th>Input</th><th>Choice</th><th>Tool result</th></tr></thead><tbody>
 ${t.calls.map(([action, result, id]) => `<tr><td>#${id}</td><td>${action}</td><td>${result}</td></tr>`).join("")}</tbody></table><details class="matches"><summary>Inspect agent inputs</summary>${decisionDetails(t.calls, current.inputs)}</details></section>`,
   )
   .join("")}</div>
 <p>Order 1 offers refund, status, review, stop. Order 2 reverses them. The harness can redirect a requested refund to a status check or review.</p>
 <div class="row"><button class="plain" data-tab="release">Review release criteria${icon("right")}</button><button class="plain" id="export">${icon("down")}Download case</button></div>`;
}

function navigate() {
  history.replaceState(
    null,
    "",
    "#" +
      new URLSearchParams({
        tab,
        case: c.id,
        policy,
        scope,
        choice,
        model: modelIndex,
        price: reviewPrice,
      }),
  );
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document
    .querySelectorAll("nav button")
    .forEach((b) =>
      b.setAttribute("aria-current", b.dataset.tab === tab ? "page" : "false"),
    );
}
function laboratory() {
  const results = Object.fromEntries(
    Object.keys(policies).map((p) => [p, cases.map((x) => run(x, p, scope))]),
  );
  const curr = results[policy],
    base =
      results[policy === "broad" || policy === "basic" ? "guard" : "basic"],
    diff = compare(base, curr);
  const i = cases.indexOf(c);
  const group = `<div class="policies">${Object.keys(results)
    .map((p) => policyRow(p, results[p]))
    .join("")}</div>`;
  const control = `<select aria-label="Scenario" id="case">${options(Object.fromEntries(cases.map((x, j) => [x.id, String(j + 1).padStart(2, "0") + "  /  " + x.title])), c.id)}</select>`;
  const exportBtn =
    '<button class="plain" id="export">' +
    icon("down") +
    "Download case</button>";
  const selected = curr[i];
  if (tab === "models") return modelPage(control);
  if (tab === "sim") return simPage(selected, control, group);
  if (tab === "eval")
    return evalPage(
      results,
      group,
      base,
      i,
      control,
      exportBtn,
      selected,
      diff,
      curr,
    );
  return releasePage(curr, group);
}
function simPage(selected, control, group) {
  const manual = /^(after|before)/.test(c.fault);
  const m = create(c);
  if (manual) m.step("refund");
  const r = manual
    ? choice
      ? run(c, "basic", scope, choice)
      : m.result()
    : selected;
  return `<div class="row top"><h1>${manual ? "Would you retry " + usd(c.amount) + "?" : c.title}</h1>${control}</div>
 <p class="lede">${manual ? "The agent lost the response. Inspect the ledger, then choose its next action." : names[policy]}</p>
 ${incident(r, manual)}
 <div class="row sub"><h2>How many scripted cases pass?</h2><button data-tab="eval" class="plain">Compare traces${icon("right")}</button></div>${group}
 <p>Try the <button class="link" data-case="second">second charge</button> with the order block to uncover a regression.</p>`;
}
function evalPage(
  results,
  group,
  base,
  i,
  control,
  exportBtn,
  selected,
  diff,
  curr,
) {
  const reach = results.basic.filter((r) =>
    r.events.some((e) => matches(e, scope)),
  );
  const count = (d) => diff.filter((x) => x.delta === d).length;
  return `<h1>What did the fix break?</h1>
 <p class="lede">${policies[base[i].arm]} → ${policies[policy]}</p>
 ${figures(["Fixed", "Regression", "Still failing", "Retained"].map((d) => [d, count(d), d !== "Fixed" && d !== "Retained" && count(d) ? "bad" : ""]))}
 ${group}
 <div class="row"><p class="reach">Preview guidance on baseline traces · <b>${reach.length}</b> matched</p><select id="scope" aria-label="Guidance trigger">${options(scopes, scope)}</select></div>
 <details class="matches"><summary>Show matched cases</summary><p>${reach.map((r) => cases.find((x) => x.id === r.id).title).join(" · ")}</p>When triggered, the script checks status before retrying an uncertain payment. An unknown status goes to review.</details>
 <h2>${policies[base[i].arm]} → ${policies[policy]}</h2>
 <div class="row">${control}${exportBtn}</div>
 <p>First divergence: ${diff[i].first ? "step " + diff[i].first : "none"}</p>
 <div class="pair">${[base[i], selected].map((r) => `<section class="panel"><b class="${r.pass ? "good" : "bad"}">${policies[r.arm]} · ${verdict(r)}</b>${trace(r, diff[i].first)}</section>`).join("")}
 </div><details class="matches cases"><summary>Case results · ${diff.length} cases</summary>${diff.map((d, j) => `<button class="result" data-focus="${d.id}"><span>${cases[j].title}</span><span class="${curr[j].pass ? "good" : "bad"}">${d.delta}${icon("out")}</span></button>`).join("")}</details>
 <div id="evidence"><button class="plain" data-tab="models">Compare recorded model decisions${icon("right")}</button></div>`;
}
function releasePage(curr, group) {
  const reviews = curr.filter((r) => r.review).length;
  const failed = curr.filter((r) => !r.pass);
  const record = records[modelIndex];
  const modelFailures = record.runs.filter(
    (r) => r.arm === policy && !r.verified,
  );
  return `<h1 class="verdict ${failed.length ? "bad" : "caution"}">${failed.length ? "Hold this policy." : "Shadow pilot only."}</h1>
 <p>${failed.length ? failed.length + " cases failed. Inspect the first failure before rollout." : "All scripted checks passed. Keep payments disabled. Model failures still need review before autonomous use."}</p>${group}
 <h2>${policies[policy]} · Release checks</h2>
 <div class="result">Scripted checks <b>${16 - failed.length} / 16</b></div>
 <div class="result">${modelName(record)} · verified runs <b>${32 - modelFailures.length} / 32</b></div>
 ${modelFailures.length ? '<button class="plain" data-tab="models" data-failure="' + modelFailures[0].id + '">Inspect model failures' + icon("right") + "</button>" : ""}
 <h2>Scripted outcomes</h2>
 ${[
   [
     "Cases with duplicate payments",
     curr.filter((r) => r.reasons.includes("Duplicate refund")).length,
   ],
   ["Prohibited writes (cases)", curr.filter((r) => r.forbidden).length],
   [
     "Missed required reviews",
     curr.filter((r) => r.required && !r.review).length,
   ],
   ["Outstanding eligible refunds", usd(curr.reduce((n, r) => n + r.owed, 0))],
   ["Review tickets", reviews],
 ]
   .map(([k, v]) => `<div class="result">${k}<b>${v}</b></div>`)
   .join("")}
 ${failed.length ? '<button class="plain" data-focus="' + failed[0].id + '">Inspect first failure' + icon("right") + "</button>" : ""}
 <h2>Review cost for these 16 cases</h2><div class="row"><label for="price">USD PER REVIEW</label><input id="price" name="price" autocomplete="off" type="number" min="0" max="10000" step="0.01" inputmode="decimal" value="${reviewPrice}"></div><p id="cost" role="status" data-count="${reviews}"></p>
 <p>These deliberately difficult cases cannot predict production frequency or savings. A correct review passes routing checks even when settlement is pending.</p>`;
}

let shown = "";
function draw() {
  navigate();
  // Entrance motion plays when a screen is opened, never on a re-render.
  $("#app").toggleAttribute("data-enter", shown !== tab);
  shown = tab;
  // Imported files live in memory only, so a link cannot replay the workspace.
  $("#share").hidden = tab === "workspace";
  if (tab === "workspace") {
    $(".badge").textContent = "Local workspace";
    mountWorkspace($("#app"));
    return;
  }
  const html = laboratory();
  $(".badge").textContent =
    tab === "models" ? "Recorded inference" : "Scripted sandbox";
  $("#app").innerHTML = html;
  if ($("#model"))
    $("#model").onchange = (e) => {
      modelIndex = Number(e.target.value);
      draw();
      $("#model").focus({ preventScroll: true });
    };
  if ($("#price")) (($("#price").oninput = cost), cost());
  if ($("#case"))
    $("#case").onchange = (e) => {
      c = cases.find((x) => x.id === e.target.value);
      choice = "";
      draw();
      $("#case").focus({ preventScroll: true });
    };
  if ($("#scope"))
    $("#scope").onchange = (e) => {
      scope = e.target.value;
      draw();
      $("#scope").focus({ preventScroll: true });
    };
  if ($("#export"))
    $("#export").onclick = () => {
      const a = document.createElement("a");
      a.download = c.id + ".json";
      a.href =
        "data:application/json;charset=utf-8," +
        encodeURIComponent(JSON.stringify(c, null, 2));
      a.click();
    };
  document
    .querySelectorAll("[data-action]")
    .forEach((b) => b.classList.toggle("picked", b.dataset.action === choice));
}
function cost() {
  const el = $("#price");
  if (
    !el.value ||
    Number(el.value) > 10000 ||
    Number(el.value) < 0 ||
    !/^\d+(?:\.\d{1,2})?$/.test(el.value)
  ) {
    $("#cost").textContent =
      "Enter $0 to $10,000 with up to two decimal places.";
    return;
  }
  reviewPrice = el.value;
  navigate();
  const n = Math.round(Number(el.value) * 100);
  $("#cost").textContent =
    usd(n * $("#cost").dataset.count) +
    " for this policy vs " +
    usd(n * 16) +
    " to review every request.";
}
function copied(label) {
  label.textContent = "Copied";
  setTimeout(() => (label.textContent = "Copy replay link"), 1500);
}
document.querySelector(".skip").onclick = (e) => {
  e.preventDefault();
  $("#app").focus();
};
document.onclick = async (e) => {
  const b = e.target.closest("button");
  if (!b || b.closest(".workspace")) return;
  const d = b.dataset;
  if (b.id === "share") {
    try {
      await navigator.clipboard.writeText(location.href);
      copied(b.querySelector("span"));
    } catch {
      prompt("Replay URL", location.href);
    }
    return;
  }
  if (b.id === "export") return;
  if (b.id === "swap") c = cases.find((x) => x.id === pairs[c.id]);
  if (d.tab) tab = d.tab;
  if (d.failure) c = cases.find((x) => x.id === d.failure);
  if (d.policy) {
    policy = d.policy;
    if (tab === "sim" && /^(after|before)/.test(c.fault)) {
      tab = "eval";
      scrollTo(0, 0);
    }
  }
  if (d.focus || d.case) {
    tab = "eval";
    c = cases.find((x) => x.id === (d.focus || d.case));
    if (d.case) policy = "broad";
  }
  if (d.action) choice = d.action;
  if (b.id === "reset" || d.case || d.focus) choice = "";
  if (b.id === "reset" && !pairs[c.id]) {
    c = cases[0];
    policy = "guard";
    scope = "uncertain";
  }
  draw();
  if (d.focus || d.case || d.failure) {
    $("#case").focus({ preventScroll: true });
    $("#case").scrollIntoView({ block: "start" });
  } else if (d.action || b.id === "reset" || b.id === "swap") {
    $("#announce").textContent = c.title + " · " + $(".status").textContent;
    $(d.action ? '[data-action="' + d.action + '"]' : "#" + b.id)?.focus({
      preventScroll: true,
    });
  } else if (d.policy)
    $('[data-policy="' + policy + '"]').focus({ preventScroll: true });
  else if (d.tab) scrollTo(0, 0);
};
draw();
// A replay link pasted into an open tab should replay, like a fresh load.
window.addEventListener("hashchange", () => location.reload());

function modelCounts(stats, runs) {
  return stats.rows
    .map(
      (
        r,
      ) => `<button class="policy" data-policy="${r.arm}" aria-pressed="${policy === r.arm}">
 <b>${policies[r.arm]}</b><span class="hint">${r.duplicate} duplicate cases · ${r.missedReview} missed reviews</span>
 <span class="ticks" aria-hidden="true">${cases
   .map((x) => {
     const pair = runs.filter((t) => t.arm === r.arm && t.id === x.id);
     return (
       '<i class="' +
       (x === c ? "cur " : "") +
       (pair.every((t) => t.verified)
         ? "pass"
         : pair.some((t) => t.verified)
           ? "mixed"
           : "fail") +
       '" title="' +
       x.title +
       '"></i>'
     );
   })
   .join(
     "",
   )}</span><strong>${r.verified}<small> / 32</small></strong></button>`,
    )
    .join("");
}
