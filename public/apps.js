// Shared by the CLI, relay allowlist and setup guide. Keep "all" scoped to
// the original two apps so existing startup scripts never grant new access.
export const legacyApps = ["codex", "dsh"];
export const applications = new Map([
  ["dsh", { label: "DeepSeek Harness", channels: ["dom", "frames"] }],
  ["codex", { label: "Codex", channels: ["dom", "frames"] }],
  ["opencode", { label: "OpenCode", native: true, channels: ["frames"] }],
  ["antigravity", { label: "Antigravity", native: true, channels: ["frames"] }],
]);
