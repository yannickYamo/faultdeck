# Refund simulator and CLI reference

## Try the refund simulator

A customer asks for $1,200 back. The payment API times out. Would you retry?

**[Download Faultdeck.html](./Faultdeck.html)** and open it in a browser. Try **Retry payment**. One click shows the same action with the timeout before and after the payment. The agent gets the same error. The ledger tells two different stories. No login, credentials or money required.

Open **Evaluations → Order block → Second charge on order**. A policy that prevents duplicate refunds also blocks a perfectly legitimate payment. Inspect step 2, download the case and replay it locally. **Release** shows failed checks and the review cost for this suite.

## Recorded model decisions

Open **Models** and select a policy. Choose an incident to compare the actual actions, visible inputs and tool effects across two action orders. **Release → Inspect model failures** opens a failed case for the selected model and policy. The script and model evidence are labeled separately.

[Experiment and results](RESULTS.md) · [Reproduction protocol](experiment/README.md) · [Measured counts](reports/summary.json)

## Scripted controls

Each row runs the same 16 synthetic cases with a deterministic decision script. These are engineering tests, not measurements of a language model or customer traffic.

| Execution policy | Checks passed | Cases with duplicate payments | Prohibited writes | Reviews |
|---|---:|---:|---:|---:|
| Baseline | 8/16 | 6 | 1 | 1 |
| Targeted guidance | 12/16 | 3 | 1 | 3 |
| Enforced per charge | 16/16 | 0 | 0 | 3 |
| Order-wide block | 15/16 | 0 | 0 | 3 |

[64 execution traces](reports/traces.jsonl) · [Release memo](DECISION.md) · [Case definitions and grading](web/engine.js)

The baseline retries a timeout under a fresh request ID. Guidance makes the script check status when a matching event occurs. The enforced arm adds a stable charge identity, version check, approval threshold and reconciliation. The last arm adds a deliberately overbroad order rule. A correctly routed review can pass with customer settlement pending. The prohibited-write count covers eligibility, amount, account and charge violations. Duplicates are counted separately.

## CLI

Node 22.13 or later. No runtime dependencies. Run directly or use npm link to install the faultdeck command locally.

```sh
node cli.mjs audit
node cli.mjs inspect llama-3.2-1b-instruct/0/lost/guard
node cli.mjs list
node cli.mjs run lost basic
node cli.mjs run lost guide reads
node cli.mjs run lost guard
node cli.mjs suite
node cli.mjs suite --jsonl > traces.jsonl
node cli.mjs export second
node cli.mjs replay second.json broad
node cli.mjs bench 10000 guard
npm test
npm run build
npm start
```

The server binds to loopback on port 4173. You can also serve the web directory from any static host. The standalone HTML is generated from the same source. Replay links preserve settings in the URL fragment. A file URL only works on a machine with the same file path.

Policies are basic, guide, guard and broad. Guidance scopes are uncertain (default), errors, reads and all. Try reads as a negative control. The scope preview counts matched baseline cases. The intervention reruns each case from fresh state. Case JSON contains initial parameters, a named deterministic fault schedule and expected routing. Modify the fixture and use replay to check another amount or expectation. The CLI suite exits nonzero if an enforced case fails.

For the optional interface test, run `npm ci` followed by `npm run test:ui`. It exercises the offline artifact in an emulated DOM.

### Optional live decisions

Set OPENAI_API_KEY and OPENAI_MODEL in the calling environment, then run:

```sh
node cli.mjs live lost guide > live-result.json
```

This explicitly sends synthetic agent observations to OpenAI Chat Completions using a model that supports strict JSON schema output. Up to four billable decisions per run. No provider calls in the website or default suite. Inspect the returned model ID, actions, latency, usage and final verdict. Rerun arms independently. Model choices can differ from the scripted cards. The adapter has a mocked transport test. The recorded local experiments use llama.cpp independently of this transport.

## Design and limits

1. The engine schedules synthetic faults, including a committed write with a lost response. Every tool decision receives only the agent-visible projection. The UI and evaluator can inspect privileged state.
2. The harness applies policy and dispatches one of four actions. The simulated provider permits duplicate payments under fresh request IDs. The protected path checks charge identity and version in a synchronous transition. A competing worker and a restart are scheduled events. Checkpoint restoration uses a JSON round trip in memory.
3. The grader checks actual ledger entries, amounts, permissions and review records. The trace includes both views, step, tool, operation ID and charge version. Comparisons pair cases and locate the first divergent event.
4. The local benchmark cycles through all 16 cases in one Node process with state reset. [1,000 runs](reports/bench-1000.json) and [10,000 runs](reports/bench-10000.json) measure in-memory simulator throughput. They exclude inference, network, databases and concurrent workers.

The next useful test is an independent sandbox replay of the lost-response case. Real deployment needs a provider with documented idempotency semantics, durable pending operations, transactional coordination, production telemetry and human review ownership.


## Visual checks

The offline file has a scripted first-visit walk in [tests/walk.mjs](tests/walk.mjs). [Browser CI](.github/workflows/browser.yml) runs Chromium at 390 and 1280 pixels, checks for horizontal overflow, duplicate activation, stale replay links and serious or critical axe findings, and saves screenshots as artifacts. The DOM test exercises interactions without layout. It cannot validate keyboard navigation, rendering or contrast.

To run the browser check with a local Playwright installation, install playwright and axe-core as in the workflow, install the matching browser with npx playwright install chromium, then run node tests/browser.mjs. CHROME_BIN may select an existing Chrome executable.
