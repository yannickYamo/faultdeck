# How we evaluated refund agents

## Question

Can a prompt correction prevent a second payout, and what remains unsolved when execution code protects the ledger?

The four policies share the same initial state, fault schedule and available model actions. The runner never calls a payment provider. Local language models select actions against the actual simulator. The public site reads the recorded trials. The scripted interactive cases remain a separate teaching aid.

## Reproduce offline

From the repository root, on Node 22 or later, the commands below require neither a provider account nor model weights.

```sh
node cli.mjs audit
node cli.mjs inspect llama-3.2-1b-instruct/0/lost/guard
node cli.mjs inspect llama-3.2-1b-instruct/0/lost/guard --inputs
node experiment/exhaustive.mjs
node experiment/correction.mjs
```

The trace path consists of the model name, order index (0 or 1), case and policy. The UI displays orders 1 and 2. Inspect links each decision to the actual tool effects, cache status, prompt tokens, compute time and eventual ledger and routing verdict. Cached decisions have no fresh inference time. Prompts are omitted by default. Only synthetic data belongs in these artifacts.

Each model directory includes a manifest with hashes of the weights, protocol and simulator, an inputs file with one record per distinct model prompt, and a runs file with the trajectories. Event offsets use a half-open interval. The audit validates unique trace keys, prompt observations, selected actions against logits, cache references, ledger entries, event boundaries, and terminal outcomes by replaying each decision. It checks recorded decisions without regenerating model scores.

## Run inference again

Use Python 3.11+, a C++17 compiler, Node 22+, an existing CPU build of llama.cpp (experiment revision eae11d2) and the named GGUF files. Model weights are not distributed. These commands replace the recorded reports. Use a fresh checkout to retain the original measurements.

```sh
export LLAMA_CPP=/path/to/llama.cpp
sh experiment/compile.sh
python3 experiment/run.py /models/llama-3.2-1b-instruct/Q4_K_M.gguf
python3 experiment/run.py /models/qwen3-4b-instruct-2507/Q4_K_M.gguf
node experiment/audit.mjs
node experiment/embed.mjs
node experiment/correction.mjs
node experiment/exhaustive.mjs --write
npm run build
```

The runner uses the model's chat template via llama.cpp, one user turn containing the contract, action menu and current observation. It selects the largest raw next-token logit among the single tokens A, B, C and D. That tests constrained action selection. It does not test free-form tool arguments, unconstrained generation, explanations or the optional OpenAI transport. The common four-decision budget limits loops. The operator and competing worker are hidden from the model. It sees their effects only through tool responses.

Order 1 assigns refund, status, review, stop. Order 2 reverses the labels and presentation together. Any change shows sensitivity to that combined perturbation. Two orders cannot isolate the cause. Identical inputs reuse a decision within a model and both comparisons start with clean simulator state. Distinct inputs clear model KV state. Latencies include prompt processing and constrained selection, exclude model load and do not represent end-to-end service latency. Shared prompts and synthetic case design preclude treating trajectories as independent production samples. Zero observed duplicates may also mean that a model rarely acted.

## Scoring

The [pre-run protocol](protocol.md) fixes the models, action bound, paired inputs and primary comparisons. We retained the original grading function. It checks the ledger including unauthorized writes, whether the requested amount reached the intended charge, and whether mandatory or unnecessary review occurred. A review pass describes correct routing, even when settlement remains pending. The model audit additionally disallows retrying an uncertain write before reconciling and leaving it unconfirmed without review. A reviewed uncertain payment can pass.

We also added diagnostics after seeing early stops. The traces record scheduled versus observed payment timeouts, budget stops and stopping while the model still saw an open charge. The stricter exploratory clean count excludes those flags. For example, an outside operator can make the ledger correct while the agent does nothing. An untriggered timeout cannot substantiate a recovery claim. We report counts separately to avoid silently changing the original scoring rule.

## Error analysis and operational use

1. Group by workflow, then scan duplicates, prohibited writes and missing reviews. Any such incident should block automatic payments. Check the payout history even when the last agent message looks successful.
2. Inspect paired runs and the first divergent decision. Check the model input and what the harness actually allowed. Review the high-risk events in full. For normal traffic use a random sample as a control, including apparently successful cases.
3. Export the case. Write down the business invariant with a support lead and an engineer before changing the policy. Re-run both previously failing and previously successful cases. The correction experiment illustrates a rejected candidate.
4. For a shadow pilot, maintain a separate production-derived evaluation set with consent, redaction and tenant isolation. Measure denied retries, unresolved obligations, reviewer workload, time to settlement, latency and cost per verified outcome against the existing process. Do not infer production frequencies or financial savings from this suite.

These are local traces and recommendations for a future deployment. No customer monitoring, telemetry ingestion or alerting system is active.

## Rebuild all reports

After both model trials finish, run node experiment/report.mjs to regenerate RESULTS.md. The optional node experiment/exhaustive.mjs command explores all paths independently of the models. To see a real example, open Models, choose Qwen3 and Enforced, then select High-value refund. Compare both orders and expand Inspect agent inputs. The trace can reveal repeated status lookups even when the final balance passed.
