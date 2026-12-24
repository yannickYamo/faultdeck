// This connector has no live API credentials. Only the harness supplies call().
export default function reserve({ call, input }) {
  const request = {
    name: "reserve",
    operation: input.booking,
    write: true,
    key: input.booking,
  };
  try {
    return call(request);
  } catch (e) {
    if (e.code !== "timeout") throw e;
    const existing = call({
      kind: "lookup",
      name: "lookup",
      operation: input.booking,
    });
    return existing.effect ? existing : call(request);
  }
}
