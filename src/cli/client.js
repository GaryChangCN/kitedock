import { WebSocket } from "ws";
import { connect } from "../desktop/session.js";

export function start({ url, id, key, apps, resolve, log = console.log }) {
  const headers = { Authorization: "Bearer " + key, "X-Mirror-Device": id };
  let stopped = false,
    retry,
    failures = 0,
    agent;
  function dial(path, extra = {}) {
    const ws = new WebSocket(url + path, {
      headers: { ...headers, ...extra },
      handshakeTimeout: 10000,
      perMessageDeflate: false,
      maxPayload: 131072,
    });
    ws.on("error", () => ws.terminate());
    let timer;
    function heartbeat() {
      clearTimeout(timer);
      timer = setTimeout(() => ws.terminate(), 65000);
    }
    ws.on("ping", heartbeat);
    ws.on("open", heartbeat);
    ws.once("close", () => clearTimeout(timer));
    return ws;
  }
  const pipes = new Set();
  function register() {
    const ws = (agent = dial("/agent"));
    // Probe independently. A first Swift build or a sleeping desktop must
    // not hold back ready applications or repeatedly mark them offline.
    const availability = apps.map(({ id }) => ({ id, online: false }));
    const timers = new Set();
    let report;
    function publish() {
      report = undefined;
      if (!stopped && ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify(availability));
    }
    async function update(app, index) {
      let online = false;
      try {
        await resolve(app);
        online = true;
      } catch {
        // Other applications on the same Mac remain available.
      }
      if (stopped || ws.readyState !== WebSocket.OPEN) return;
      if (availability[index].online !== online) {
        availability[index].online = online;
        report ??= setTimeout(publish, 30);
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        update(app, index);
      }, 15000);
      timers.add(timer);
    }
    ws.once("open", () => {
      failures = 0;
      log(
        "Connected. Sharing " +
          apps.map((a) => a.label).join(", ") +
          ". Press Ctrl+C to stop.",
      );
      report = setTimeout(publish, 40);
      apps.forEach(update);
    });
    ws.on("message", (raw, binary) => {
      if (stopped || binary || raw.length > 512) return;
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      const app = apps.find((a) => a.id === m?.app);
      if (
        !app ||
        !(app.channels ?? ["dom", "frames"]).includes(m.channel) ||
        !/^[\w-]{43}$/.test(m.ticket) ||
        pipes.size >= 8
      )
        return;
      const stream = dial("/stream", { "X-Mirror-Ticket": m.ticket });
      pipes.add(stream);
      stream.once("close", () => {
        pipes.delete(stream);
        log("Session closed: " + app.label);
      });
      stream.once("open", () => {
        if (stopped || ws.readyState !== 1) return stream.close();
        log("Browser connected: " + app.label + " (" + m.channel + ")");
        connect(stream, {
          key: id + "/" + app.id,
          channel: m.channel,
          modern: m.modern === true,
          open: () => resolve(app),
        });
      });
    });
    ws.once("close", (code) => {
      if (code === 4004) {
        stopped = true;
        log("Device revoked. Run kitedock device logout before pairing again.");
      }
      clearTimeout(report);
      for (const timer of timers) clearTimeout(timer);
      for (const p of pipes) p.terminate();
      if (!stopped) {
        log("Disconnected. Check server, device ID and key. Retrying…");
        retry = setTimeout(
          register,
          Math.min(30000, 2000 * 2 ** Math.min(failures++, 4)),
        );
      }
    });
  }
  register();
  return () => {
    stopped = true;
    clearTimeout(retry);
    agent.terminate();
    for (const p of pipes) p.terminate();
  };
}
