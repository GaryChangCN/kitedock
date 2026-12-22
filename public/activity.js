// A long-running mirror otherwise uses only WebSockets, which cannot renew
// the browser cookie. Never keep a session alive with an idle timer.
if (
  location.protocol === "https:" ||
  document.documentElement.dataset.auth === "pairing"
) {
  let next = 0;
  async function active(event) {
    if (!event.isTrusted || document.hidden || Date.now() < next) return;
    next = Date.now() + 5 * 60_000;
    try {
      const response = await fetch("/auth/renew", {
        method: "POST",
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) return location.replace("/");
      if (!response.ok) next = Date.now() + 30_000;
    } catch {
      next = Date.now() + 30_000;
    }
  }
  for (const type of [
    "pointerdown",
    "wheel",
    "keydown",
    "input",
    "visibilitychange",
  ])
    document.addEventListener(type, active, { capture: true, passive: true });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) active(event);
  });
}
