// Fetch may wrap undici errors in TypeError.cause. Never inspect message text.
const timeoutCodes = new Set([
  "timeout",
  "ETIMEDOUT",
  "ECONNABORTED",
  "ESOCKETTIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
export function isTimeout(error) {
  for (let depth = 0; error && depth < 6; depth++, error = error.cause) {
    if (
      error.name === "TimeoutError" ||
      error.name === "ETIMEDOUT" ||
      timeoutCodes.has(error.code)
    )
      return true;
  }
  return false;
}
// A dropped connection is as ambiguous as a timeout. The request may have
// been committed before the socket closed. A refused connection is not listed.
const dropCodes = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
export function isDropped(error) {
  for (let depth = 0; error && depth < 6; depth++, error = error.cause)
    if (dropCodes.has(error.code)) return true;
  return false;
}
export const isUnresolved = (error) => isTimeout(error) || isDropped(error);
