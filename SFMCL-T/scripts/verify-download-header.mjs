import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence = runtimePath("evidence/download-header-c/header");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  ...(process.env.SFMCL_T_BROWSER_PATH
    ? { executablePath: process.env.SFMCL_T_BROWSER_PATH }
    : process.platform === "win32"
      ? { channel: "msedge" }
      : {}),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1120, height: 800 } });
const errors = [],
  checks = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(pixelAppFixture, { components: true });
await page.addInitScript(() => {
  const test = window.__pixelTest;
  test.tasks.jobs = [];
  test.direct = { fail: false, delay: 0 };
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== "request" || args.operation !== "resources.download")
      return invoke(command, args);
    test.requests.push({
      operation: args.operation,
      payload: structuredClone(args.payload),
    });
    if (test.direct.delay)
      await new Promise((resolve) => setTimeout(resolve, test.direct.delay));
    if (test.direct.fail) throw new Error("测试：暂时无法创建下载任务");
    const id = `direct-${test.requests.length}`;
    test.tasks.downloads.unshift({
      ...test.tasks.downloads[0],
      id,
      title: args.payload.title,
      folderDownload: true,
      status: "queued",
      downloaded: 0,
      total: 0,
      unknownSize: true,
      completed: 0,
      failed: 0,
      fileCount: 1,
      speed: 0,
      workers: 0,
      steps: [],
      error: undefined,
    });
    return id;
  };
});

try {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await page.waitForFunction(
    () => !document.documentElement.hasAttribute("data-startup"),
  );
  await page.locator(".sidebar-task").click();
  await expect(page.locator(".stat")).toHaveCount(1);
  await expect(
    page.locator(".downloads-filter-heading .download-mining"),
  ).toHaveCount(0);
  await expect(
    page.locator(".download-summary > .download-mining"),
  ).toHaveCount(1);
  for (const width of [375, 662, 768, 850, 1120]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    const layout = await page
      .locator(".download-summary")
      .evaluate((element) => {
        const speed = element
          .querySelector(".download-speed")
          .getBoundingClientRect();
        const label = element
          .querySelector(".download-speed > span")
          .getBoundingClientRect();
        const value = element
          .querySelector(".download-speed > strong")
          .getBoundingClientRect();
        const mine = element
          .querySelector(".download-mining")
          .getBoundingClientRect();
        const heading = document.querySelector(".downloads-filter-heading");
        const button = heading
          .querySelector(".direct-download-button")
          .getBoundingClientRect();
        const tabs = heading.querySelector(".tabs").getBoundingClientRect();
        const main = document.querySelector("main.page");
        return {
          speedHeight: speed.height,
          centerDifference: Math.abs(
            label.y + label.height / 2 - value.y - value.height / 2,
          ),
          speedOverlap: label.right > value.left - 5,
          valueFits: value.right < speed.right,
          mineRightAligned:
            Math.abs(mine.right - element.getBoundingClientRect().right) < 1,
          buttonRightAligned:
            Math.abs(button.right - heading.getBoundingClientRect().right) < 1,
          actionsOverlap: tabs.right > button.left && tabs.bottom > button.top,
          pageOverflow: main.scrollWidth > main.clientWidth,
        };
      });
    expect(layout).toEqual({
      speedHeight: 56,
      centerDifference: 0,
      speedOverlap: false,
      valueFits: true,
      mineRightAligned: true,
      buttonRightAligned: true,
      actionsOverlap: false,
      pageOverflow: false,
    });
    checks.push({ width, layout });
  }
  const trigger = page.getByRole("button", { name: "直链下载", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  const submit = dialog.getByRole("button", { name: "添加下载", exact: true });
  const link = dialog.getByLabel("下载链接", { exact: true });
  const name = dialog.getByLabel("文件名称", { exact: false });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("HTTP 或 HTTPS");
  await link.fill("https://example.com/resource.zip?token=a%2Fb");
  await expect(name).toHaveAttribute("placeholder", "resource.zip");
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("保存位置");
  const folder = dialog.getByRole("button", {
    name: "保存位置 选择下载文件夹",
  });
  await folder.click();
  await expect(folder).toContainText("选择下载文件夹");
  await page.evaluate(
    () => (window.__pixelTest.pickedDirectory = "C:/Downloads"),
  );
  await folder.click();
  await name.fill("../escape.zip");
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("文件名称");
  await name.fill("my-resource.zip");
  await page.evaluate(() => (window.__pixelTest.direct.fail = true));
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("暂时无法创建");
  await expect(link).toHaveValue(
    "https://example.com/resource.zip?token=a%2Fb",
  );
  await expect(name).toHaveValue("my-resource.zip");
  await expect(
    dialog.getByRole("button", { name: "保存位置 C:/Downloads" }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.__pixelTest.direct.fail = false;
    window.__pixelTest.direct.delay = 500;
  });
  await submit.click();
  await expect(
    dialog.getByRole("button", { name: "正在添加", exact: true }),
  ).toBeDisabled();
  await dialog.locator("form").evaluate((form) => form.requestSubmit());
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(
    page
      .locator(".download-card")
      .filter({ hasText: "直链下载 · my-resource.zip" }),
  ).toHaveCount(1);
  const requests = await page.evaluate(() =>
    window.__pixelTest.requests.filter(
      (request) => request.operation === "resources.download",
    ),
  );
  expect(requests).toHaveLength(2);
  expect(requests[1].payload).toEqual({
    kind: "file",
    directory: "C:/Downloads",
    title: "直链下载 · my-resource.zip",
    file: {
      url: "https://example.com/resource.zip?token=a%2Fb",
      path: "my-resource.zip",
    },
  });
  checks.push({
    name: "direct-download-validation-cancelled-picker-failure-retry-duplicate-submit-and-focus",
  });
  await page.screenshot({ path: `${evidence}/light.png` });
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await page.screenshot({
    path: `${evidence}/dark.png`,
    animations: "disabled",
  });
  await trigger.click();
  await page.screenshot({
    path: `${evidence}/dialog.png`,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(errors).toEqual([]);
  console.log(
    "PASS download header layout, direct download form, queue integration and focus checks.",
  );
} finally {
  await writeFile(
    `${evidence}/report.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  await browser.close();
}
