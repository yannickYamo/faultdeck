import { observe, span, check, parseTraces, diagnose } from "faultdeck";
import { simulate } from "faultdeck/sandbox";
const f = observe({ workflow: "typed" }, async (id: string) => {
  const r = await span(
    { name: "buy", operation: id },
    () => ({ effect: "abc" }),
    (result) => ({ effect: result.effect }),
  );
  check("effect", !!r.effect);
  return r;
});
const promise: Promise<{ effect: string }> = f("A");
void promise;
diagnose(parseTraces("[]")[0]);
void simulate(
  { id: "x", workflow: "example", tool: "book", fault: "error" },
  async (env) => {
    env.call({ name: "book" });
  },
);
import { corrected, steer, remoteSink } from "faultdeck";
const guarded = steer(() => ({ effect: "one" }), {
  tool: "buy",
  mode: "reconcile",
});
void corrected(({ call }) => call({ name: "buy" }), { tool: "buy" })({
  call: guarded,
});
void remoteSink;
