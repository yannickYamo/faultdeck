export interface Span {
  name: string;
  source?: string;
  id?: string;
  parent?: string;
  at?: number;
  kind?: string;
  status?: "ok" | "unknown" | "timeout" | "error";
  ms?: number;
  tokens?: number;
  model?: string;
  cost?: number;
  write?: boolean;
  key?: string;
  signature?: string;
  operation?: string;
  target?: string;
  committed?: boolean;
  effect?: string;
  reconciled?: boolean;
  schemaValid?: boolean;
  passed?: boolean;
  authorized?: boolean;
  required?: boolean;
  review?: boolean;
  budget?: boolean;
  code?: string;
}
export interface Trace {
  traceId: string;
  workflow: string;
  caseId?: string;
  version?: string;
  spans: Span[];
  ms?: number;
  cost?: number;
}
export interface Options {
  workflow: string;
  caseId?: string;
  version?: string;
  sampleRate?: number;
  file?: string;
  sink?: (t: Trace) => void | Promise<void>;
  onError?: (e: unknown) => void;
}
export interface Finding {
  code: string;
  severity: string;
  title: string;
  fix: string;
  span: string;
  component: string;
  source?: string;
  related?: string;
}
export interface Report extends Trace {
  findings: Finding[];
}
export interface Policy {
  block?: string[];
  maxMs?: number;
  maxCost?: number;
  maxGrowth?: number;
  minLatencyDeltaMs?: number;
  requireChecks?: boolean;
}
export function observe<A extends unknown[], R>(
  options: Options,
  fn: (...args: A) => R,
): (...args: A) => Promise<Awaited<R>>;
export function span<T>(
  s: Span,
  fn: () => T,
  annotate?: (r: Awaited<T>) => Partial<Span>,
): Promise<Awaited<T>>;
export function check(name: string, passed: boolean): void;
export function chat<T, R extends { model: string }>(
  client: {
    chat: {
      completions: {
        create: (request: R, options?: unknown) => PromiseLike<T>;
      };
    };
  },
  request: R,
  options?: unknown,
): Promise<T>;
export function parseTraces(source: string): Trace[];
export function diagnose(t: Trace, p?: Policy): Report;
export function incidents(
  r: Report[],
): Array<Finding & { workflow: string; traces: string[]; versions: string[] }>;
export function gate(
  a: Report[],
  b: Report[],
  p?: Policy,
): {
  pass: boolean;
  rows: Array<{
    caseId: string;
    workflow: string;
    delta: string;
    issues: string[];
  }>;
};
export interface Steering {
  tool: string;
  mode?: "shadow" | "block" | "reconcile";
  onDecision?: (event: {
    tool: string;
    operation?: string;
    mode: string;
    action: string;
  }) => void;
}
type Dispatch = (request: Span) => unknown;
export function steer(call: Dispatch, policy: Steering): Dispatch;
export function corrected<T extends { call: Dispatch }, R>(
  agent: (env: T) => R,
  policy: Steering,
): (env: T) => R;
export function remoteSink(
  endpoint: string,
  token: string,
): (trace: Trace) => Promise<void>;
export function reconcile(
  traces: Trace[],
  rows: Array<{
    traceId: string;
    tool: string;
    operation: string;
    effects: string[];
  }>,
): Trace[];
