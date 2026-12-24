// Only operational metadata crosses the import boundary. Never copy raw
// arguments, completion text, exception messages or arbitrary OTLP attributes.
const textFields = [
  "id",
  "parent",
  "name",
  "kind",
  "operation",
  "target",
  "key",
  "effect",
  "model",
  "signature",
  "source",
  "status",
  "code",
];
const numberFields = ["ms", "tokens", "cost", "at"];
const boolFields = [
  "write",
  "reconciled",
  "schemaValid",
  "committed",
  "budget",
  "passed",
  "review",
  "required",
  "authorized",
];
export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
function label(value) {
  ensure(
    typeof value === "string" &&
      value.trim() &&
      value.length <= 256 &&
      !/[\x00-\x1f\x7f]/.test(value),
    "Expected a short non-empty metadata label",
  );
  return value;
}
function metric(value) {
  ensure(
    typeof value === "number" && Number.isFinite(value) && value >= 0,
    "Invalid numeric measurement",
  );
  return value;
}
export function cleanSpan(raw, index) {
  const s = { id: String(index + 1), kind: "tool", status: "ok" };
  for (const k of textFields) if (raw[k] != null) s[k] = label(raw[k]);
  for (const k of numberFields) if (raw[k] != null) s[k] = metric(raw[k]);
  for (const k of boolFields)
    if (raw[k] != null) {
      ensure(typeof raw[k] === "boolean", "Invalid boolean annotation");
      s[k] = raw[k];
    }
  ensure(
    s.name && ["ok", "error", "timeout", "unknown"].includes(s.status),
    "Span needs a name and valid status",
  );
  // Receipt evidence cannot disappear just because an exporter omitted write.
  if (
    s.kind !== "ledger" &&
    (s.committed === true || s.effect) &&
    s.kind !== "lookup"
  )
    s.write = true;
  if (s.kind === "ledger")
    ensure(
      !s.write && s.operation && s.effect && s.committed,
      "Invalid ledger receipt",
    );
  return s;
}
export function normalizeRun(raw) {
  ensure(
    Array.isArray(raw.spans) && raw.spans.length > 0,
    "Expected a nonempty spans array",
  );
  const spans = raw.spans.map(cleanSpan);
  ensure(
    new Set(spans.map((s) => s.id)).size === spans.length,
    "Repeated span ID",
  );
  const out = {
    traceId: label(raw.traceId),
    workflow: label(raw.workflow ?? "unknown"),
    version: label(raw.version ?? "unknown"),
    spans,
  };
  // Bill each annotated span once unless the exporter supplies an aggregate.
  const billed = spans.filter((s) => s.cost != null);
  if (raw.cost == null && billed.length)
    out.cost = metric(billed.reduce((sum, s) => sum + s.cost, 0));
  if (raw.caseId != null) out.caseId = label(raw.caseId);
  for (const field of ["ms", "cost"])
    if (raw[field] != null) out[field] = metric(raw[field]);
  return out;
}
function attributes(entries = []) {
  return Object.fromEntries(
    entries.map(({ key, value: v }) => [
      key,
      v.stringValue ??
        v.boolValue ??
        v.doubleValue ??
        (v.intValue == null ? undefined : Number(v.intValue)),
    ]),
  );
}
function otelStatus(span, a) {
  if (a["faultdeck.status"]) return a["faultdeck.status"];
  if ([2, "STATUS_CODE_ERROR"].includes(span.status?.code)) return "error";
  return [1, "STATUS_CODE_OK"].includes(span.status?.code) ? "ok" : "unknown";
}
function otelSpan(s, a) {
  const f = (k) => a["faultdeck." + k];
  const name = a["gen_ai.tool.name"] ?? a["tool.name"] ?? s.name;
  const kind =
    f("kind") ??
    (a["gen_ai.request.model"]
      ? "model"
      : (a["openinference.span.kind"]?.toLowerCase() ??
        (s.parentSpanId ? "tool" : "agent")));
  const out = {
    name,
    id: s.spanId,
    parent: s.parentSpanId || undefined,
    kind,
    source: f("source"),
    status: otelStatus(s, a),
    model: a["gen_ai.request.model"],
    tokens: a["gen_ai.usage.input_tokens"],
  };
  for (const k of [
    ...boolFields,
    "key",
    "signature",
    "operation",
    "target",
    "effect",
    "cost",
    "code",
  ])
    out[k] = f(k);
  if (s.startTimeUnixNano != null) {
    out.at = Number(s.startTimeUnixNano) / 1e6;
    if (s.endTimeUnixNano != null)
      out.ms =
        Number(BigInt(s.endTimeUnixNano) - BigInt(s.startTimeUnixNano)) / 1e6;
  }
  return out;
}
function addOTel(map, s, resource) {
  const a = { ...resource, ...attributes(s.attributes) };
  const root = !s.parentSpanId;
  const id = label(s.traceId);
  if (!map.has(id)) map.set(id, { traceId: id, spans: [] });
  const r = map.get(id);
  const span = otelSpan(s, a);
  if (root || !r.workflow) {
    r.workflow = a["faultdeck.workflow"] ?? a["service.name"] ?? s.name;
    r.version = a["service.version"];
    r.caseId = a["faultdeck.caseId"];
    if (root) r.ms = span.ms;
  }
  r.spans.push(span);
}
function otelGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    for (const resource of row.resourceSpans) {
      const meta = attributes(resource.resource?.attributes);
      for (const scope of resource.scopeSpans)
        for (const s of scope.spans) addOTel(groups, s, meta);
    }
  }
  return Array.from(groups.values(), (r) => {
    r.spans.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    return normalizeRun(r);
  });
}
// Support both the original scripted export and recorded model trajectories.
function migrate(r, i) {
  const traceId = r.traceId ?? [r.id, r.arm, i + 1].join("/");
  const spans = r.events.map((e) => ({
    name: e.tool,
    status: e.error ? "error" : "ok",
    operation: e.operation,
  }));
  spans.push({ name: "business-outcome", kind: "check", passed: r.pass });
  return normalizeRun({
    traceId,
    workflow: "refund",
    version: r.arm,
    caseId: r.id,
    spans,
  });
}
function parseRows(source) {
  try {
    const data = JSON.parse(source);
    return Array.isArray(data) ? data : [data];
  } catch {
    return source
      .trim()
      .split(/\r?\n/)
      .filter((x) => x.trim())
      .map((line, i) => {
        try {
          return JSON.parse(line);
        } catch {
          throw Error("Invalid JSON at record " + (i + 1));
        }
      });
  }
}
export function parseTraces(source) {
  ensure(
    typeof source === "string" && source.length <= 16000000,
    "Use a trace batch up to 16 MB",
  );
  const rows = parseRows(source);
  ensure(
    rows.length > 0 && rows.every((r) => r && typeof r === "object"),
    "No valid trace records",
  );
  const normal = rows
    .filter((r) => !r.resourceSpans)
    .map((r, i) =>
      r.events && r.arm && typeof r.pass === "boolean"
        ? migrate(r, i)
        : normalizeRun(r),
    );
  const all = normal.concat(otelGroups(rows.filter((r) => r.resourceSpans)));
  ensure(all.length > 0, "No spans found");
  ensure(
    new Set(all.map((t) => t.traceId)).size === all.length,
    "Duplicate trace ID in batch",
  );
  return all;
}
