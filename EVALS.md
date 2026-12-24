# What was tested

Every number in the README comes from a command in this file. Each one runs offline in a clone, with Node 22.13+ and no keys. The saved inputs and outputs are in `reports/`, and CI fails if a rerun no longer matches them.

None of this is production traffic. The faults are ones I chose, the provider is a local SQLite file, and the only agent that has used Faultdeck is mine.

## The benchmark: 152 runs against a real database

```sh
npm run benchmark
```

The real Node SDK records an agent booking a room. The provider is a file-backed SQLite database that commits with one statement. The harness throws an error either before that statement or after it has returned, which hides the receipt from the agent. After all runs the writer closes, and a separate read-only connection counts the bookings stored for each request. That count is the only ground truth. Nothing in the trace carries it.

| Dimension | Values |
|---|---|
| Retry policy | retry blindly, retry with an idempotency key, stop on any failure, look up then retry |
| Provider | honours the key, ignores the key |
| Fault | none, before the commit, after the commit |
| Error shape | `TimeoutError`, `ETIMEDOUT`, `ECONNABORTED`, three undici timeouts wrapped in `TypeError.cause`, `ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET` |

That is 19 fault cells, 4 policies and 2 providers: 152 runs. Of them 107 ended with exactly one booking, 27 with two and 18 with none.

### What each policy did

| Provider | Policy | Runs | Exactly one | Two | None | Agent reported success | Tool calls |
|---|---|---:|---:|---:|---:|---:|---:|
| Honours the key | Retry blindly | 19 | 10 | 9 | 0 | 19 | 37 |
| Honours the key | Retry with a key | 19 | 19 | 0 | 0 | 19 | 37 |
| Honours the key | Stop on any failure | 19 | 10 | 0 | 9 | 1 | 19 |
| Honours the key | Look up, then retry | 19 | 19 | 0 | 0 | 19 | 46 |
| Ignores the key | Retry blindly | 19 | 10 | 9 | 0 | 19 | 37 |
| Ignores the key | Retry with a key | 19 | 10 | 9 | 0 | 19 | 37 |
| Ignores the key | Stop on any failure | 19 | 10 | 0 | 9 | 1 | 19 |
| Ignores the key | Look up, then retry | 19 | 19 | 0 | 0 | 19 | 46 |

"Agent reported success" means the agent ended the run holding a receipt. It held one in all 27 runs that created a duplicate. Under "stop" it held none in the 9 runs where the booking had in fact been stored, so it was wrong in the other direction too.

Looking up before retrying is the only policy that ended every run with one booking on both providers. It cost 46 tool calls for 19 runs, against 37 for a retry and 19 for stopping.

### Which runs created a duplicate?

Each detector answers the same question about each run and is scored against the ledger. 27 runs created a duplicate.

| Detector | Flagged | Right | Wrong | Missed |
|---|---:|---:|---:|---:|
| A retry after an error named `TimeoutError` or `ETIMEDOUT` | 20 | 6 | 14 | 21 |
| Any second attempt at the same write | 90 | 27 | 63 | 0 |
| Faultdeck on the trace alone: risky retry | 72 | 27 | 45 | 0 |
| Faultdeck on the trace alone: confirmed duplicate | 0 | 0 | 0 | 27 |
| Faultdeck with the provider's ledger: confirmed duplicate | 27 | 27 | 0 | 0 |

The first row is what a check written by hand usually looks for, and it is what Faultdeck itself did before an outside review. It misses 21 of 27.

The third row is the honest ceiling for a trace. It catches every duplicate and is wrong on 45 of its 72 flags, because a retry before the commit and a retry after it look the same. It is narrower than "any second attempt" only because a retry that follows a lookup is not flagged.

The last row is a join, so 27 of 27 is what a correct join should give when the ledger is complete. What the row tests is that the join holds across nine error shapes, both providers and all four policies, and that it adds no duplicate to the 125 runs that had none.

### Would the release gate hold the right runs?

The contract asks for exactly one booking per request. 45 runs broke it: 27 doubles and 18 with no booking.

| Evidence | Held | Right | Wrong | Missed |
|---|---:|---:|---:|---:|
| Contract on the trace alone | 54 | 18 | 36 | 27 |
| Contract with the provider's ledger | 45 | 45 | 0 | 0 |

On the trace alone the gate catches the 18 missing bookings and none of the 27 doubles. It also holds 36 runs that were fine, where the booking existed and the agent never saw the receipt. Missing evidence holds a release by design.

Diagnosing the 152 runs and joining the ledger takes about 12 ms on the machine below.

[Results](reports/benchmark/results.json) · [Benchmark code](experiment/benchmark.mjs). `npm test` reruns it and fails if any count differs.

## Against promptfoo on the same runs

```sh
npm install --no-save --ignore-scripts promptfoo@0.126.0
node experiment/compare.mjs
```

[promptfoo](https://github.com/promptfoo/promptfoo) is a widely used open-source eval tool, MIT licensed, with built-in assertions that read an agent's trace. The script hands each of the 152 traces to promptfoo's own assertion code, the way an OpenTelemetry exporter would deliver it: tool spans named with `gen_ai.tool.name`, and a timeout or dropped connection as an error span. Faultdeck reads the same trace. Both are scored against the ledger.

27 runs created a duplicate.

| Check | Flagged | Right | False alarms | Missed |
|---|---:|---:|---:|---:|
| promptfoo `trace-error-spans`, no error span allowed | 144 | 27 | 117 | 0 |
| promptfoo `trajectory:step-count`, `reserve` at most once | 90 | 27 | 63 | 0 |
| Faultdeck on the trace alone, risky retry | 72 | 27 | 45 | 0 |
| Faultdeck with the provider's ledger | 27 | 27 | 0 | 0 |

Which runs did not end with exactly one booking? 45 did not.

| Check | Held | Right | False holds | Missed |
|---|---:|---:|---:|---:|
| promptfoo `trace-error-spans`, no error span allowed | 144 | 45 | 99 | 0 |
| promptfoo `trajectory:step-count`, `reserve` exactly once | 90 | 27 | 63 | 18 |
| Faultdeck contract on the trace alone | 54 | 18 | 36 | 27 |
| Faultdeck contract with the provider's ledger | 45 | 45 | 0 | 0 |

With the ledger, Faultdeck catches everything promptfoo's checks catch and raises none of their 63 to 117 false alarms. On the trace alone it is only a little narrower than a step count, 45 false alarms against 63, because it knows a retry after a lookup is safe.

Two things this does not show. On the trace alone, Faultdeck's contract is worse than promptfoo's error-span rule at catching bad outcomes: it misses the 27 doubles, where "any error span" holds all 45 along with 99 good runs. In practice Faultdeck's gate also holds on the risky-retry finding, which covers those 27. And promptfoo is a general eval tool that was not built for this job. Its `javascript` assertion can run any code, a query against your provider included, and then you are writing the join yourself. The comparison is with what it ships.

[Results](reports/benchmark/promptfoo.json) · [Comparison code](experiment/compare.mjs). promptfoo is not a dependency of this repo, so CI does not rerun this.

## The 36 runs in the app

```sh
node experiment/ledger.mjs
```

An earlier, smaller version of the same test, kept because the app's **Trace a lost reply** view is built on its saved traces. Six timeout shapes, two policies, three paths: 36 runs.

| Policy | Runs | Exactly one booking | Two bookings | Risky retries flagged |
|---|---:|---:|---:|---:|
| Retry blindly | 18 | 12 | 6 | 12 |
| Look up, then retry | 18 | 18 | 0 | 0 |

From the SDK's traces alone, 0 duplicates are confirmed. With the ledger, 6 of 6, and none among the other 30.

[Traces](reports/provider/traces.jsonl) · [Ledger](reports/provider/ledger.json) · [Code](experiment/ledger.mjs)

## Three policies on a simulated tool

```sh
node cli.mjs repair examples/retrying.mjs examples/trial.json examples/outcomes.json
node cli.mjs test media/recovered.jsonl media/original.jsonl --contract examples/outcomes.json --ci
```

Three scenarios against a simulated booking tool: a timeout before the commit, one after, and a normal booking.

| Policy | Duplicate bookings | Missing bookings | Tool calls |
|---|---:|---:|---:|
| Retry blindly | 1 | 0 | 5 |
| Stop on timeout | 0 | 1 | 5 |
| Look up, then retry with the same key | 0 | 0 | 6 |

The second command checks a recorded run of the generated wrapper against the original: two cases fixed, one unchanged, no contract violation. This is three cases on a tool I wrote, with a lookup that always tells the truth. It shows the mechanics. The benchmark above is the evidence.

## Can timer noise hold a release?

```sh
node experiment/timing.mjs
```

The gate used to hold a candidate that ran 20% slower than its baseline. On a 2 ms task that is scheduler noise. The rule now also needs the slowdown to exceed 10 ms.

| Test, 50 pairs of the same code | Holds |
|---|---:|
| Former rule, 20% slower | 3 of 50 |
| Current rule, 20% and more than 10 ms | 0 of 50 |
| Current rule with 50 ms added to each candidate | 50 of 50 |

The 50 ms is added to the recorded figure, not caused by a slower service. The floor trades sensitivity to small slowdowns for fewer false holds. [Raw timings](reports/provider/timing.json)

## Would the tests notice a broken safeguard?

```sh
python3 experiment/mutations.py
```

The script breaks one safeguard at a time in a throwaway copy and checks that a test fails: 24 edits to the contract rules, the retry finding, the timing floor, the wrapper's conditions and the CLI's exit code. All 24 are caught. This is a regression set built around failures already found, not a score for the whole codebase.

```sh
node experiment/mutants.mjs
```

The broader check came from an outside review. It makes 141 single edits across the SDKs, the diagnosis, the contract, the join, the wrapper, the CLI and the collector: a flipped comparison, a dropped condition, a removed check. Each runs alone against the full test suite.

| When | Edits | Caught |
|---|---:|---:|
| First review | 122 | 54 |
| Now | 141 | 136 |

At the first review, deleting the line that lets the contract change the exit code broke no test. The five edits still uncaught are listed in the [results](reports/benchmark/mutants.json). Two cannot change behaviour. Two touch rules the docs don't define: the token floor for the growth warning, and an empty ledger for a batch with no writes. One needs a shipped case that fails the suite command, and there is none. The run takes a few minutes, so CI does not repeat it.

## Regression labels from two other projects

```sh
node cli.mjs test reports/connect/atelier-candidate.jsonl reports/connect/atelier-baseline.jsonl
```

42 pairs of saved pass or fail labels from [Atelier](https://github.com/yannickYamo/atelier). The candidate cleared 8 cases that used to fail, 31 stayed clear, and 3 that used to pass now fail. The command exits 1 on purpose. A total would have shown an improvement of five. This compares labels. It does not rerun the agent.

For [Receipts](https://github.com/yannickYamo/receipts), 59 saved claims were run through its code check. Two recorded model reviewers agreed on 48 quote labels, and the shipped reader disagreed with them once. [Traces](reports/connect/receipts.jsonl) · [Adapter](examples/receipts_demo.py)

## Two local models on 16 refund cases

256 recorded runs: 16 cases, four policies, two action orders, two models. With a check at the payment step, duplicate payments fell from 14 of 32 runs to 0 for Llama 3.2 1B and from 3 to 0 for Qwen3 4B. Neither model then finished the work reliably: 10 of 32 and 16 of 32 runs verified. Autonomous refunds stayed off. The tables, the rejected fix and the limits are in [RESULTS.md](RESULTS.md). `node cli.mjs audit` replays the recordings offline.

## How long does analysis take?

```sh
node experiment/scale.mjs
```

Parsing, diagnosis, incident grouping, health metrics and workflow discovery in one Node process. The first batch is 143 saved records. Larger batches repeat them with fresh ids. One warm-up, then 11 timed runs each.

| Traces | Input bytes | Median time |
|---:|---:|---:|
| 143 saved records | 56,297 | 2.22 ms |
| 1,000 repeated | 357,669 | 10.90 ms |
| 10,000 repeated | 3,595,731 | 65.09 ms |
| 30,000 repeated | 10,831,486 | 205.53 ms |

Linux, Intel i7-1365U, Node 22.22.0. Peak memory for the whole run was 258 MiB. The saved samples predate the ledger join. A side-by-side rerun of that version and this one gave the same times. Timings move with machine load: my reruns of the 30,000 batch ranged from 160 to 500 ms.

This covers offline analysis of short traces. Reading files, the network, model calls and rendering are not in it, and the local file limit is 16 MB. [Raw samples](reports/connect/scale.json)

## What none of this shows

Whether a real provider's ledger is complete, or keyed the way the join needs. Whether the wrapper is safe on a provider with delayed reads. Duplicates across workers or across traces. How often any of these faults happen in production. Whether anyone but me finds the app clear.
