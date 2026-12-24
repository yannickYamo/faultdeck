// Deliberately unsafe negative control. Retry creates a second reservation.
export default function reserve({ call, input }) {
  const request = { name: "reserve", operation: input.booking, write: true };
  try {
    return call(request);
  } catch {
    return call(request);
  }
}
