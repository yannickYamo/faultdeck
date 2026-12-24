import type { Span, Report } from "./index.js";
export interface Scenario {
  id: string;
  workflow: string;
  tool: string;
  fault:
    | "none"
    | "timeout-before"
    | "timeout-after"
    | "error"
    | "rate-limit"
    | "schema"
    | "stale";
  index?: number;
  input?: unknown;
  responses?: Record<string, unknown>;
  expectedWrites?: Record<string, number>;
}
export function simulate(
  spec: Scenario,
  agent: (env: { input: unknown; call: (s: Span) => unknown }) => unknown,
): Promise<Report>;
