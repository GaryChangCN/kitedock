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

// Pairing works behind a trusted HTTPS proxy as well as on a private LAN.
export function pairingOrigin(value) {
  try {
    const url = new URL(value);
    return (
      url.origin === value &&
      url.port !== "0" &&
      ((url.protocol === "https:" && /^[a-z0-9.-]+$/.test(url.hostname)) ||
        (url.protocol === "http:" && privateIPv4(url.hostname)))
    );
  } catch {
    return false;
  }
}
