# Connect your agent to Faultdeck

[Version 0.3 controls](CONTROL.md) include the now mandatory CI contract, targeted Node steering and remote ingestion preview.

Start with an exported trace or instrument a tool boundary. Faultdeck runs locally. No account, API key or collector is needed for the examples.

## See a failure and check the fix

Open **Faultdeck.html → Workspace → Try booking incident**. Two receipts show a duplicate reservation after a timeout. Expand a span to see the recorded operation and effect. Choose **Compare recovery** to inspect the corrected sequence. The agent checks the booking before deciding whether to retry.

For the CLI use Node 22.13+ in the checkout. The first command intentionally exits 1. The recovery and comparison commands should exit 0.

```sh
node cli.mjs chaos examples/retrying.mjs examples/chaos.json > bad.jsonl
node cli.mjs chaos examples/booking.mjs examples/chaos.json > fixed.jsonl
node cli.mjs diagnose bad.jsonl
node cli.mjs trace after bad.jsonl
node cli.mjs test fixed.jsonl bad.jsonl --contract examples/contract.json --ci
```

The scenarios place the timeout before and after a durable write. Both require exactly one booking. The supplied agent uses a stable key and a lookup. The harness records whether the selected fault actually ran, whether required mocks existed and how many distinct effects occurred. The example tests the combined recovery strategy. It does not isolate the contribution of each change.

## Join a provider snapshot

Export a JSON array of rows such as `[{"traceId":"t1","tool":"reserve","operation":"B42","effects":["A","B"]}]`. Include exactly one row per trace, tool and operation with a write. Derive effects from a trusted provider, using consistent opaque identifiers on both sides. An empty array means the provider confirmed no effects. Missing rows, unexpected scopes and conflicting receipts are errors.

In Workspace, open the trace file and choose **Baseline receipts**. When comparing another batch use **Candidate receipts**. In the CLI, run `faultdeck reconcile traces.jsonl ledger.json > joined.jsonl` and use the joined file with diagnose or test. Use different input and output paths. The join appends later evidence. It cannot retroactively turn a retry into a safe decision.

Exporters should set write explicitly. Committed receipts on tool spans also count as writes. Use kind lookup for genuine reads. Counts in the contract are per operation across distinct tool and receipt pairs. Two different tools may share an operation ID. A lookup without a target only resolves a unique pending write. Cross-trace operations require external reconciliation. Incomplete or dishonest telemetry can hide effects.

## Capture one workflow

Install locally from your project with `npm install /path/to/faultdeck` or `python -m pip install /path/to/faultdeck/python`. The Node package includes the CLI and TypeScript declarations. Python provides capture only. Use the CLI or HTML to analyze its files.

Wrap the entry point and annotate **each** tool attempt. Substitute your test client for the example functions. Keep operation identifiers stable across attempts and use opaque downstream receipt IDs. Capture a key only when the actual request sends it.

```js
import {observe, span, check} from "faultdeck"

const run = observe({workflow:"booking", version:"v2", caseId:"lost-reply"}, async () => {
  const receipt = await span(
    {name:"reserve", operation:"B42", key:"B42", write:true},
    () => reserve({key:"B42"}),
    r => ({effect:r.id, committed:true})
  )
  check("one booking", await countBookings("B42") === 1)
  return receipt
})
await run()
```

```python
from faultdeck import observe, span, check

@observe("booking", version="v2", case_id="lost-reply")
def run():
    with span("reserve", operation="B42", key="B42", write=True) as event:
        receipt = reserve(key="B42")
        event.update(effect=receipt.id, committed=True)
    check("one booking", count_bookings("B42") == 1)
    return receipt
```

The Python decorator also supports async functions. Both SDKs append to `.faultdeck/traces.jsonl` in the working directory. Override `file` per run or worker and use full sampling for regression runs. Node supports a custom `sink`, `onError`, `sampleRate`, and a `chat(client, request)` helper for compatible chat completions. Python uses `sample_rate`. Await all instrumented work before returning.

A timeout alone leaves the effect unknown, and so does a connection dropped mid-request (ECONNRESET, EPIPE, a closed socket). Both SDKs record such a write with status `unknown`. A refused connection or any other error is recorded as `error`. Log a successful non-write span with `kind:"lookup"`, the same operation, `target` set to the original tool name and `reconciled:true` only when it resolves the ambiguity. Two different confirmed effect IDs for the same tool and operation in a trace establish a duplicate. A retry without reconciliation is a separate finding. Cross-trace duplication needs a business assertion backed by your ledger.

## Import, inspect and preserve evidence

Use **Open baseline** and **Compare candidate** in Workspace, or run these commands in a fresh directory with the locally installed CLI on PATH. Use `npx --no-install faultdeck` for a project-local installation.

```sh
faultdeck init
faultdeck import bad.jsonl
faultdeck diagnose
faultdeck trace after
faultdeck regression create after
faultdeck reproduce .faultdeck/regressions/after.json
faultdeck test fixed.jsonl --contract examples/contract.json --ci
```

Import refuses to overwrite an existing recording. To inspect without importing, pass a path to diagnose, trace or regression create. Use `faultdeck watch FILE` to poll a complete batch every two seconds. It prints changed summaries. Rotate files under 16 MB. `faultdeck dashboard` serves the local interface on loopback. Select files explicitly. The browser keeps imported data in tab memory.

Supported inputs are JSON objects, arrays, JSONL, previous Faultdeck scenario traces and OTLP JSON exports with resourceSpans → scopeSpans → spans. Supply unique trace IDs and unique span IDs within each trace. Minimal native example follows.

```json
{"traceId":"t1","workflow":"booking","caseId":"lost-reply","version":"v1","spans":[{"name":"reserve","operation":"B42","write":true,"status":"timeout"}]}
```

Use service.name, service.version, gen_ai.tool.name and gen_ai.request.model for OTLP. Add faultdeck.workflow and faultdeck.caseId on the resource or root. Supply faultdeck.operation, faultdeck.key, faultdeck.effect, faultdeck.write, faultdeck.committed and faultdeck.reconciled on tool spans. Use faultdeck.status for explicit timeouts. See [the schema](sdk/index.d.ts) for policy, check and budget fields. Emit cost in consistent units once per billable span. Keep label strings within 256 characters.

Faultdeck retains selected metadata and drops arbitrary payload fields. Labels, keys, signatures and IDs can still expose sensitive data. Replace sensitive values upstream and review fixtures before sharing them. Never use a secret as a label.

## Three different tests

- **Reproduce** recomputes finding codes and span IDs from a fixture with the default detectors. It verifies detector consistency. It makes no model or network calls.
- **Inject event** edits a copy of a trace. For example, `faultdeck inject fixed.jsonl after reserve timeout-before` changes one event while leaving subsequent steps intact.
- **Chaos** executes a trusted JavaScript module with injected tools. Export a default function accepting `{call,input}` as in [booking.mjs](examples/booking.mjs). Use [chaos.json](examples/chaos.json) as a starting point. Supply responses by tool name for ordinary reads. Choose timeout-before, timeout-after, error or rate-limit, or use schema and stale on ordinary reads. The optional index is one-based. Include expectedWrites for every important operation. This is in-process execution with the caller's permissions. Remove live clients and credentials. Never run an untrusted module.

## Decide whether to release

Compare one run per workflow and caseId per file. If caseId is absent, traceId must match. Give repeated trials distinct paired case IDs. Use explicit baseline and candidate paths in CI, or maintain fixtures under .faultdeck/regressions. The CLI exits 1 for blockers or invalid input. Inspect the JSON rows for new, persistent, fixed and missing cases.

Default policy blocks critical and high findings. Time over 30 seconds or cost over one unit warns. Cost growth above 20% blocks. A latency increase must exceed both 20% and 10 ms by default. Set minLatencyDeltaMs to zero for a purely relative check. Missing cases, previously reported measurements, named checks, policy evidence or write receipts can also block. Removing an intended write may require an explicitly reviewed baseline change. Edit .faultdeck/policy.json for CLI limits. Workspace uses defaults. Critical findings always block.

Measure success with independent business assertions. Missing instrumentation can hide defects. A clean comparison covers the supplied cases only. Use repeated runs, representative holdouts and end-to-end validation before changing production traffic.

## Recorded integrations and verification

- [Atelier](examples/atelier.mjs) compares historical benchmark labels across 42 paired cases. Run `node cli.mjs test reports/connect/atelier-candidate.jsonl reports/connect/atelier-baseline.jsonl`. Expect a hold with eight fixed cases and three regressions.
- [Receipts](examples/receipts_demo.py) runs the code checker on 59 saved claims and compares the shipped reader's recorded decisions with 48 agreed model labels. Run `node cli.mjs diagnose reports/connect/receipts.jsonl`. One disagreement warrants review. These labels are fallible.
- Regenerating the integration datasets requires the sibling repositories and their saved benchmark files. Reviewing the included reports requires neither. The model audit replays 256 historical trajectories against the refactored simulator. The audit pins both engine hashes for this migration and checks event and balance equivalence.

For development run `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:python`, `ruff check python tests examples experiment`, `node cli.mjs audit`, `npm run build` and `npm run test:ui`. Install Chromium with `npx playwright install chromium` and run `npm run test:browser` for layout and accessibility checks.

## Inspect exposure and telemetry coverage

Expand a workflow in Workspace or inspect the health array from diagnose. Percentiles use nearest rank over recorded durations. Errors include recovered timeouts. Summed cost covers priced runs only and assumes consistent units. Component durations can overlap. A check pass means all recorded assertions in that run passed. Instrumentation checks alone cannot prove business success.

```sh
node cli.mjs scope examples/before.jsonl reservations reserve duplicate-effect
```

Choose the workflow, component and code from an incident. Scope matches the exact component name across versions within that workflow. Multiple calls count once per trace. The finding is used only to label matching traces after selection. Workspace shows the first 20 matches per displayed group. CLI lists all of them. A match without this finding may have another problem. Scope estimates historical exposure and does not predict whether guidance will work.

Set `requireChecks` to true in .faultdeck/policy.json for stricter CLI comparisons. It defaults to false so unannotated OTLP exports remain usable. The browser uses the default policy and warns about unchecked candidates. Require specific business checks in your CI fixtures and maintain an independent expected-case list.
