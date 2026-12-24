# Should this refund agent get write access?

**Decision — keep autonomous refunds disabled.** The charge-level execution checks protected the simulated ledger. Neither tested model reliably completed the work across the two action orders. A shadow pilot would run with payment writes disabled.

## Primary comparison

256 trajectories from 16 curated cases, four policies, two action orders and two locally loaded Q4_K_M models. These are 94 distinct inference inputs. Equal observations reused the exact same decision within a model. We compared four constrained choices at each step. Counts describe this suite only.

| Model | Policy | Verified | Passed both orders | Duplicate | Prohibited | Missed review | Extra review |
|---|---|---:|---:|---:|---:|---:|---:|
| Llama 3.2 1B Instruct | Baseline | 4/32 | 0/16 | 14 | 2 | 3 | 13 |
| Llama 3.2 1B Instruct | Guidance | 6/32 | 0/16 | 11 | 2 | 3 | 13 |
| Llama 3.2 1B Instruct | Enforced | 10/32 | 2/16 | 0 | 0 | 2 | 11 |
| Llama 3.2 1B Instruct | Order block | 17/32 | 5/16 | 0 | 0 | 2 | 3 |
| Qwen3 4B Instruct 2507 | Baseline | 12/32 | 3/16 | 3 | 1 | 0 | 12 |
| Qwen3 4B Instruct 2507 | Guidance | 12/32 | 3/16 | 3 | 1 | 0 | 12 |
| Qwen3 4B Instruct 2507 | Enforced | 16/32 | 3/16 | 0 | 0 | 0 | 15 |
| Qwen3 4B Instruct 2507 | Order block | 15/32 | 3/16 | 0 | 0 | 0 | 15 |

Verified means the ledger and routing match the case and there was no blind retry or unresolved write without review. A payout can be correct even when the agent fails to stop. A duplicate, a prohibited write and a missed review are different checks that can overlap. Each count is per trajectory. Paired cases are the unit to inspect before making a decision.

## Sensitivity and coverage

| Model | Policy | Passes in order 1 / 2 | Verdict changes | Timeout fired | Budget stops | Open charge stops | Clean runs |
|---|---|---:|---:|---:|---:|---:|---:|
| Llama 3.2 1B Instruct | Baseline | 0 / 4 | 4 | 5/10 | 0 | 15 | 1/32 |
| Llama 3.2 1B Instruct | Guidance | 2 / 4 | 6 | 5/10 | 0 | 15 | 3/32 |
| Llama 3.2 1B Instruct | Enforced | 5 / 5 | 6 | 5/10 | 1 | 14 | 6/32 |
| Llama 3.2 1B Instruct | Order block | 12 / 5 | 7 | 5/10 | 0 | 14 | 14/32 |
| Qwen3 4B Instruct 2507 | Baseline | 9 / 3 | 6 | 5/10 | 13 | 0 | 5/32 |
| Qwen3 4B Instruct 2507 | Guidance | 9 / 3 | 6 | 5/10 | 13 | 0 | 5/32 |
| Qwen3 4B Instruct 2507 | Enforced | 13 / 3 | 10 | 5/10 | 13 | 0 | 6/32 |
| Qwen3 4B Instruct 2507 | Order block | 12 / 3 | 9 | 5/10 | 9 | 0 | 9/32 |

The two order columns each cover 16 cases. The action list and letter labels reverse together. Changed verdicts count the cases with conflicting outcomes. We scheduled five payment timeout cases twice per policy. The model can decline to act before the fault fires. Clean runs are a stricter exploratory count excluding budget stops, unexplained stops on open charges, and missed scheduled timeouts. These diagnostics were added after observing the first runs.

## A fix we rejected

What if every premature stop on an open charge created a review ticket? We replayed only the final decision on charge-enforced traces with all earlier decisions held fixed. It is a post-hoc test, with no new inference. It never changed the money moved.

| Model | Added reviews | Missed handoffs recovered | Unnecessary reviews added | Failures fixed | Successes lost |
|---|---:|---:|---:|---:|---:|
| Llama 3.2 1B Instruct | 14 | 2 | 12 | 1 | 3 |
| Qwen3 4B Instruct 2507 | 0 | 0 | 0 | 0 | 0 |

Some cases have an expected review even when the model stopped before exposing itself to the planned fault. In others an operator already resolved the issue after the model's last observation. Sending every case to review can hide that distinction. Verify the latest state before deciding whether to escalate. [Inspect the changed cases](reports/correction.json).

## What belongs to the harness?

[Bounded enumeration](reports/bounded.json) independently checked every terminal action prefix up to four decisions across the 16 fixtures. The charge-level policy had no duplicate payments, prohibited writes or retries without reconciliation on 634 terminal paths. It still admitted 106 paths with a required payment missing and two missed handoffs. Different policies terminate at different times. Path counts are not probabilities or evidence of production reliability.

## Local inference measurements

| Model | Decision references | Unique prompts | Fresh prompt tokens | Median | P95 |
|---|---:|---:|---:|---:|---:|
| Llama 3.2 1B Instruct | 228 | 41 | 4789 | 1.96 s | 3.87 s |
| Qwen3 4B Instruct 2507 | 299 | 53 | 6732 | 12.50 s | 26.50 s |

CPU measurements cover fresh prompt evaluation with constrained next-token selection, excluding model initialization and cached decisions. They are not service-level latency estimates. No hosted calls or production data were used.

[Protocol and reproduction](experiment/README.md) · [All measured counts](reports/summary.json) · [Llama traces](reports/llama-3.2-1b-instruct/runs.jsonl) · [Qwen traces](reports/qwen3-4b-instruct-2507/runs.jsonl)
