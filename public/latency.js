// Browser JS cannot observe WebSocket control frames. Time a round trip through
// the relay to the actual desktop client, on the existing authenticated stream.
export function latency(report, stalled) {
  let serial = 0,
    pending,
    received = false,
    misses = 0,
    supported = false,
    timer;
  function stop() {
    clearInterval(timer);
    pending = null;
    misses = 0;
    received = supported = false;
    report(null);
  }
  function start(ws) {
    stop();
    function beat() {
      if (ws.readyState !== 1 || document.hidden) return;
      if (pending) {
        report(null, true);
        // A delayed pong behind a large frame is not a broken connection.
        // Pre-heartbeat clients can remain idle indefinitely.
        if (!received && supported && ++misses >= 3) {
          stop();
          stalled?.(ws);
          return;
        }
      }
      received = false;
      pending = { id: ++serial, at: performance.now() };
      ws.send(JSON.stringify({ type: "ping", id: serial }));
    }
    beat();
    timer = setInterval(beat, 5000);
  }
  function activity() {
    received = true;
    misses = 0;
  }
  function pong(id) {
    if (!pending || pending.id !== id) return;
    supported = true;
    activity();
    const elapsed = performance.now() - pending.at;
    pending = null;
    report(Math.round(elapsed));
  }
  return { start, stop, pong, activity };
}
