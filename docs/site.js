const $ = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const english = document.documentElement.lang === "en";
const language = $(".language");
function linkSection() {
  if (language) language.hash = location.hash;
}
linkSection();
window.addEventListener("hashchange", linkSection);
const menu = $(".menu");
function toggleNav(open) {
  $("#nav").classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
  menu.querySelector("use").setAttribute("href", open ? "#close" : "#menu");
}
document.addEventListener("click", (event) => {
  toggleNav(menu.contains(event.target) && !$("#nav").classList.contains("open"));
});

const dialog = $("dialog");
const shots = all(".switcher button");
let current = 0;
function select(buttons, active) {
  for (const button of buttons)
    button.setAttribute("aria-pressed", String(button === active));
}
function slide(index) {
  current = (index + shots.length) % shots.length;
  const button = shots[current];
  select(shots, button);
  const { file, desc } = button.dataset;
  for (const image of all(".photo img,.zoom img")) {
    image.src = "assets/" + file + ".png";
    image.alt = desc;
  }
  $(".caption").textContent = desc;
  $("dialog .address").textContent = button.textContent;
  $(".zoom").classList.remove("full");
  $(".zoom").scrollTo(0, 0);
}
$(".canvas-preview")?.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  slide(shots.findIndex(button => button.dataset.file === "canvas"));
  dialog.showModal();
});
shots.forEach((button, i) => button.onclick = () => slide(i));
for (const button of all(".next,.prev"))
  button.onclick = () => slide(current + (button.matches(".next") ? 1 : -1));
for (const button of all(".expand,.photo"))
  button.onclick = () => {
    slide(current);
    dialog.showModal();
  };
$(".zoom img").onclick = (event) => {
  const box = $(".zoom");
  const image = event.currentTarget;
  const x = event.offsetX / image.clientWidth;
  const y = event.offsetY / image.clientHeight;
  box.classList.toggle("full");
  box.scrollTo(x * image.clientWidth - box.clientWidth / 2, y * image.clientHeight - box.clientHeight / 2);
};
$(".close").onclick = () => dialog.close();
dialog.onclick = (event) => {
  if (event.target === dialog) dialog.close();
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") toggleNav(false);
  if (!dialog.open && !event.target.closest(".tour")) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  slide(current + (event.key === "ArrowRight" ? 1 : -1));
  if (event.target.closest(".switcher")) shots[current].focus();
});

const targets = all(".choices button");
for (const button of targets) {
  button.onclick = () => {
    select(targets, button);
    const id = button.dataset.app;
    const native = id === "opencode" || id === "antigravity";
    const app = button.textContent;
    if (native) {
      $(".requirements").textContent = english
        ? "Standalone app, frame streaming only. Use macOS 14+ and Xcode Command Line Tools. Grant your terminal Screen Recording and Accessibility, restart it and keep one visible main window per app."
        : "独立桌面版 · 仅画面流。需要 macOS 14+ 和 Xcode 命令行工具。为终端开启屏幕录制和辅助功能权限，重启终端，每款应用只留一个可见主窗口。";
    } else {
      $(".requirements").textContent = english
        ? `Save your work first. The command starts ${app} or restarts it if local debugging is off.`
        : `请先保存工作。共享命令会自动启动 ${app}，若已运行但未开启本地调试，会自动退出并重启。`;
    }
    $("#launch").closest(".cmd").hidden = !native;
    $("#launch").textContent = native ? "open -a " + button.textContent : "";
    $("#share").textContent = "kitedock control " + id;
  };
}
const toast = $(".toast");
let timer;
for (const button of all(".copy")) {
  button.onclick = async () => {
    const code = button.closest(".cmd,.install").querySelector("code");
    const icon = button.querySelector("use");
    try {
      await navigator.clipboard.writeText(code.textContent);
      icon.setAttribute("href", "#tick");
      setTimeout(() => icon.setAttribute("href", "#copy"), 1800);
      toast.textContent = english ? "Command copied" : "已复制命令";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      toast.textContent = english ? "Command selected. Copy it manually." : "已选中命令，请手动复制";
    }
    toast.classList.add("visible");
    clearTimeout(timer);
    timer = setTimeout(() => toast.classList.remove("visible"), 2300);
  };
}
