# Faultdeck

[![CI](https://github.com/yannickYamo/faultdeck/actions/workflows/browser.yml/badge.svg)](https://github.com/yannickYamo/faultdeck/actions/workflows/browser.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Faultdeck is a small tool for testing what an AI agent does when a write times out. An agent books a room, the call fails, and the agent retries. Did the hotel get one booking or two? The agent can't know, and neither can its trace. Faultdeck records each attempt, joins it to the receipts the provider actually stored, and holds the release when a request ended with anything other than one booking.**

On 152 runs of the real SDK against a local SQLite provider, with 9 kinds of timeout and dropped connection, 4 retry policies and 2 providers, 27 runs booked twice and 18 booked nothing. In all 27 doubles the agent held a receipt and reported success. From the trace alone Faultdeck flagged every one of the 27 as a risky retry, along with 45 runs that had booked exactly once, and could confirm none of them. With the provider's ledger joined in, it confirmed 27 of 27 and raised no false alarm. On the same runs, promptfoo's built-in trajectory check caught the same 27 and flagged 63 runs that were fine. These are injected faults on a local database, not production traffic. Every number, the weak ones included, is in [EVALS.md](EVALS.md).

![36 recorded runs in the app: 12 risky retries, and 6 confirmed duplicates once the provider's receipts are added](media/workspace.png)

The CLI and the Node SDK have no runtime dependencies and need Node 22.13+. The Python SDK needs Python 3.10+. MIT licensed. Repo: https://github.com/yannickYamo/faultdeck

## What it is

You wrap the tool calls that change something outside your agent: a booking, a refund, a ticket. Faultdeck records each attempt with the operation it belongs to and the receipt it got back, if it got one. Later you hand it the provider's own record of what was stored. You get back each run with its findings: a write retried while its outcome was unknown, two receipts for one operation, a booking that never happened.

There are three parts. An SDK for Node and Python that records attempts. A CLI that diagnoses a batch of traces, joins a ledger, runs your agent against failing tools and gates CI. And one offline HTML file that shows all of it, with no server and no account.

It isn't a tracing platform, an eval dashboard or a durable execution engine. It answers one question those leave open: after this failure, how many times did the write happen?

## Why you'd use it

A timeout on a write means two different things. The request never arrived, or it arrived and only the reply was lost. Retry both and someone gets two rooms. Stop on both and someone gets none. The fix depends on which one it was, and the agent sees the same error either way.

So the usual checks pass. The agent finished. It holds a receipt. Its transcript reads fine. In the benchmark the agent reported success in 27 of 27 runs that double-booked.

**Stopping retries is not the safe choice it looks like.** On the same 152 runs, never retrying ended every duplicate and left 18 customers with no booking. A metric that counts only duplicates would call that policy perfect.

Faultdeck keeps the two failures apart. A risky retry is a finding you can see in the trace. A duplicate is a finding that needs the provider's receipts, and Faultdeck won't claim one without them.

**Three people keep showing up as the ones who need this.** A platform engineer who owns retries and gets paged for the double charge. A support or operations lead deciding whether an agent may issue refunds on its own. An engineer who has shipped a fix for a duplicate and wants proof it didn't break the bookings that used to work.

If your agent only reads, you don't need any of this. It earns its keep the first time an agent is allowed to move money or change a record.

## How to use it

```bash
npm install github:yannickYamo/faultdeck
```

To work on it or run the evals, clone it and run `npm ci`. To see it first, open [Faultdeck.html](Faultdeck.html) from the clone in a browser.

Three steps. First, wrap the write. Give each intended effect one operation id and keep it the same across retries:

```js
import { observe, span } from "faultdeck";

const run = observe({ workflow: "booking", caseId: "B42" }, async () =>
  span(
    { name: "reserve", operation: "B42", write: true },
    () => hotel.reserve({ room: 12 }),
    (r) => ({ effect: r.id, committed: true }),
  ),
);
await run();
```

Traces land in `.faultdeck/traces.jsonl`. Only the labels you pass are stored. Arguments, results and error text are not. Python has the same three calls, `observe`, `span` and `check`, and [WORKSPACE.md](WORKSPACE.md) shows them.

Second, ask what the trace alone can say:

```bash
npx faultdeck diagnose .faultdeck/traces.jsonl
```

```text
blind-retry   critical   Write retried with unresolved status   reserve   12 traces
unresolved    high       Write outcome unknown                  reserve   12 traces
no-key        warning    Write without a recorded key           reserve   18 traces
```

That is a condensed view of the JSON it prints for the saved runs in `reports/provider/`. Twelve retries went out while the first attempt was unresolved. Nothing here says a booking was doubled, because the trace doesn't know.

Third, add the provider's record. Export one row per trace, tool and operation, with the receipts the provider stored:

```json
[{ "traceId": "7808f41c", "tool": "reserve", "operation": "B42", "effects": ["3", "4"] }]
```

```bash
npx faultdeck reconcile .faultdeck/traces.jsonl ledger.json > joined.jsonl
npx faultdeck diagnose joined.jsonl
```

```text
duplicate-effect   critical   Two effects for one operation   reserve   6 traces
```

Six of the twelve retries doubled a booking. The other six were harmless. A receipt added afterwards never excuses the retry, so both findings stay.

To stop a release on it, write down what each case must end with and run the gate:

```bash
npx faultdeck test candidate.jsonl baseline.jsonl --contract outcomes.json --ci
```

The contract names each case, the checks it must pass and how many receipts each operation may have. The gate exits 1 on a duplicate, a missing booking, a failed check, or a case that is simply absent from the candidate. Dropping the hard case does not turn it green. [CONTROL.md](CONTROL.md) has the contract format.

## How it works

Five steps, and the line between the second and the third is the whole design.

1. The SDK records what the agent saw: each attempt, its operation id, and a receipt only when a reply came back. A timeout or a dropped connection on a write is recorded as an unknown outcome.
2. Code reads the trace. A second attempt at a write whose first outcome is still unknown is a risky retry. That is all a trace can prove.
3. The provider's ledger is joined in after the fact. It must cover every write in the batch, with an explicit empty list where nothing was stored. A gap is an error, never a pass.
4. Two different receipts for the same tool and operation are a duplicate. None is a missing effect.
5. The contract is reviewed apart from both batches. The gate compares the candidate with the baseline case by case, and a regression in one case holds the release whatever the total says.

```text
  your agent                        the provider
      |                                  |
      v                                  v
+--------------+                 +----------------+
|  SDK records |                 |  its own ledger |
|  each attempt|                 |  of receipts    |
+--------------+                 +----------------+
      |  trace                           |  one row per operation
      v                                  |
+--------------+   risky retry           |
|   diagnose   |-----------------+       |
|  (the trace  |                 |       |
|   alone)     |                 v       v
+--------------+           +------------------+    duplicate,
                           |    reconcile     |--> missing effect
                           |  trace + ledger  |
                           +------------------+
                                     |
                                     v
                           +------------------+
                           |  outcome contract|--> exit 1, with the case
                           |  and CI gate     |    and the reason
                           +------------------+
```

**The agent's account is never the evidence.** It says what it tried. The provider says what happened.

## An example

The repo has an agent that retries on any error, and three scenarios for it: a timeout before the booking is saved, a timeout after, and a normal booking.

```bash
node cli.mjs repair examples/retrying.mjs examples/trial.json examples/outcomes.json
```

It runs the agent three ways against a simulated booking tool: as written, with retries blocked, and with a wrapper that looks the booking up before trying again.

| Policy | Duplicate bookings | Missing bookings | Tool calls |
|---|---:|---:|---:|
| Retry blindly | 1 | 0 | 5 |
| Stop on timeout | 0 | 1 | 5 |
| Look the booking up, then retry with the same key | 0 | 0 | 6 |

The third policy costs one extra call across the three cases. When it passes all three, give the command an output path and Faultdeck writes the wrapper as a four-line module beside your agent. It never edits the agent, and it refuses to write anything unless both timeout positions and the normal case are in the scenarios. A fix that only passes the failing cases is how a working path gets broken.

The benchmark runs the same policies 152 times against a real SQLite database instead of a simulated tool:

| Policy | Runs | Exactly one booking | Two | None | Tool calls |
|---|---:|---:|---:|---:|---:|
| Retry blindly | 38 | 20 | 18 | 0 | 74 |
| Retry with an idempotency key | 38 | 29 | 9 | 0 | 74 |
| Stop on any failure | 38 | 20 | 0 | 18 | 38 |
| Look up, then retry | 38 | 38 | 0 | 0 | 92 |

The 9 duplicates under an idempotency key all come from the provider that ignores the key. The trace looks the same on both providers. That is why a key in a trace is recorded as a claim and not as protection.

In the app, **Workspace → Trace a lost reply** shows the first half of this on 36 saved runs. Switch between **SDK only** and **Add provider receipts** and watch six confirmed duplicates appear.

## Why I built it

I wanted to know whether I would give a refund agent write access. So I built a simulator with 16 refund cases and ran two small local models through it, 256 recorded runs in all. With no protection, Llama 3.2 1B paid twice in 14 of 32 runs. With a check at the payment step it paid twice in none, and it still finished the job correctly in only 10 of 32. I kept autonomous refunds off. The full tables are in [RESULTS.md](RESULTS.md), and the app opens on that simulator.

What stayed with me was the timeout. Every policy I tried was a guess about something the agent could not see.

**The design is mostly a record of my own mistakes.** The first version said it could find a duplicate in a trace. An independent review ran a real lost reply through the SDK: the provider had stored two receipts and Faultdeck reported a risky retry, the same as for a harmless one. The two receipts had only ever shown up in my simulator, because its fake tool wrote the hidden commit into the trace. That is why the ledger join exists and why the trace alone is never allowed to say "duplicate".

The same review found that only two error names counted as a timeout, so a retry after an Axios or undici timeout produced no finding at all. Timeouts from Node, Axios and undici are recognised now, dropped connections too, and the benchmark runs nine of those shapes. It found the gate failing identical code because one run took 2.1 ms and the next 2.6 ms. And it found that my browser test had never once run. It crashed on the first try.

## How it compares

Read from each project's own pages on 2026-12-23. The open job is narrow: after a failed write, say how many times the effect happened, and hold the release if the answer isn't one.

| Tool | What it is for | Does it say whether the write happened twice? |
|---|---|---|
| Tracing and eval platforms such as Langfuse, LangSmith, Arize Phoenix and Braintrust | Storing and searching traces, datasets, scored experiments | Not from the trace. A trace holds what the client saw, and the client never saw the first receipt. Keep using them. Faultdeck reads an OpenTelemetry export |
| [promptfoo trajectory assertions](https://www.promptfoo.dev/docs/configuration/expected-outputs/) | Checking which tools a traced run used, with what arguments, in what order, how many times | Partly, and measured. A step count caps how often a write appears. On the 152 benchmark runs it caught all 27 doubles and flagged 63 good runs. Faultdeck with the ledger caught 27 and flagged none. [The run is in EVALS.md](EVALS.md#against-promptfoo-on-the-same-runs) |
| [Temporal](https://docs.temporal.io/activities) and other durable execution engines | Running each step to completion, with automatic retries | They prevent, they don't test. Temporal's docs recommend an activity "be idempotent, so retries can be processed without duplicate side effects". Whether your provider honours the key is still yours to prove |
| [faultline](https://github.com/pritichaudhariii/faultline), [agent-reliability](https://github.com/karthikrshet/agent-reliability) | Fault injection for agent tool calls, with a timeout before and after the commit, duplicate counts and a CI gate | Yes, inside their own sandbox world. Neither README describes reading traces from a running agent or joining a provider's ledger |
| **Faultdeck** | Tying each attempt to the provider's receipts, comparing retry policies, gating on the outcome | Yes, once the ledger is joined. Without it, it says "risky retry" and stops there |

For how models themselves behave under these faults, the best measurement I know is [Where Does Exactly-Once Live?](https://arxiv.org/abs/2609.29095): 25,930 episodes across nine models, graded against a ledger of committed effects. Faultdeck is the small tool you run on your own agent. It is not that study.

These work together. Trace with whatever you already use, run steps on a durable engine if you have one, and use Faultdeck for the one check that needs the provider's side of the story.

## What it doesn't do yet

It can't confirm a duplicate without the provider's ledger. If you can't export what the provider stored, you get the risky-retry flag, and in the benchmark 45 of its 72 flags were on runs that had booked exactly once.

It trusts what it is given. A write that isn't labelled as a write is invisible. A ledger that is incomplete or wrong produces a confident wrong answer. The join checks coverage and contradictions. It can't check honesty.

It reads one trace at a time. Two workers that each book the same room once look clean. That needs a check against your own ledger, written as a business assertion.

The recovery wrapper fits one pattern: a write that takes a stable key, and a lookup that can say with authority that nothing was stored. A provider with delayed or eventually consistent reads needs a person, and the wrapper holds those for review. Its state lives in one process.

A refused connection or a plain error on a write is recorded as a definite failure, and a retry after it is not flagged. Only timeouts and connections dropped mid-request count as unknown.

Nothing here has run on production traffic or been used by a team other than me. The benchmark is deterministic, with faults I chose. The collector in `deploy/` is a preview tested against local SQLite. The steps for a staged rollout in [ENTERPRISE.md](ENTERPRISE.md) are a plan, not a record.

## Structure

```text
sdk/                 the Node SDK: observe, span, check, steer    python/        the Python SDK, capture only
web/diagnose.js      findings from a trace, and the gate          web/ledger.js  the join with the provider's ledger
web/control.js       outcome contracts                            lib/           CLI commands and the recovery wrapper
cli.mjs              the command line                             Faultdeck.html the offline app, built from web/
experiment/          the benchmark, the promptfoo comparison, the model runs
reports/             saved traces, ledgers and results behind every number
examples/            the retrying agent, its scenarios and its contract
deploy/              preview collector for Cloudflare Workers
EVALS.md             what was tested, what passed and what failed
RESULTS.md           the two local models on 16 refund cases
WORKSPACE.md         connecting your agent     CONTROL.md  contracts, steering, the wrapper
SIMULATOR.md         the app and CLI reference ENTERPRISE.md  a staged rollout plan
```

Licensed MIT.

Faultdeck doesn't make a retry safe. It shows you which ones weren't, with the receipt to prove it.
