# From incident to tested correction

Open **Workspace → Compare three policies** in Faultdeck.html. Inspect original → select the lost-reply trace → expand the two reserve calls. They have different receipts for the same operation. Inspect recovery to see the lookup and the release contract.

## Run locally

Use Node 22.13+ in the checkout. No model key or remote service required.

```sh
node cli.mjs discover media/original.jsonl
node cli.mjs repair examples/retrying.mjs examples/trial.json examples/outcomes.json examples/recovery.mjs
node cli.mjs chaos examples/recovery.mjs examples/trial.json > candidate.jsonl
node cli.mjs test candidate.jsonl media/original.jsonl --contract examples/outcomes.json --ci
```

The optional output must be a new sibling .mjs file. Omit it to preview. The repair command loads trusted JavaScript with local permissions. Provide a stateless default export receiving an object with input and call. The sandbox supplies tool doubles. Never include live clients or credentials in a test adapter.

### Discover and attribute

Discovery groups by the first write or first instrumented tool and shows ordered variants, including retries. It works on unlabeled exports. Groups can conflate jobs sharing a tool. Use reviewed workflow and case IDs for gating. Node records a best-effort file basename and line for instrumented calls. Code locations identify where to investigate. Wrappers, source maps and bundled code can obscure the cause. OTLP can supply faultdeck.source. Do not include paths containing personal data.

### Define success independently

Version-control [a contract](examples/outcomes.json) before testing. Each workflow and caseId pair needs named check spans. Optional effects maps logical operation IDs to exact distinct committed receipt counts. When present it rejects undeclared writes. Include independent business checks, particularly for zero-write cases where missing telemetry can look like success. CI requires --contract FILE or .faultdeck/contract.json. A plain test without either flag is exploratory. Review assertions with a domain owner and keep unseen cases for final validation.

### Steer one tool

```js
import { steer } from "faultdeck"
const guarded = steer(dispatch, {
  tool: "reserve",
  mode: "shadow",
  onDecision: event => console.log(event.action)
})
await guarded({ name: "reserve", operation: "B42", write: true })
```

Create one instance per task. Use a nonthrowing decision callback. Shadow observes. Block holds a write whose outcome is unknown: a timeout or a connection dropped mid-request. Reconcile issues a lookup after one of those. Any other error is passed through to your code. The provider must honor a stable key, return an opaque string effect on success and implement lookup by operation. Only authoritative absence represented by { effect: null } permits one retry. Route uncertain or failed operations to review. After a definite failure the wrapper holds that operation for the rest of the task. A second call with the same operation ID is refused without being sent, so retrying a rejected write is a decision your code makes with a new instance. Implement access checks, timeouts and durable idempotency at the provider. The wrapper handles sync and async dispatch and has process-local state. It cannot serialize other workers. Use a distinct operation ID per intended effect and a dedicated lookup adapter for that provider.

The generated module selects a single failing write tool and wraps the original agent. It leaves the original unchanged. It requires both timeout positions and a clean scenario, passing outcomes, no release blockers and at least one fix. It supports this specific recovery pattern. The application must import the wrapper to adopt it. The [manual GitHub workflow](.github/workflows/repair.yml) reruns it in a read-only job, then opens a draft from a separate job. Only run reviewed adapters on the default branch. Requires GitHub Actions permissions for branches and draft PRs. No merge or deployment is automated.

## Optional remote ingestion preview

The [worker](deploy/worker.js) accepts one complete native trace per HTTPS POST to /traces, up to 128 KB. The limit applies to the request and to the stored record, so a trace with thousands of spans can be refused below that size. Multiple worker instances can share a D1 database. Initialize with deploy/schema.sql, replace the database ID in deploy/wrangler.toml, configure TOKENS as a secret JSON map from independent random bearer tokens (32+ characters) to tenant IDs and deploy with Wrangler. Configure edge rate limits and deletion schedules before sending real traces. Tokens grant both read and write for one tenant. Use synthetic data first.

```js
import { observe, remoteSink } from "faultdeck"
const run = observe({
  workflow: "booking",
  sink: remoteSink("https://YOUR-WORKER/traces", process.env.FAULTDECK_TOKEN),
  onError: () => console.warn("Missing trace")
}, agent)
```

GET /traces?after=0 with the same Authorization bearer token returns up to ten normalized JSONL records. Pass the x-next response header as the next cursor until empty. The cursor counts that tenant's own traces. Save pages locally and open in Workspace. Identical retries return the original sequence, conflicting IDs return 409. The Node sink awaits delivery with a three-second timeout. No background queue, automatic retries, tenant-specific retention or multi-region database failover. The handler was tested in process against SQLite. Hosted behavior and capacity remain unverified.
