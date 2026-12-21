import "./activity.js";
import { setupGuide } from "./setup.js";

const account = document.getElementById("account");
const list = document.getElementById("computers");
setupGuide(document.getElementById("instructions"), {
  finish: () => location.assign("/"),
});
async function load() {
  const response = await fetch("/api/paired");
  if (response.status === 403) return location.replace("/");
  if (!response.ok) throw Error();
  const { devices } = await response.json();
  account.textContent = devices.length + " 台已配对电脑";
  list.replaceChildren();
  for (const { id, label, online } of devices) {
    const item = document.createElement("li"),
      name = document.createElement("strong"),
      state = document.createElement("span"),
      revoke = document.createElement("button");
    name.textContent = label;
    state.textContent = online ? "在线" : "离线";
    state.classList.toggle("online", online);
    revoke.textContent = "移除";
    revoke.onclick = async () => {
      if (!confirm("确认移除 " + label + " 并立即断开连接？")) return;
      revoke.disabled = true;
      try {
        const result = await fetch("/api/revoke/" + id, { method: "POST" });
        if (!result.ok) throw Error();
        await load();
      } catch {
        revoke.disabled = false;
        account.textContent = "操作失败，请刷新后重试。";
      }
    };
    item.append(name, state, revoke);
    list.append(item);
  }
}
load().catch(() => (account.textContent = "暂时无法加载，请刷新后重试。"));
