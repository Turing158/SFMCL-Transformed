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
    page.getByRole("button", { name: "2026-12-19_截图.png 详情", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => window.__pixelTest.data.settings.activeVersion),
  ).toBe("1.21.4");
  await layout("screenshots");
  await page
    .getByRole("button", { name: "2026-12-19_截图.png 详情", exact: true })
    .click();
  await expect(page.locator(".screenshot-preview")).toBeVisible();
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
  await layout("screenshot-preview");
  await page.getByRole("button", { name: "删除截图", exact: true }).click();
  await answerConfirmation(page, false);
  expect(await operationCount("resources.deleteScreenshot")).toBe(0);
  await page.evaluate(() => {
    window.__pixelTest.failures["resources.deleteScreenshot"] = "测试删除失败，文件已保留";
  });
  await page.getByRole("button", { name: "删除截图", exact: true }).click();
  await answerConfirmation(page, true);
  await expect(page.getByText("测试删除失败，文件已保留", { exact: false })).toBeVisible();
  await expect(page.locator(".screenshot-preview")).toBeVisible();
  await page.evaluate(() => { delete window.__pixelTest.failures["resources.deleteScreenshot"]; });
  await page.getByRole("button", { name: "删除截图", exact: true }).click();
  await answerConfirmation(page, true);
  await expect(page.getByRole("tab", { name: /^截图/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "2026-12-19_截图.png 详情", exact: true }),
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
    "截图管理直达指定版本；缩略图、预览、打开原图和目录、取消与失败保留、确认删除、空状态及双主题窄窗通过。",
  );
  await page.getByRole("tab", { name: /^存档/ }).click();
  await page
    .getByRole("button", { name: "存档备份 1.20.1-Fabric 我的世界", exact: true })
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
    page.getByRole("button", { name: "2026-12-19_截图.png 详情", exact: true }),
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
