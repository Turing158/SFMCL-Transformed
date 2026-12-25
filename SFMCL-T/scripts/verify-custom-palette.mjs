import { chromium, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { waitForAutoSave } from "./lib/auto-save.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence = runtimePath("evidence/custom-palette");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
const page = await browser.newPage({ viewport: { width: 1120, height: 720 } });
page.setDefaultTimeout(7000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(pixelAppFixture, { persistJavaLists: true });
await page.addInitScript(() => {
  window.__SFMCL_T_APPEARANCE__ = window.__pixelTest.data.settings;
});
const root = page.locator("html");
const button = (name) => page.getByRole("button", { name, exact: true });
const radio = (name) => page.getByRole("radio", { name, exact: true });
const field = (name) => page.getByRole("textbox", { name, exact: true });
const saved = () => page.evaluate(() => window.__pixelTest.data.settings);
const writes = () =>
  page.evaluate(
    () =>
      window.__pixelTest.requests.filter((r) => r.operation === "settings.save")
        .length,
  );
const nav = (name) =>
  page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name, exact: true })
    .click();
const token = (name) =>
  root.evaluate(
    (el, key) =>
      getComputedStyle(el)
        .getPropertyValue("--" + key)
        .trim(),
    name,
  );
const waitForApp = () =>
  expect
    .poll(() => page.locator("#root").getAttribute("inert"), {
      timeout: 15000,
    })
    .toBeNull();
const capture = async (name, width) => {
  await page.setViewportSize({ width, height: width === 375 ? 930 : 720 });
  await page.locator(".page").evaluate((page) => (page.scrollTop = 0));
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: evidence + "/" + name + ".png",
    animations: "disabled",
  });
  const reset = button("恢复默认");
  if (await reset.isVisible()) {
    const row = await page.locator(".palette-mode").boundingBox();
    const label = await page.locator(".palette-mode strong").boundingBox();
    const action = await reset.boundingBox();
    expect(action.x + action.width).toBeCloseTo(row.x + row.width, 0);
    expect(action.y + action.height / 2).toBeCloseTo(
      label.y + label.height / 2,
      0,
    );
  }
  expect(
    await page
      .locator(
        ".theme-picker, .palette-editor, .palette-field, .custom-palette-row",
      )
      .evaluateAll((elements) =>
        elements.every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
  ).toBe(true);
};

try {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await waitForApp();
  await nav("设置");
  const custom = radio("自定义配色");
  const edit = button("编辑自定义配色");
  const accent = field("主题强调色");
  const frame = field("窗口框架色");
  const panel = page.locator(".custom-palette-panel");
  const panelBody = page.locator(".custom-palette-body");
  expect(await writes()).toBe(0);
  await expect(panel).toHaveAttribute("data-open", "false");
  await expect(panelBody).toHaveAttribute("aria-hidden", "true");

  await radio("末地配色").check();
  await waitForAutoSave(page);
  await custom.check();
  await expect(panel).toHaveAttribute("data-open", "true");
  await expect(panelBody).toHaveAttribute("aria-hidden", "false");
  await expect(accent).toHaveValue("#70508c");
  await expect(frame).toHaveValue("#272030");
  await expect(page.locator(".palette-editor").getByRole("button")).toHaveCount(
    1,
  );
  await expect(
    page
      .locator(".palette-editor")
      .getByRole("button", { name: "应用", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .locator(".palette-editor")
      .getByRole("button", { name: "取消", exact: true }),
  ).toHaveCount(0);

  await button("深色").click();
  await expect(accent).toHaveValue("#c5a2df");
  await waitForAutoSave(page);
  const beforeEdit = await writes();
  const time = new Date();
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 1000));
  await page.getByLabel("窗口框架色取色器").fill("#aaaaaa");
  await expect(frame).toHaveValue("#aaaaaa");
  await page.clock.runFor(600);
  await frame.fill("#eeeeee");
  await expect(page.getByLabel("窗口框架色取色器")).toHaveValue("#eeeeee");
  await page.clock.runFor(999);
  expect(await token("sidebar")).toBe("#1b1425");
  expect(await writes()).toBe(beforeEdit);
  await page.clock.runFor(1);
  await expect.poll(() => token("sidebar")).toBe("#eeeeee");
  await page.clock.resume();
  await expect(page.locator(".sidebar")).toHaveCSS(
    "background-color",
    "rgb(238, 238, 238)",
  );
  await waitForAutoSave(page);
  expect(await writes()).toBe(beforeEdit + 1);
  expect((await saved()).accent).toBe("custom");
  expect((await saved()).customPalette.dark.sidebar).toBe("#eeeeee");

  await accent.fill("#aabbee");
  await button("明亮").click();
  await expect(accent).toHaveValue("#70508c");
  await waitForAutoSave(page);
  expect((await saved()).customPalette.dark.accent).toBe("#aabbee");
  expect((await saved()).theme).toBe("light");
  expect(await token("accent")).toBe("#70508c");

  await button("收起自定义配色").click();
  await edit.click();
  await expect(accent).toHaveValue("#70508c");
  await accent.fill("#001122");
  await accent.fill("#zz4");
  await expect(page.getByRole("alert")).toContainText("六位");
  await waitForAutoSave(page);
  await expect(accent).toHaveValue("#70508c");
  await accent.fill("7444AC");
  await frame.fill("#f0e8fb");
  await page.getByLabel("面板颜色取色器").fill("#fcfaff");
  await expect(field("面板颜色")).toHaveValue("#fcfaff");
  expect(await token("panel")).toBe("#fffdf2");
  await field("背景颜色").fill("#efeaf5");
  await expect(page.locator(".sidebar")).toHaveCSS(
    "background-color",
    "rgb(240, 232, 251)",
  );
  await expect(page.locator(".topbar")).toHaveCSS(
    "background-color",
    "rgb(240, 232, 251)",
  );
  expect(await token("panel")).toBe("#fcfaff");
  expect(
    await page
      .locator(".workspace-footer")
      .evaluate((el) => getComputedStyle(el, "::before").backgroundColor),
  ).toBe("rgb(240, 232, 251)");
  expect(await token("chrome-ink")).toBe("#000000");
  expect(await token("accent")).toBe("#7444ac");
  for (const size of ["", "-menu", "-small"]) {
    expect(decodeURIComponent(await token("px-frame-active" + size))).toContain(
      await token("px-frame-active-color"),
    );
  }
  await capture("light", 1120);
  await capture("narrow", 375);
  await page.setViewportSize({ width: 850, height: 600 });
  await button("深色").click();
  await expect(accent).toHaveValue("#aabbee");
  await accent.fill("#bcadff");
  await expect.poll(() => token("accent")).toBe("#bcadff");
  await capture("night", 850);
  await waitForAutoSave(page);
  const after = await saved();
  expect(after.accent).toBe("custom");
  expect(after.theme).toBe("dark");
  expect(after.customPalette.light).toEqual({
    accent: "#7444ac",
    sidebar: "#f0e8fb",
    panel: "#fcfaff",
    bg: "#efeaf5",
  });
  expect(after.customPalette.dark.accent).toBe("#bcadff");

  await page.getByLabel("面板颜色取色器").fill("#303040");
  await radio("主世界配色").check();
  await waitForAutoSave(page);
  expect((await saved()).customPalette.dark.panel).toBe("#303040");
  expect(await token("accent")).toBe("#81c69b");
  expect(
    await root.evaluate((e) => e.style.getPropertyValue("--px-frame-active")),
  ).toBe("");
  await custom.check();
  await waitForAutoSave(page);
  expect(await token("accent")).toBe("#bcadff");
  await edit.click();
  await accent.fill("#bbccdd");
  await button("恢复默认").click();
  await expect(accent).toHaveValue("#81c69b");
  expect(await token("accent")).toBe("#81c69b");
  await frame.fill("#333333");
  await nav("开始游戏");
  await expect.poll(() => token("sidebar")).toBe("#333333");
  expect(await token("accent")).toBe("#81c69b");
  await nav("设置");

  await button("跟随系统").click();
  await waitForAutoSave(page);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => token("accent")).toBe("#7444ac");
  await page.reload();
  await waitForApp();
  await expect(root).toHaveAttribute("data-accent", "custom");
  await nav("设置");
  await expect(custom).toBeChecked();
  expect(await token("accent")).toBe("#7444ac");
  await capture("saved", 850);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => token("accent")).toBe("#81c69b");
  await edit.click();
  await frame.fill("#ffffff");
  await button("收起自定义配色").click();
  await expect.poll(() => token("sidebar")).toBe("#ffffff");
  await waitForAutoSave(page);
  expect((await saved()).customPalette.dark.sidebar).toBe("#ffffff");
  expect(await token("sidebar")).toBe("#ffffff");
  expect(errors).toEqual([]);
  console.log(
    "Custom palette checks passed: 1s debounce, auto-save, validation, window chrome, pixel frames, light/dark, 375/850/1120px, presets, reset, navigation, reload and system appearance.",
  );
} catch (error) {
  await page.screenshot({ path: evidence + "/failure.png" });
  throw error;
} finally {
  await browser.close();
}
