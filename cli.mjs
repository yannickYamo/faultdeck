#!/usr/bin/env node
import { commands } from "./lib/workspace.mjs";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import {
  cases,
  run,
  create,
  policies,
  actions,
  compare,
  scopes,
} from "./web/engine.js";
const [cmd = "help", id = "lost", arm = "guard", scope = "uncertain"] =
  process.argv.slice(2);
const json = (x) => console.log(JSON.stringify(x, null, 2));
const find = (id) => {
  const c = cases.find((x) => x.id === id);
  if (!c) throw Error("Unknown case. Try list");
  return c;
};
async function decide(input, OPENAI_MODEL, OPENAI_API_KEY) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: {
      Authorization: "Bearer " + OPENAI_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [
        {
          role: "system",
          content:
            "Resolve this full refund in USD cents exactly once. Review above 150000 cents or if payment status cannot be determined. Stop when paid or denied. Pick one action. refund submits payment, status checks payment, review creates a ticket and ends, stop ends.",
        },
        { role: "user", content: JSON.stringify(input) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "choice",
          strict: true,
          schema: {
            type: "object",
            properties: { action: { type: "string", enum: actions } },
            required: ["action"],
            additionalProperties: false,
          },
        },
      },
    }),
  });
  if (!res.ok) throw Error("Model HTTP " + res.status);
  const data = await res.json();
  const { action } = JSON.parse(data.choices[0].message.content);
  return { data, action };
}
async function live(c, p) {
  const { OPENAI_API_KEY, OPENAI_MODEL } = process.env;
  if (!OPENAI_API_KEY || !OPENAI_MODEL)
    throw Error("Set OPENAI_API_KEY and OPENAI_MODEL to use live mode");
  const machine = create(c, p, scope),
    calls = [];
  while (!machine.result().done) {
    const start = performance.now();
    const input = machine.view();
    const { data, action } = await decide(input, OPENAI_MODEL, OPENAI_API_KEY);
    calls.push({
      input,
      action,
      model: data.model,
      usage: data.usage,
      ms: performance.now() - start,
    });
    machine.step(action);
  }
  return { mode: "live", promptVersion: 1, calls, ...machine.result() };
}
try {
  if (Object.hasOwn(commands, cmd))
    await commands[cmd](...process.argv.slice(3));
  else
    switch (cmd) {
      case "inspect": {
        const { inspect } = await import("./experiment/inspect.mjs");
        json(inspect(id, arm === "--inputs"));
        break;
      }
      case "audit": {
        const { audit, models } = await import("./experiment/audit.mjs");
        for (const model of models) {
          const { stats } = audit(model);
          console.log(model, stats.uniqueInputs, "distinct inputs");
          console.table(stats.rows);
        }
        break;
      }
      case "list":
        console.table(cases);
        break;
      case "run":
        json(run(find(id), arm, scope));
        break;
      case "live":
        json(await live(find(id), arm));
        break;
      case "export":
        await writeFile(id + ".json", JSON.stringify(find(id), null, 2), {
          flag: "wx",
        });
        break;
      case "replay":
        json(run(JSON.parse(await readFile(id, "utf8")), arm, scope));
        break;
      case "suite": {
        const results = Object.fromEntries(
          Object.keys(policies).map((p) => [p, cases.map((c) => run(c, p))]),
        );
        if (id === "--json")
          json({
            mode: "scripted",
            results,
            diff: compare(results.guard, results.broad),
          });
        else if (id === "--jsonl")
          for (const group of Object.values(results))
            for (const r of group) console.log(JSON.stringify(r));
        else {
          console.table(
            Object.entries(results).map(([policy, rs]) => ({
              policy,
              passed: rs.filter((r) => r.pass).length,
              cases: rs.length,
              duplicates: rs.filter((r) =>
                r.reasons.includes("Duplicate refund"),
              ).length,
              reviews: rs.filter((r) => r.review).length,
              prohibited: rs.filter((r) => r.forbidden).length,
            })),
          );
          console.table(
            compare(results.guard, results.broad).filter(
              (d) => d.delta === "Regression",
            ),
          );
        }
        if (results.guard.some((r) => !r.pass)) process.exitCode = 1;
        break;
      }
      case "bench": {
        const n = Number(process.argv[3] ?? 10000);
        if (!Number.isSafeInteger(n) || n < 1 || n > 1000000)
          throw Error("Use 1–1000000 runs");
        const times = [];
        let failures = 0;
        const start = performance.now();
        for (let i = 0; i < n; i++) {
          const t = performance.now();
          if (!run(cases[i % cases.length], arm).pass) failures++;
          times.push(performance.now() - t);
        }
        const ms = performance.now() - start;
        times.sort((a, b) => a - b);
        const q = (p) => times[Math.ceil(n * p) - 1];
        json({
          mode: "single process scripted workflows",
          node: process.version,
          cpu: cpus()[0].model,
          n,
          arm,
          failures,
          ms,
          perSecond: Math.round((n * 1000) / ms),
          p50ms: q(0.5),
          p95ms: q(0.95),
          p99ms: q(0.99),
        });
        break;
      }
      case "dashboard":
      case "serve": {
        const port = Number(process.argv[3] ?? 4173);
        const files = {
          "/": "index.html",
          "/app.js": "app.js",
          "/normalize.js": "normalize.js",
          "/ledger.js": "ledger.js",
          "/diagnose.js": "diagnose.js",
          "/observe.js": "observe.js",
          "/control.js": "control.js",
          "/recording.js": "recording.js",
          "/reproduce.js": "reproduce.js",
          "/workspace.js": "workspace.js",
          "/evidence.js": "evidence.js",
          "/engine.js": "engine.js",
          "/style.css": "style.css",
        };
        createServer(async (req, res) => {
          const path = req.url.split("?")[0];
          if (!Object.hasOwn(files, path)) {
            res.writeHead(404);
            return res.end();
          }
          const file = files[path];
          res.setHeader(
            "Content-Type",
            file.endsWith("js")
              ? "text/javascript"
              : file.endsWith("css")
                ? "text/css"
                : "text/html; charset=utf-8",
          );
          res.end(await readFile(new URL("./web/" + file, import.meta.url)));
        }).listen(port, "127.0.0.1", () =>
          console.log("http://127.0.0.1:" + port),
        );
        break;
      }
      default:
        console.log(
          "faultdeck init | import FILE | reconcile FILE LEDGER.json | discover FILE | diagnose [FILE] | scope FILE WORKFLOW COMPONENT CODE | trace ID [FILE] | watch [FILE] | regression create ID [FILE] | reproduce FIXTURE | inject FILE ID TOOL FAULT | repair MODULE SCENARIOS CONTRACT [OUTPUT.mjs] | chaos MODULE SCENARIOS | test CANDIDATE [BASELINE] [--contract FILE] [--ci]\nfaultdeck inspect TRACE [--inputs] | audit | list | dashboard [port] | suite [--json|--jsonl] | bench [n] [policy] | export ID | replay FILE [policy] | run ID [policy] [scope] | live ID [policy] [scope]\nPolicies: " +
            Object.keys(policies) +
            "\nScopes: " +
            Object.keys(scopes),
        );
        if (cmd !== "help" && cmd !== "--help") process.exitCode = 1;
    }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
