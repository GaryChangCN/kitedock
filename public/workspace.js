import { applications } from "./apps.js";

export const tabId = (tab) => tab.host + "/" + tab.app;

// Labels, current availability and permitted channels come from the catalog.
// Do not keep snapshots, clipboard contents or drafts in localStorage.
export function savedTabs(tabs) {
  return JSON.stringify(
    [...tabs.values()].map(({ host, app, mode }) => ({ host, app, mode })),
  );
}

export function restoreTabs(raw, devices) {
  const tabs = new Map();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return tabs;
  }
  if (!Array.isArray(data)) return tabs;
  for (const entry of data) {
    const { host, app, mode } = entry ?? {};
    const device = devices.find((d) => d.id === host);
    const spec = applications.get(app);
    if (!device || !spec?.channels.includes(mode)) continue;
    const tab = {
      host,
      app,
      mode,
      deviceName: device.label,
      appName: spec.label,
      streamName: mode === "dom" ? "DOM 流" : "画面流",
    };
    tabs.set(tabId(tab), tab);
  }
  return tabs;
}
