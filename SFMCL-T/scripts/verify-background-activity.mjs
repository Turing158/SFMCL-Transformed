import { expect } from "@playwright/test";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { downloadsFixture } from "./fixtures/downloads.mjs";
import { launchUiBrowser } from "./lib/ui-browser.mjs";

const browser = await launchUiBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: new Date(2026, 5, 2, 10) });
  await page.addInitScript(pixelAppFixture, { components: true });
  await page.addInitScript(downloadsFixture);
  await page.addInitScript(() => {
    const test = window.__pixelTest;
    test.data.settings.homeCleanMode = false;
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.invoke = async (command, args) => {
      if (command === "plugin:window|is_visible") return true;
      if (command === "plugin:window|is_minimized") return false;
      if (command === "finish_window_transition") return;
      if (command === "request" && args.operation === "multiplayer.status") {
        test.requests.push(args);
        return { state: "idle", members: [], terracottaReady: true };
      }
      return invoke(command, args);
    };
  });
  const nav = (name) =>
    page
      .locator("#sidebar-navigation")
      .getByRole("button", { name, exact: true })
      .click();
  const count = (name) =>
    page.evaluate(
      (name) =>
        window.__pixelTest.requests.filter((r) => r.operation === name).length,
      name,
    );
  const hide = async () => {
    await page.clock.pauseAt(
      new Date((await page.evaluate(() => Date.now())) + 2000),
    );
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("html")).toHaveAttribute(
      "data-window-hidden",
      "",
    );
  };
  const show = async () => {
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-window-hidden",
    );
    await page.clock.resume();
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-window-motion",
    );
  };
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await expect(page.locator("html")).not.toHaveAttribute("data-startup");
  await expect.poll(() => count("notices.refresh")).toBe(1);
  await nav("设置");
  await page.getByRole("tab", { name: "全局设置" }).click();
  await expect.poll(() => count("system.memory")).toBeGreaterThan(0);
  await hide();
  const memory = await count("system.memory");
  const tasks = await count("tasks");
  const bootstrap = await count("bootstrap");
  await page.evaluate(() => {
    window.__pixelTest.tasks.jobs[0].status = "completed";
    window.dispatchEvent(new Event("focus"));
  });
  await page.clock.runFor(4999);
  expect(await count("tasks")).toBe(tasks);
  await page.clock.runFor(5001);
  expect(await count("tasks")).toBe(tasks + 2);
  expect(await count("bootstrap")).toBe(bootstrap + 1);
  expect(await count("system.memory")).toBe(memory);
  await show();
  await expect.poll(() => count("system.memory")).toBe(memory + 1);
  expect(await count("tasks")).toBeGreaterThanOrEqual(tasks + 3);

  await nav("联机");
  await expect.poll(() => count("multiplayer.status")).toBeGreaterThan(0);
  await hide();
  const rooms = await count("multiplayer.status");
  await page.clock.runFor(12_000);
  expect(await count("multiplayer.status")).toBe(rooms);
  await show();
  await expect.poll(() => count("multiplayer.status")).toBe(rooms + 1);
  await nav("开始游戏");
  await page.clock.fastForward(12_000);
  expect(await count("system.memory")).toBe(memory + 1);
  expect(await count("multiplayer.status")).toBe(rooms + 1);
  expect(await count("notices.refresh")).toBe(1);
  await hide();
  await page.clock.fastForward(2 * 60 * 60 * 1000);
  expect(await count("notices.refresh")).toBe(1);
  await show();
  await expect.poll(() => count("notices.refresh")).toBe(2);
  expect(await count("system.memory")).toBe(memory + 1);
  expect(await count("multiplayer.status")).toBe(rooms + 1);

  await page.locator(".sidebar-task").click();
  await page
    .locator(".download-card")
    .first()
    .getByRole("button", { name: "查看文件" })
    .click();
  await expect(page.locator(".file-table")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const scene = page.locator(".download-mine-scene");
  const arrow = page.locator(
    ".sidebar-progress-icon .sidebar-progress-current svg",
  );
  await expect(arrow).toHaveCSS("animation-play-state", "running");
  await hide();
  await expect(arrow).toHaveCSS("animation-play-state", "paused");
  await expect(scene).toHaveAttribute("data-paused", "true");
  const files = await count("downloads.files");
  await page.clock.runFor(10_000);
  expect(await count("downloads.files")).toBe(files);
  await show();
  await expect(scene).toHaveAttribute("data-paused", "false");
  await expect(arrow).toHaveCSS("animation-play-state", "running");
  await expect.poll(() => count("downloads.files")).toBe(files + 1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await nav("版本管理");
  await nav("资源中心");
  await expect(page.locator('main[data-page="home"]')).toHaveCount(0);
  await nav("开始游戏");
  await expect.poll(() => count("notices.list")).toBeGreaterThan(1);
  await page.clock.fastForward(12_000);
  expect(await count("notices.refresh")).toBe(2);
  expect(errors).toEqual([]);
  console.log(
    "PASS 2 task polls in 10 hidden seconds, job completion, page polls, overdue news and animation resume.",
  );
} finally {
  await browser.close();
}
