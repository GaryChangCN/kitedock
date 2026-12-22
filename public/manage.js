import "./activity.js";
import { hideDevice, forgetStoredDevice } from "./workspace.js";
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
  const { devices, user } = await response.json();
  account.textContent = devices.length + " 台已配对电脑";
  list.replaceChildren();
  for (const { id, label, online, hidden } of devices) {
    const item = document.createElement("li"),
      name = document.createElement("strong"),
      state = document.createElement("span"),
      revoke = document.createElement("button");
    name.textContent = label;
    state.textContent = online ? "在线" : hidden ? "已隐藏" : "离线";
    state.classList.toggle("online", online);
    revoke.textContent = "解除配对";
    revoke.onclick = async () => {
      if (
        !confirm(
          "确认解除与“" + label + "”的配对并断开连接？再次使用需要重新登录。",
        )
      )
        return;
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
    item.append(name, state);
    if (!online && !hidden) {
      const remove = document.createElement("button");
      remove.className = "remove-device";
      remove.textContent = "从列表删除";
      remove.setAttribute("aria-label", "从列表删除 " + label);
      remove.onclick = async () => {
        remove.disabled = revoke.disabled = true;
        try {
          const removed = await hideDevice({ id, label });
          if (removed === null) return;
          if (removed) forgetStoredDevice(user, id);
          await load();
          if (!removed)
            account.textContent = "该设备已重新上线，未从列表删除。";
        } catch {
          account.textContent = "未能确认删除结果，请刷新设备列表。";
        } finally {
          remove.disabled = revoke.disabled = false;
        }
      };
      item.append(remove);
    }
    if (hidden) {
      const restore = document.createElement("button");
      restore.className = "restore";
      restore.textContent = "恢复显示";
      restore.onclick = async () => {
        restore.disabled = true;
        try {
          const result = await fetch("/api/restore/" + id, { method: "POST" });
          if (!result.ok) throw Error();
          await load();
        } catch {
          restore.disabled = false;
          account.textContent = "恢复失败，请刷新后重试。";
        }
      };
      item.append(restore);
    }
    item.append(revoke);
    list.append(item);
  }
}
load().catch(() => (account.textContent = "暂时无法加载，请刷新后重试。"));
