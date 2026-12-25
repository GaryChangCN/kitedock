import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../docs/", import.meta.url);
const zh = readFileSync(new URL("index.html", root), "utf8");
const en = readFileSync(new URL("en.html", root), "utf8");

function values(page, attribute) {
  const pattern = new RegExp("\\s" + attribute + '="([^"]+)"', "g");
  return Array.from(page.matchAll(pattern), (match) => match[1]);
}

test("both languages share section anchors, screenshots, apps and release links", () => {
  assert.match(zh, /<html lang="zh-CN">/);
  assert.match(en, /<html lang="en">/);
  for (const attr of ["id", "data-file", "data-app"]) {
    assert.deepEqual(values(en, attr), values(zh, attr), attr);
  }
  const releases = (page) =>
    values(page, "href").filter((url) => url.includes("/releases/tag/"));
  assert.deepEqual(releases(en), releases(zh));
});

test("site links, SVG references and gallery images resolve locally", () => {
  for (const page of [zh, en]) {
    const ids = new Set(values(page, "id"));
    for (const ref of [...values(page, "href"), ...values(page, "src")]) {
      if (ref.startsWith("#")) assert.ok(ids.has(ref.slice(1)), ref);
      else if (!ref.startsWith("https://"))
        assert.ok(existsSync(new URL(ref, root)), ref);
    }
    for (const file of values(page, "data-file")) {
      assert.ok(existsSync(new URL("assets/" + file + ".png", root)), file);
    }
  }
});

test("README and guide links resolve in both languages", () => {
  const paths = ["README", "guides/lan", "guides/public", "guides/usage"];
  for (const path of paths) {
    for (const suffix of [".md", ".en.md"]) {
      const file = new URL("../" + path + suffix, root);
      const body = readFileSync(file, "utf8");
      for (const [, ref] of body.matchAll(/\]\(([^)]+)\)/g)) {
        const target = new URL(ref, file);
        if (target.protocol !== "file:") continue;
        assert.ok(existsSync(target), file.pathname + " → " + ref);
        if (!target.hash) continue;
        const fragment = decodeURIComponent(target.hash.slice(1));
        const headings = readFileSync(target, "utf8").matchAll(/^#+ (.+)$/gm);
        const ids = Array.from(headings, ([, title]) =>
          title.toLowerCase().replaceAll(" ", "-"),
        );
        assert.ok(ids.includes(fragment), file.pathname + " → " + ref);
      }
    }
  }
});

test("setup and both languages lead users to web management for the active apps", () => {
  const setup = readFileSync(new URL("../public/setup.js", root), "utf8");
  for (const page of [zh, en])
    assert.deepEqual(values(page, "data-app"), ["codex", "dsh", "vscode"]);
  for (const text of [setup, zh, en])
    assert.doesNotMatch(text, /opencode|antigravity|kitedock control/i);
});
