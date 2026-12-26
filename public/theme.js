// Run before loading styles so navigation doesn't flash the default theme.
(() => {
  const key = "kitedock.theme";
  function apply(value) {
    const dark = value === "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const color = document.querySelector('meta[name="theme-color"]');
    if (color) color.content = dark ? "#101623" : "#f5f7fa";
    const button = document.getElementById("theme");
    if (button) {
      button.title = dark ? "切换浅色模式" : "切换深色模式";
      button.setAttribute("aria-label", button.title);
    }
  }
  function read() {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  apply(read());
  window.addEventListener("storage", (e) => {
    if (e.key === key || e.key === null) apply(read());
  });
  document.addEventListener("DOMContentLoaded", () => {
    const button = document.getElementById("theme");
    if (!button) return;
    apply(document.documentElement.dataset.theme);
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.onclick = () => {
      const value =
        document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      apply(value);
      try {
        localStorage.setItem(key, value);
      } catch {}
    };
  });
})();
