# Enterprise rollout guide

Start with one workflow whose outcome you can verify independently, such as booking a room. Keep production write access disabled throughout the pilot. Assign a workflow owner to define success, a platform owner to manage collection and an on-call reviewer to investigate mismatches.

## 1. Capture a known incident

Export one complete redacted OTLP JSON batch, or wrap a staging agent with the [Node or Python SDK](WORKSPACE.md). Use opaque IDs. Keep operation IDs stable across retries and record the receipt from the provider. A timeout alone cannot tell you whether the provider committed.

```sh
node cli.mjs discover media/original.jsonl
node cli.mjs diagnose media/original.jsonl
node cli.mjs trace after media/original.jsonl
node cli.mjs scope media/original.jsonl reservations reserve duplicate-effect
```

Expect one write family with two paths. The proposed intervention touches three runs. Only one shows two receipts. Review the other two before expanding the rule. Substitute your export and the names printed by diagnose. Treat inferred groups and source lines as investigation leads.

## 2. Agree on the release contract

Have the workflow owner review [outcomes.json](examples/outcomes.json) in source control. Decide which operations must succeed, which must never execute and which require review. Include a successful control and the two timeout positions. Keep a separate held-out suite. A provider ledger or independently checked assertion should validate the actual result.

Use unique case IDs per paired trial. Run a staging build on the same cases. Capture both successes and failures. Full sampling is essential for the release suite. Losing the same case from both files must still fail the manifest.

## 3. Test the correction in isolation

```sh
node cli.mjs repair examples/retrying.mjs examples/trial.json examples/outcomes.json
node cli.mjs test media/recovered.jsonl media/original.jsonl --contract examples/outcomes.json --ci
```

The first command executes trusted JavaScript against tool doubles. The second checks a fresh recorded adapter run against the original cases. Expect two fixes and a clean control. To verify the gate, remove the final record from a temporary copy and run it again.

```sh
head -n 2 media/recovered.jsonl > .faultdeck-short.jsonl
node cli.mjs test .faultdeck-short.jsonl media/original.jsonl --contract examples/outcomes.json --ci
```

Expect exit 1 and a missing normal case. In your pipeline, pin the contract separately from candidate artifacts, store both batches privately and require reviewer approval for any change to the standard. The optional [draft PR workflow](.github/workflows/repair.yml) generates a sibling adapter. It never merges it.

## 4. Pilot remote collection

Start with redacted synthetic traces. The [deployment preview](CONTROL.md#optional-remote-ingestion-preview) includes an HTTPS Worker, a D1 schema and a Node sink. Verify that a repeated identical POST returns the same sequence, a changed body under that ID returns 409, and a second tenant cannot read the first tenant's page. Compare sent and retrieved IDs before trusting a dashboard.

The preview handles completed native traces up to 128 KB each. The SDK waits up to three seconds for the sink. Local analysis accepts files up to 16 MB. Limit the pilot to test data until you have rate limits, retention, independent access controls and a measured export latency budget. No hosted load test has been run.

## 5. Shadow, canary and rollback

Start Node steering in shadow mode with a nonthrowing decision logger. Compare outcomes to an independent ledger. Review all critical incidents and a random sample of unflagged cases. Add confirmed misses to the regression suite and rerun both versions.

Before enabling reconciliation, confirm that the provider honors stable keys and that an absent receipt is authoritative. Delayed or ambiguous reads require review. Limit rollout to a small cohort with a named release owner. Disable automated writes on an unauthorized effect, duplicate, missing evidence or an unexplained increase in incomplete bookings. Reconcile pending operations before retrying. The application owns this switch and durable state across workers.

## What a scaled deployment would add

The following is a proposed design. The local analyzer and optional collector are implemented. Queues, distributed trace assembly, enterprise identity and the analytics store are design targets.
### Proposed deployment for a design partner

```text
Agent → bounded local exporter → regional OTLP gateway → durable event log
                                    │                        │
                             tenant + policy          trace assembly
                                                             │
                     encrypted replay store ← normalized spans → analytics store
                                                                    │
                           human review ← incident groups ← versioned detectors
                                 │
                         regression fixture → CI comparison → release owner
```

1. **Keep agent execution independent.** Move export to a bounded background worker. On saturation shed low-priority telemetry first, count dropped records and alert on incomplete evidence. Never repeat a business action to recover telemetry. Require complete case manifests for CI so a missing stream cannot authorize a release.
2. **Isolate customers at ingress.** Bind tenant identity to authenticated credentials, enforce regional routing, quotas and payload limits, and redact before durable storage. Apply tenant scoping to partitions, queries, caches, fixtures and exports. Test isolation with identical trace IDs in different tenants. Separate trace viewing, fixture export, policy editing and release approval privileges. Record access and changes in an audit log.
3. **Handle retries and late data.** Partition by tenant and trace ID. Deduplicate by tenant, trace and span ID with conflict detection. Track an event-time window, mark incomplete traces provisional, recompute on late arrivals and version corrections. Reconcile downstream effects across traces by tenant, workflow and durable operation ID. Keep detector versions and sampling decisions with findings.
4. **Separate analytics from replay.** Use a column-oriented store for time-window aggregates and an encrypted object store for opt-in redacted fixtures. Bound metric cardinality. Keep individual IDs in drill-down data. Set retention by tenant, propagate deletion to derived data and test recovery from backups.
5. **Roll out in shadow mode.** The platform owner monitors queue age, drop rate, incomplete traces, duplicate ingestion and cost per million spans. The workflow owner adjudicates false alarms and sampled clean runs. Compare a canary against the same held-out cases. Revert a detector by version if it hides known incidents or overwhelms reviewers. Any live write control belongs in the application's transaction boundary.

### Capacity model and acceptance tests

An illustrative tenant fleet doing **100 runs/s × 12 spans/run × 1 KB/span** generates 1,200 spans/s and 103.68 GB/day before compression, indexes or replicas. A 10× burst lasting five minutes with consumers still at 1,200 spans/s creates a 3.24 GB backlog. At 2,400 spans/s after the burst, normal traffic leaves 1,200 spans/s of spare capacity, so draining takes 45 minutes. Provision headroom or scale consumers earlier.

Before claiming production readiness, replay varied traces for 24 hours at the target rate. Add bursts, exporter restarts, late receipts, duplicate messages, a noisy tenant and a storage outage. Proposed pilot targets are p95 visibility under 60 seconds at steady load, under 5 ms added p95 request latency, zero cross-tenant reads and zero silent loss of mandatory release cases. Verify by comparing sent and persisted IDs and checking business outcomes against a separate ledger. Publish failures and cost with the results. These targets have not been tested.
