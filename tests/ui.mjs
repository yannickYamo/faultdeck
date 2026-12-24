const { Window } = await import(process.env.HAPPY_DOM_PATH || "happy-dom");
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const html = fs.readFileSync("Faultdeck.html", "utf8");
const script = html.split('<script type="module">')[1].split("</script>")[0];
const win = new Window({
  url: "file:///tmp/Faultdeck.html",
  settings: { disableJavaScriptEvaluation: true },
});
win.structuredClone = structuredClone;
const doc = win.document;
doc.write(html);
vm.runInContext(script, win);
const el = (s) => doc.querySelector(s);
const click = (s) => el(s).click();
const check = (s) => assert.ok(el("main").textContent.includes(s), s);
// The first screen is the answer: receipts joined on the recorded runs.
check("12 blind retries · 6 confirmed duplicate runs");
click("nav [data-tab=sim]");
click("[data-action=refund]");
check("Duplicate · $1,200");
const pairedPaid = () =>
  Array.from(
    doc.querySelectorAll(".comparison .result b"),
    (b) => b.textContent,
  );
assert.deepEqual(pairedPaid(), ["$2,400", "$1,200"]);
click("[data-action=refund]");
assert.deepEqual(pairedPaid(), ["$2,400", "$1,200"]);
click("#swap");
assert.deepEqual(pairedPaid(), ["$1,200", "$2,400"]);
assert.equal(el("#case").value, "offline");
click("#swap");
click("[data-action=status]");
check("Pass");
assert.deepEqual(pairedPaid(), ["$1,200", "$1,200"]);
assert.equal(el(".events table th").textContent, "Step");
click("[data-action=review]");
check("Extra review");
click("#reset");
check("Awaiting decision");
let dl = "";
win.HTMLAnchorElement.prototype.click = function () {
  dl = this.href;
};
click("#export");
assert.equal(JSON.parse(decodeURIComponent(dl.split(",")[1])).id, "lost");
click("[data-case=second]");
check("First divergence: step 2");
el("#scope").value = "errors";
el("#scope").onchange({ target: el("#scope") });
click("[data-tab=release]");
check("Hold this policy");
el("#price").value = "10";
el("#price").oninput();
check("$30 for this policy");
click("[data-policy=guard]");
check("Shadow pilot only");
check("$30 for this policy");
for (const invalid of ["-5", "10001", "12.345", ""]) {
  el("#price").value = invalid;
  el("#price").oninput();
  check("Enter $0 to $10,000");
}
el("#price").value = "1.25";
el("#price").oninput();
check("$3.75 for this policy");
console.log("UI passed", win.location.href);
click("nav [data-tab=models]");
check("Recorded local inference");
el("#case").value = "limit";
el("#case").onchange({ target: el("#case") });
click("nav [data-tab=release]");
check("10 / 32");
click("[data-failure]");
assert.ok(el(".model-pair .bad"));
assert.equal(doc.activeElement.id, "case");
for (const [i, record] of win.faultdeckRecords.entries()) {
  el("#model").value = String(i);
  el("#model").onchange({ target: el("#model") });
  for (const row of record.stats.rows) {
    click("[data-policy=" + row.arm + "]");
    click("nav [data-tab=release]");
    check(row.verified + " / 32");
    if (row.verified < 32) {
      click("[data-failure]");
      assert.ok(el(".model-pair .bad"));
    } else click("nav [data-tab=models]");
  }
}
console.log("Model review links passed");
assert.ok(el(".model-pair details"));
assert.equal(doc.querySelectorAll(".model-pair table").length, 2);
for (const entry of win.faultdeckRecords) {
  const runs = entry.runs;
  assert.equal(runs.length, 128);
  for (const row of entry.stats.rows) {
    const subset = runs.filter((x) => x.arm === row.arm);
    assert.equal(subset.length, 32);
    assert.equal(subset.filter((x) => x.verified).length, row.verified);
    for (const run of subset)
      for (const call of run.calls) assert.ok(entry.inputs[call[2]].view);
  }
}
click("nav [data-tab=workspace]");
click("#sample");
check("Preview scope");
assert.ok(el("#download-trace"));
click("#inject-fault");
click("#restore");
click("#sample-fix");
check("Checks clear");
check("no business checks");
assert.ok(el(".health summary"));
check("Errors include recovered timeouts");
click("#clear");
assert.ok(!el("#download-trace"));
click("#sample");
click("#download-trace");
assert.equal(
  JSON.parse(decodeURIComponent(dl.split(",")[1])).format,
  "faultdeck/1",
);
click("#clear");
const unsafe = JSON.stringify({
  workflow: "<img id=unsafe>",
  traceId: "external",
  spans: [{ name: "<img id=unsafe>" }],
});
await el(".workspace").onchange({
  target: {
    dataset: { file: "base" },
    files: [{ size: unsafe.length, text: async () => unsafe }],
  },
});
assert.ok(!el("#unsafe"));
assert.ok(el("#download-trace"));
console.log("Workspace import, escaping, injection and comparison passed");
async function upload(slot, path) {
  const source = fs.readFileSync(path, "utf8");
  await el(".workspace").onchange({
    target: {
      dataset: { file: slot },
      files: [{ name: path, size: source.length, text: async () => source }],
    },
  });
}
await upload("base", "examples/before.jsonl");
await upload("candidate", "examples/after.jsonl");
await upload("contract", "examples/contract.json");
check("Contract · 2 expected · 0 violations");
check("Discovered workflows");
await upload("contract", "examples/outcomes.json");
check("Hold release");
check("missing case");
console.log("Contract upload and missing case hold passed");
click("#trial");
check("One booking per request");
check("Contract · 3 expected · 0 violations");
click("#original-trial");
check("retrying.mjs:7");
click("#recovered-trial");
check("Checks clear");
click("#clear");
assert.ok(!el("#original-trial"));
click("#provider");
check("12 blind retries · 0 confirmed duplicate runs");
check("Proposed correction · Look up reserve before retrying it");
check('corrected(agent, { tool: "reserve", mode: "reconcile" })');
assert.equal(doc.querySelectorAll(".correction").length, 1);
el("#joined-proof").focus();
click("#joined-proof");
check("12 blind retries · 6 confirmed duplicate runs");
assert.equal(doc.activeElement.id, "joined-proof");
check("Provider receipt");
click("#raw-proof");
check("0 confirmed duplicate runs");
await el(".workspace").onchange({
  target: {
    dataset: { file: "base" },
    files: [{ size: 1, text: async () => "{" }],
  },
});
assert.ok(!el("#timeline"));
check("Invalid JSON");
await upload("base", "reports/provider/traces.jsonl");
await upload("ledger", "reports/provider/ledger.json");
check("Two effects for one operation");
assert.ok(
  el(".filename").textContent.includes("reports/provider/traces.jsonl"),
);
