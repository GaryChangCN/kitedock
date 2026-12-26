// Installation is optional. The console always loads from the network.
(() => {
  const button = document.getElementById("install");
  if (!button || !window.isSecureContext || navigator.standalone) return;

  const standalone = matchMedia("(display-mode: standalone)");
  let pending;
  let installed = false;
  function update() {
    button.hidden = installed || standalone.matches;
  }
  update();
  standalone.addEventListener("change", update);
  window.addEventListener("appinstalled", () => {
    installed = true;
    pending = null;
    update();
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    if (button.hidden) return;
    event.preventDefault();
    pending = event;
  });

  button.addEventListener("click", async () => {
    if (pending) {
      const prompt = pending;
      pending = null;
      button.disabled = true;
      try {
        await prompt.prompt();
        return;
      } catch {
        // A browser may invalidate a deferred prompt after navigation.
      } finally {
        button.disabled = false;
      }
    }
    showHelp();
  });

  function instructions() {
    const ua = navigator.userAgent;
    if (
      /iPad|iPhone|iPod/.test(ua) ||
      (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
    )
      return "用 Safari 打开控制台，轻点「分享」→「添加到主屏幕」。如果看到「作为网页 App 打开」，请开启它，再轻点「添加」。";
    if (/Android/.test(ua))
      return "用 Chrome 打开控制台，轻点右上角菜单 →「添加到主屏幕」→「安装」。";
    if (/Macintosh/.test(ua) && /Version\/.+Safari\//.test(ua))
      return "在 Safari 菜单栏选择「文件」→「添加到程序坞」，然后点击「添加」。";
    return "用 Chrome 或 Edge 打开控制台，点击地址栏右侧的安装图标，或在浏览器菜单中选择将此网站安装为应用。";
  }

  function showHelp() {
    const dialog = document.createElement("dialog");
    dialog.id = "installHelp";
    dialog.setAttribute("aria-labelledby", "installTitle");
    const title = document.createElement("h2");
    title.id = "installTitle";
    title.textContent = "安装 KiteDock";
    const steps = document.createElement("p");
    steps.textContent = instructions();
    const note = document.createElement("p");
    note.textContent = "安装后可在独立窗口中打开控制台，投屏仍需联网。";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "知道了";
    close.onclick = () => dialog.close();
    dialog.append(title, steps, note, close);
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
  }
})();
