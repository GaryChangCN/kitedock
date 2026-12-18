// Display names never participate in routing or authorization.
export function validLabel(label) {
  return (
    typeof label === "string" &&
    label === label.trim() &&
    /^[\p{L}\p{N} _.-]{1,40}$/u.test(label) &&
    /[\p{L}\p{N}_-]/u.test(label)
  );
}

export function labelHeaders(label) {
  return /^[a-zA-Z0-9_-]{1,40}$/.test(label)
    ? { "X-KiteDock-Label": label }
    : { "X-KiteDock-Name": encodeURIComponent(label) };
}

export function readLabel(headers) {
  const name = headers["x-kitedock-name"];
  if (name === undefined) return headers["x-kitedock-label"];
  if (headers["x-kitedock-label"] !== undefined) return;
  try {
    return decodeURIComponent(name);
  } catch {
    return;
  }
}
