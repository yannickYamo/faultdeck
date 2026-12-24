// Emit a basename and line number only, never an absolute path or stack.
export function site() {
  const frames = new Error().stack?.split("\n").slice(2) ?? [];
  for (const line of frames) {
    if (/\/sdk\/(sandbox|index|steer|site)\.js:/.test(line)) continue;
    const match = line.match(/\/([\w.-]+\.[cm]?[jt]s):(\d+):\d+\)?$/);
    if (match) return match[1] + ":" + match[2];
  }
}
