// Browser JS cannot observe WebSocket control frames. Time a round trip through
// the relay to the actual desktop client, on the existing authenticated stream.
export function latency(report) {
  let serial = 0,
    pending,
    timer;
  function stop() {
    clearInterval(timer);
    pending = null;
    report(null);
  }
  function start(ws) {
    stop();
    function beat() {
      if (ws.readyState !== 1 || document.hidden) return;
      if (pending) report(null, true);
      pending = { id: ++serial, at: performance.now() };
      ws.send(JSON.stringify({ type: "ping", id: serial }));
    }
    beat();
    timer = setInterval(beat, 5000);
  }
  function pong(id) {
    if (!pending || pending.id !== id) return;
    const elapsed = performance.now() - pending.at;
    pending = null;
    report(Math.round(elapsed));
  }
  return { start, stop, pong };
}
