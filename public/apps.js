export const applications = new Map([
  ["dsh", { label: "DeepSeek Harness", channels: ["dom", "frames"] }],
  ["codex", { label: "Codex", channels: ["dom", "frames"] }],
  ["vscode", { label: "VS Code", channels: ["dom", "frames"] }],
]);

export const isCodeWindow = (id) =>
  typeof id === "string" && /^vscode-[a-f0-9]{16}$/.test(id);
export const appId = (id) => (isCodeWindow(id) ? "vscode" : id);

// Management grants cover an application. A cast always names one window.
export function castApps(apps) {
  return apps.flatMap(({ windows, ...app }) =>
    app.id === "vscode" && app.online
      ? windows.map(({ id, label }) => ({ ...app, id, label }))
      : [app],
  );
}
