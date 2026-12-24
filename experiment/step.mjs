import { create, cases } from "../web/engine.js";
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const [i, p, path] = JSON.parse(line);
  const m = create(cases[i], p);
  for (const action of path) m.step(action);
  console.log(JSON.stringify({ input: m.view(), result: m.result() }));
}
