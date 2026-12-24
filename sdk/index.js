export { reconcile } from "../web/ledger.js";
import { isTimeout, isDropped } from "./timeout.js";
import { site } from "./site.js";
export { steer, corrected } from "./steer.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { normalizeRun } from "../web/normalize.js";
export { parseTraces } from "../web/normalize.js";
export { diagnose, incidents, gate } from "../web/diagnose.js";
const context = new AsyncLocalStorage();

async function append(file, trace) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await appendFile(file, JSON.stringify(trace) + "\n", { mode: 0o600 });
}
// Only caller-supplied metadata is recorded. Never log inputs, results or exception text.
function start(store, meta) {
  const id = String(store.trace.spans.length + 1);
  const event = {
    ...meta,
    id,
    parent: store.parent,
    at: Date.now(),
    status: "unknown",
  };
  store.trace.spans.push(event);
  return event;
}
async function measured(store, meta, fn, annotate) {
  const event = start(store, meta),
    startMs = performance.now();
  try {
    const result = await context.run({ ...store, parent: event.id }, fn);
    event.status = "ok";
    if (annotate) {
      try {
        Object.assign(event, annotate(result), {
          id: event.id,
          name: meta.name,
        });
      } catch {
        event.schemaValid = false;
      }
    }
    return result;
  } catch (error) {
    // Only a write can leave an external effect behind a lost reply.
    event.status = isTimeout(error)
      ? "timeout"
      : meta.write && isDropped(error)
        ? "unknown"
        : "error";
    throw error;
  } finally {
    event.ms = performance.now() - startMs;
  }
}
export async function span(meta, fn, annotate) {
  const store = context.getStore();
  return store
    ? measured(store, { source: site(), ...meta }, fn, annotate)
    : fn();
}
export function check(name, passed) {
  const store = context.getStore();
  if (store) start(store, { name, passed, kind: "check" }).status = "ok";
}
async function save(options, trace) {
  try {
    const normalized = normalizeRun(trace);
    if (options.sink) await options.sink(normalized);
    else await append(options.file ?? ".faultdeck/traces.jsonl", normalized);
  } catch (error) {
    // A telemetry failure must never retry an already completed business action.
    try {
      await (
        options.onError ??
        (() => console.warn("Faultdeck could not save a trace"))
      )(error);
    } catch {}
  }
}
export function observe(options, fn) {
  if (
    options.sampleRate != null &&
    !(options.sampleRate >= 0 && options.sampleRate <= 1)
  )
    throw Error("Invalid sampleRate");
  return async function (...args) {
    if (options.sampleRate != null && Math.random() >= options.sampleRate)
      return fn.apply(this, args);
    const trace = {
      traceId: randomUUID(),
      workflow: options.workflow,
      caseId: options.caseId,
      version: options.version,
      spans: [],
    };
    const store = { trace };
    try {
      return await measured(
        store,
        { kind: "agent", name: options.workflow },
        () => fn.apply(this, args),
      );
    } finally {
      const root = trace.spans[0];
      trace.ms = root.ms;
      await save(options, trace);
    }
  };
}
// An OpenAI-compatible client wrapper. Return the original completion to its caller.
export function chat(client, request, options) {
  return span(
    { kind: "model", name: "chat.completions", model: request.model },
    () => client.chat.completions.create(request, options),
    (res) => ({
      tokens: res.usage?.prompt_tokens,
      model: res.model ?? request.model,
    }),
  );
}

// The SDK's save boundary reports collector errors without retrying agent work.
export function remoteSink(endpoint, token) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || !token || token.length < 32)
    throw Error("Expected HTTPS and a tenant token");
  return async (trace) => {
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(normalizeRun(trace)),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw Error("Collector status " + res.status);
  };
}
