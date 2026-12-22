import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { resourceCenterFixture } from "./fixtures/resource-center.mjs";
import { answerConfirmation } from "./lib/confirmation.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence = runtimePath("evidence/world-backups-screenshots");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
page.setDefaultTimeout(8000);
const errors = [],
  checks = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(pixelAppFixture);
await page.addInitScript(resourceCenterFixture);
await page.addInitScript(() => {
  const state = window.__pixelTest;
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  canvas.getContext("2d").fillRect(0, 0, 640, 360);
  const png = canvas.toDataURL();
  const base = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (args?.operation === "image") return png;
    return base(command, args);
  };
  for (const id of ["1.21.4", "1.20.1-Fabric"]) {
    state.resources.localItems[id].screenshot = [
      "2026-12-19_截图.png",
      "旅行.JPG",
    ].map((name) => ({
      name,
      path: `${state.data.settings.activeDir}/.minecraft/versions/${id}/screenshots/${name}`,
      kind: "screenshot",
      entryType: "file",
      description: "",
      version: "",
      authors: "",
      icon: png,
      disabled: false,
      size: 10240,
      details: { modifiedAt: 1797638400000 },
    }));
  }
});
const nav = (name) =>
  page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name, exact: true })
    .click();
const operationCount = (operation) =>
  page.evaluate(
    (operation) =>
      window.__pixelTest.requests.filter((r) => r.operation === operation)
        .length,
    operation,
  );

async function layout(name) {
  for (const theme of ["light", "dark"])
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 960 });
      await page.waitForTimeout(260);
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      const overflow = await page
        .locator("main.page")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, `${name}/${theme}/${width}`).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: `${evidence}/${name}-${theme}-${width}.png`,
      });
    }
  await page.setViewportSize({ width: 1440, height: 960 });
}

try {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await nav("版本管理");
  await page
    .getByRole("button", { name: "管理 1.20.1-Fabric", exact: true })
    .click();
  await page.getByRole("button", { name: "截图管理", exact: true }).click();
  await expect(page.getByRole("tab", { name: /^截图/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.__pixelTest.data.settings.activeVersion),
  ).toBe("1.21.4");
  await layout("screenshots");
  await page
    .getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true })
    .click();
  await expect(page.locator(".screenshot-viewer")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "关闭截图预览", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "上一张截图", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "下一张截图", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".screenshot-viewer-image")).toBeVisible();
  const zoom = page.getByRole("textbox", {
    name: "预览缩放百分比",
    exact: true,
  });
  const toolbar = page.locator(".screenshot-viewer-toolbar");
  await expect(zoom).toHaveValue("100%");
  expect(
    await zoom.evaluate((el) => [
      el.parentElement?.previousElementSibling?.getAttribute("aria-label"),
      el.parentElement?.nextElementSibling?.getAttribute("aria-label"),
    ]),
  ).toEqual(["缩小预览", "放大预览"]);
  await expect(toolbar).toHaveCSS("opacity", "0.5");
  await toolbar.hover();
  await expect(toolbar).toHaveCSS("transition-duration", "0.22s");
  await expect(toolbar).toHaveCSS("opacity", "1");
  const toolbarBox = await toolbar.boundingBox();
  const leaveToolbar = () => page.mouse.move(toolbarBox.x, toolbarBox.y - 60);
  await leaveToolbar();
  await expect(toolbar).toHaveCSS("transition-delay", "2s");
  await page.waitForTimeout(1200);
  await expect(toolbar).toHaveCSS("opacity", "1");
  await toolbar.hover();
  await page.waitForTimeout(1000);
  await expect(toolbar).toHaveCSS("opacity", "1");
  await leaveToolbar();
  await expect(toolbar).toHaveCSS("opacity", "0.5");
  for (const [mode, duration] of [
    ["reduced", "0.132s"],
    ["off", "0s"],
  ]) {
    await page.evaluate(async (mode) => {
      const { setInterfaceMotion } = await import("/src/interfaceMotion.ts");
      setInterfaceMotion(mode);
    }, mode);
    await toolbar.hover();
    await expect(toolbar).toHaveCSS("transition-duration", duration);
    await expect(toolbar).toHaveCSS("transition-delay", "0s");
    await expect(toolbar).toHaveCSS("opacity", "1");
    await leaveToolbar();
    await expect(toolbar).toHaveCSS("transition-delay", "2s");
    await page.waitForTimeout(1200);
    await expect(toolbar).toHaveCSS("opacity", "1");
    await expect(toolbar).toHaveCSS("opacity", "0.5");
  }
  await page.evaluate(async () => {
    const { setInterfaceMotion } = await import("/src/interfaceMotion.ts");
    setInterfaceMotion("on");
  });
  await page.getByRole("button", { name: "放大预览", exact: true }).click();
  await expect(zoom).toHaveValue("125%");
  const stage = page.locator(".screenshot-viewer-stage");
  const stageBox = await stage.boundingBox();
  expect(stageBox).not.toBeNull();
  await page.mouse.move(
    stageBox.x + stageBox.width / 2,
    stageBox.y + stageBox.height / 2,
  );
  await page.mouse.wheel(0, -120);
  await expect(zoom).not.toHaveValue("125%");
  const imageBeforeDrag = await page
    .locator(".screenshot-viewer-image")
    .getAttribute("style");
  await page.mouse.move(
    stageBox.x + stageBox.width / 2,
    stageBox.y + stageBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    stageBox.x + stageBox.width / 2 + 24,
    stageBox.y + stageBox.height / 2 + 16,
    { steps: 3 },
  );
  await page.mouse.up();
  const imageAfterDrag = await page
    .locator(".screenshot-viewer-image")
    .getAttribute("style");
  expect(imageAfterDrag).not.toBe(imageBeforeDrag);
  await page.getByRole("button", { name: "重置预览", exact: true }).click();
  await expect(zoom).toHaveValue("100%");
  await zoom.click();
  for (const [property, value] of [
    ["border-top-width", "0px"],
    ["background-color", "rgba(0, 0, 0, 0)"],
    ["outline-style", "none"],
    ["box-shadow", "none"],
    ["padding-top", "0px"],
  ])
    await expect(zoom).toHaveCSS(property, value);
  await zoom.fill("175");
  await zoom.press("ArrowRight");
  await expect(
    page.getByRole("dialog", {
      name: "2026-12-19_截图.png 图片预览",
      exact: true,
    }),
  ).toBeVisible();
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("175%");
  await expect(page.locator(".screenshot-viewer-image")).toHaveCSS(
    "transform",
    "matrix(1.75, 0, 0, 1.75, 0, 0)",
  );
  await zoom.click();
  await zoom.fill("200%");
  await page.getByRole("button", { name: "打开原图", exact: true }).focus();
  await expect(zoom).toHaveValue("200%");
  await zoom.click();
  await zoom.fill("300");
  await zoom.press("Escape");
  await expect(zoom).toHaveValue("200%");
  await expect(page.locator(".screenshot-viewer")).toBeVisible();
  for (const [value, expected] of [
    ["invalid", "200%"],
    ["", "200%"],
    ["900", "500%"],
    ["0", "25%"],
  ]) {
    await zoom.click();
    await zoom.fill(value);
    await zoom.press("Enter");
    await expect(zoom).toHaveValue(expected);
  }
  await page.getByRole("button", { name: "重置预览", exact: true }).click();
  checks.push(
    "工具栏初始半透明、悬停渐变、移出两秒后淡回及重新悬停取消计时通过；动画开启、减弱、关闭均保留等待；百分比位于减加之间，无输入装饰，支持回车和失焦应用、Escape取消、无效输入回退与缩放边界。",
  );
  await page.getByRole("button", { name: "打开原图", exact: true }).click();
  await page.getByRole("button", { name: "打开所在目录", exact: true }).click();
  const opens = await page.evaluate(() =>
    window.__pixelTest.requests
      .filter((r) => r.operation === "path.open")
      .slice(-2),
  );
  expect(opens[0].payload.path).toContain("/screenshots/");
  expect(opens[0].payload.reveal).toBeUndefined();
  expect(opens[1].payload.reveal).toBe(true);
  await page.getByRole("button", { name: "下一张截图", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "旅行.JPG 图片预览", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "上一张截图", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下一张截图", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(
    page.getByRole("dialog", {
      name: "2026-12-19_截图.png 图片预览",
      exact: true,
    }),
  ).toBeVisible();
  await layout("screenshot-viewer");
  await page.getByRole("button", { name: "关闭截图预览", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("button", { name: "删除 2026-12-19_截图.png", exact: true })
    .click();
  await answerConfirmation(page, false);
  expect(await operationCount("resources.deleteScreenshot")).toBe(0);
  await page.evaluate(() => {
    window.__pixelTest.failures["resources.deleteScreenshot"] =
      "测试删除失败，文件已保留";
  });
  await page
    .getByRole("button", { name: "删除 2026-12-19_截图.png", exact: true })
    .click();
  await answerConfirmation(page, true);
  await expect(
    page.getByText("测试删除失败，文件已保留", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    delete window.__pixelTest.failures["resources.deleteScreenshot"];
  });
  await page
    .getByRole("button", { name: "删除 2026-12-19_截图.png", exact: true })
    .click();
  await answerConfirmation(page, true);
  await expect(page.getByRole("tab", { name: /^截图/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "删除 旅行.JPG", exact: true })
    .click();
  await answerConfirmation(page, true);
  await expect(
    page.getByText("在游戏中按 F2 截图，随后刷新此页。", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "打开目录", exact: true })
    .last()
    .click();
  checks.push(
    "截图管理直达指定版本；缩略图、查看器、切换边界、打开原图和目录、取消与失败保留、确认删除、空状态及双主题窄窗通过。",
  );
  await page.getByRole("tab", { name: /^存档/ }).click();
  await page
    .getByRole("button", {
      name: "存档备份 1.20.1-Fabric 我的世界",
      exact: true,
    })
    .click();
  const backups = page.getByRole("dialog", { name: "存档备份", exact: true });
  await expect(
    backups.getByText("此存档暂无备份。", { exact: true }),
  ).toBeVisible();
  await backups.getByRole("button", { name: "创建备份", exact: true }).click();
  await expect(
    backups.getByRole("button", { name: "恢复备份 backup-1.zip", exact: true }),
  ).toHaveCount(1);
  await backups
    .getByRole("button", { name: "打开备份目录", exact: true })
    .click();
  await backups
    .getByRole("button", { name: "打开备份 backup-1.zip", exact: true })
    .click();
  await expect
    .poll(() => backups.evaluate((el) => el.getBoundingClientRect().right))
    .toBe(page.viewportSize().width);
  await layout("world-backups");
  await backups
    .getByRole("button", { name: "恢复备份 backup-1.zip", exact: true })
    .click();
  await answerConfirmation(page, false);
  expect(await operationCount("resources.worldBackups.restore")).toBe(0);
  await backups
    .getByRole("button", { name: "恢复备份 backup-1.zip", exact: true })
    .click();
  await answerConfirmation(page, true);
  await expect
    .poll(() => operationCount("resources.worldBackups.restore"))
    .toBe(1);
  await expect(
    backups.getByRole("button", { name: "恢复备份 backup-1.zip", exact: true }),
  ).toBeEnabled();
  await backups
    .getByRole("button", { name: "删除备份 backup-1.zip", exact: true })
    .click();
  await answerConfirmation(page, true);
  await expect(
    backups.getByText("此存档暂无备份。", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(backups).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "恢复的世界 详情", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "1.20.1-Fabric 我的世界 详情",
      exact: true,
    }),
  ).toBeVisible();
  checks.push(
    "创建、列出、打开、取消和确认恢复及删除备份通过；恢复后新旧存档并存，列表自动刷新，双主题窄窗无横向溢出。",
  );
  await page
    .getByRole("combobox", { name: "查看资源的游戏版本", exact: true })
    .click();
  await page.getByRole("option", { name: "1.21.4", exact: true }).click();
  await page.getByRole("tab", { name: /^截图/ }).click();
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 预览", exact: true }),
  ).toBeVisible();
  checks.push("切换查看版本后读取该版本截图，未删除其他实例的图片。");
  expect(errors).toEqual([]);
  await writeFile(
    `${evidence}/checks.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(JSON.stringify({ checks, errors }, null, 2));
} catch (error) {
  await page.screenshot({ path: `${evidence}/failure.png` });
  throw error;
} finally {
  await browser.close();
}
