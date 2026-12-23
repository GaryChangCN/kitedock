import { WebSocket } from "ws";
import { connect } from "../desktop/session.js";

export function start({
  url,
  id,
  key,
  apps,
  resolve,
  manager,
  onRevoke,
  log = console.log,
}) {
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
    const availability = apps.map(({ id }) => ({
      id,
      online: false,
      ...(manager
        ? {
            state: "checking",
            enabled: manager.enabled(id),
            version: manager.version,
          }
        : {}),
    }));
    const timers = new Map(),
      generations = apps.map(() => 0);
    let executing = false;
    let report;
    function publish() {
      report = undefined;
      if (!stopped && ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify(availability));
    }
    async function update(app, index) {
      const revision = ++generations[index];
      clearTimeout(timers.get(index));
      let row = { id: app.id, online: false };
      try {
        if (manager) row = await manager.status(app);
        else {
          await resolve(app);
          row.online = true;
        }
      } catch {
        /* Continue probing other applications independently. */
      }
      if (
        stopped ||
        ws.readyState !== WebSocket.OPEN ||
        generations[index] !== revision
      )
        return;
      if (JSON.stringify(availability[index]) !== JSON.stringify(row)) {
        availability[index] = row;
        report ??= setTimeout(publish, 30);
      }
      timers.set(
        index,
        setTimeout(() => update(app, index), 15000),
      );
    }
    async function command(m, app) {
      const active = () =>
        !stopped && agent === ws && ws.readyState === WebSocket.OPEN;
      if (
        !manager ||
        typeof m.request !== "string" ||
        !/^[\w-]{43}$/.test(m.request)
      )
        return;
      const reply = (result) => {
        if (!active()) return;
        ws.send(JSON.stringify({ request: m.request, result }), (error) => {
          if (!error && ["restarting", "updated"].includes(result))
            manager.restart();
        });
      };
      if (executing) return reply("busy");
      executing = true;
      try {
        let result = await manager.run(m, app, active);
        if (!active()) return;
        if (app) {
          if (
            result === "ok" &&
            (m.action === "stop" || m.action === "restart")
          )
            for (const pipe of pipes)
              if (pipe.app === app.id)
                pipe.close(m.action === "stop" ? 4014 : 4010);
          const index = apps.indexOf(app);
          await update(app, index);
          if (
            result === "ok" &&
            m.action !== "stop" &&
            !availability[index].online
          )
            result =
              availability[index].state === "permission"
                ? "permission"
                : "failed";
          clearTimeout(report);
          publish();
        }
        reply(result);
      } finally {
        executing = false;
      }
    }
    ws.once("open", () => {
      failures = 0;
      if (manager) log("Connected. Manage apps in the web dashboard.");
      else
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
      if (m?.type === "manage") return command(m, app);
      if (
        !app ||
        (manager &&
          (!manager.enabled(app.id) ||
            !availability[apps.indexOf(app)].online)) ||
        !(app.channels ?? ["dom", "frames"]).includes(m.channel) ||
        !/^[\w-]{43}$/.test(m.ticket) ||
        pipes.size >= 8
      )
        return;
      const stream = dial("/stream", { "X-Mirror-Ticket": m.ticket });
      stream.app = app.id;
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
        onRevoke?.();
        log("Device revoked. Run kitedock device logout before pairing again.");
      }
      clearTimeout(report);
      for (const timer of timers.values()) clearTimeout(timer);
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
