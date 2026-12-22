// Only canonical IPv4 literals. Never resolve a hostname to decide whether
// credentials may be sent over plain HTTP.
export function privateIPv4(value) {
  if (typeof value !== "string") return false;
  const parts = value.split(".");
  if (
    parts.length !== 4 ||
    !parts.every((s) => /^(0|[1-9]\d{0,2})$/.test(s) && Number(s) <= 255)
  )
    return false;
  const [a, b] = parts.map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

export function lanOrigin(value) {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      ["http:", "https:"].includes(url.protocol) &&
      url.port !== "0" &&
      privateIPv4(url.hostname)
    );
  } catch {
    return false;
  }
}
