import { applications, appId, isCodeWindow } from "./apps.js";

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
    const spec = applications.get(appId(app));
    const window = device?.apps?.find((a) => a.id === app);
    if (
      app === "vscode" ||
      (isCodeWindow(app) &&
        !window &&
        device?.apps?.some((a) => isCodeWindow(a.id)))
    )
      continue;
    if (!device || !spec?.channels.includes(mode)) continue;
    const tab = {
      host,
      app,
      mode,
      deviceName: device.label,
      appName: window?.label ?? spec.label,
      streamName: mode === "dom" ? "DOM 流" : "画面流",
    };
    tabs.set(tabId(tab), tab);
  }
  return tabs;
}

export function tabStorage(key) {
  return key ? "mirror.tabs.user." + key : "mirror.tabs.local";
}

// Offline removal keeps the pairing. A reconnect while the prompt is open
// wins on the server, so callers must not clear local tabs on conflict.
export async function hideDevice({ id, label }) {
  if (
    !confirm(
      "从「我的设备」删除“" +
        label +
        "”及当前浏览器中的相关标签和草稿？配对会保留，电脑重新上线后自动显示。",
    )
  )
    return null;
  const response = await fetch("/api/hide/" + encodeURIComponent(id), {
    method: "POST",
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 409) return false;
  if (response.status === 403) {
    location.reload();
    return null;
  }
  if (!response.ok) throw Error();
  return true;
}

// The management page has no live tab map. Only touch this account's entries.
export function forgetStoredDevice(user, id, storage = globalThis) {
  if (!user) return;
  try {
    const { localStorage } = storage;
    const key = tabStorage(user);
    const tabs = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(tabs))
      localStorage.setItem(
        key,
        JSON.stringify(tabs.filter((tab) => tab?.host !== id)),
      );
    if (localStorage.getItem("mirror.host") === id)
      localStorage.removeItem("mirror.host");
    localStorage.removeItem("mirror.app." + id);
  } catch {
    // The device list also filters removed devices when restoring the workspace.
  }
}
