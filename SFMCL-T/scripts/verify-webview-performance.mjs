import { expect } from "@playwright/test";
import { preview } from "vite";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { launchUiBrowser } from "./lib/ui-browser.mjs";

// Check the production bundle so we can detect scripts fetched on navigation.
const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchUiBrowser();
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const js = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script")
      js.push(new URL(request.url()).pathname.split("/").pop());
  });
  await page.addInitScript(pixelAppFixture);
  await page.addInitScript(() => {
    const test = window.__pixelTest;
    const canvas = document.createElement("canvas");
    canvas.width = 4096;
    canvas.height = 2048;
    const background = canvas.toDataURL("image/jpeg");
    canvas.width = 1024;
    canvas.height = 512;
    const icon = canvas.toDataURL();
    canvas.width = canvas.height = 0;
    const decode = window.createImageBitmap.bind(window);
    test.scaledIcons = 0;
    window.createImageBitmap = (source, options, ...rest) => {
      if (options?.resizeWidth === 160) test.scaledIcons++;
      return decode(source, options, ...rest);
    };
    test.data.settings.backgroundType = "local";
    test.data.settings.downloadTaskDisplay = "always";
    test.data.settings.activeVersion = "Test-717";
    test.data.settings.background = "C:/Pixel-Test/wallpaper.jpg";
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (args?.operation === "multiplayer.status")
        return { state: "idle", members: [], terracottaReady: true };
      if (args?.operation === "image") {
        test.requests.push(args);
        return args.payload.path.endsWith(".jpg") ? background : icon;
      }
      return invoke(command, args);
    };
    const first = test.versions[0];
    test.versions.length = 0;
    for (let i = 0; i < 1000; i++)
      test.versions.push({
        ...first,
        id: "Test-" + i,
        path: first.path + "-" + i,
        icon: i < 2 ? "C:/Pixel-Test/icon.png" : i % 10 === 2 ? icon : "",
        error: i === 998 ? "无法读取版本信息".repeat(15) : undefined,
      });
    const revoke = URL.revokeObjectURL.bind(URL);
    test.revoked = new Set();
    URL.revokeObjectURL = (url) => {
      test.revoked.add(url);
      revoke(url);
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await expect(page.locator("html")).not.toHaveAttribute("data-startup");
  const initial = js.slice();
  expect(initial.some((file) => /^main-/.test(file))).toBe(true);
  expect(initial.some((file) => /^SkinPreview3D-/.test(file))).toBe(false);
  const homeBytes = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((item) => item.name.endsWith(".js"))
      .reduce((total, item) => total + item.decodedBodySize, 0),
  );
  const wallpaper = await page
    .locator(".content-background-image")
    .evaluate(async (node) => {
      const image = new Image();
      image.src = getComputedStyle(node).backgroundImage.slice(5, -2);
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    });
  expect(wallpaper).toEqual([2560, 1280]);
  await page.locator(".launch-switch").click();
  const popup = page.locator(".launch-version-picker");
  const options = popup.getByRole("option");
  await expect(options.first()).toHaveAttribute("aria-setsize", "1000");
  expect(await options.count()).toBeLessThan(25);
  await page.keyboard.press("Tab");
  await expect(popup.locator('[role="option"]:focus')).toHaveAttribute(
    "aria-posinset",
    "718",
  );
  await popup.getByRole("searchbox").focus();
  for (const [key, position] of [
    ["ArrowUp", 1000],
    ["ArrowUp", 998],
    ["Home", 1],
    ["End", 1000],
    ["ArrowDown", 1],
  ]) {
    await page.keyboard.press(key);
    await expect(popup.locator('[role="option"]:focus')).toHaveAttribute(
      "aria-posinset",
      String(position),
    );
  }
  await popup.getByRole("searchbox").fill("Test-717");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveText(/Test-717/);
  await page.keyboard.press("Escape");
  await expect(options.first()).toHaveAttribute("aria-setsize", "1000");
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  const nav = (name) =>
    page
      .locator("#sidebar-navigation")
      .getByRole("button", { name, exact: true })
      .click();
  await nav("版本管理");
  const grid = page.locator(".version-grid");
  await expect(grid).toHaveAttribute("data-total-items", "1000");
  const icon = grid.locator("img").first();
  await expect(icon).toHaveAttribute("src", /^blob:/);
  const originalUrl = await icon.getAttribute("src");
  await expect(grid.locator("img").nth(1)).toHaveAttribute("src", originalUrl);
  await expect(grid.locator("img").nth(2)).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => icon.evaluate((img) => [img.naturalWidth, img.naturalHeight]))
    .toEqual([160, 80]);
  const samples = [];
  const main = page.locator("main.page");
  for (const width of [1440, 960]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(grid).toHaveClass(
      width === 960 ? /version-list/ : /version-grid/,
    );
    await expect(page.locator("#local-version-results")).not.toHaveAttribute(
      "data-version-view-transition",
    );
    for (const fraction of [0, 0.5, 1, 0]) {
      await main.evaluate((element, f) => {
        element.scrollTop = (element.scrollHeight - element.clientHeight) * f;
      }, fraction);
      const headings = grid.locator("h3");
      if (fraction === 1) await expect(headings.last()).toHaveText("Test-999");
      else if (!fraction) await expect(headings.first()).toHaveText("Test-0");
      else await expect(grid).not.toHaveAttribute("data-first-item", "0");
      await expect
        .poll(() =>
          grid.evaluate((node) => {
            const bounds = node.closest("main").getBoundingClientRect();
            return [...node.children].some((row) => {
              const box = row.getBoundingClientRect();
              return box.bottom > bounds.top && box.top < bounds.bottom;
            });
          }),
        )
        .toBe(true);
      const count = await headings.count();
      expect(count).toBeLessThan(50);
      samples.push({ width, fraction, count });
    }
  }
  await expect
    .poll(() =>
      page.evaluate((url) => window.__pixelTest.revoked.has(url), originalUrl),
    )
    .toBe(true);
  const currentUrl = await icon.getAttribute("src");
  await nav("开始游戏");
  await expect
    .poll(() =>
      page.evaluate((url) => window.__pixelTest.revoked.has(url), currentUrl),
    )
    .toBe(true);
  await nav("版本管理");
  await expect(icon).toHaveAttribute("src", /^blob:/);
  await expect(grid.locator("img").nth(2)).toHaveAttribute("src", /^blob:/);
  // One local file and one embedded image reused across all scroll positions.
  expect(await page.evaluate(() => window.__pixelTest.scaledIcons)).toBe(2);
  expect(
    await page.evaluate(
      () =>
        window.__pixelTest.requests.filter(
          (r) => r.operation === "image" && r.payload.path.endsWith("icon.png"),
        ).length,
    ),
  ).toBe(1);
  await nav("设置");
  await expect(page.locator(".settings-page")).toBeVisible();
  for (const name of ["开始游戏", "联机", "资源中心"]) await nav(name);
  await expect(page.locator('main[data-page="settings"]')).toHaveCount(0);
  await page.locator(".sidebar-task").click();
  await expect(page.locator('main.page[data-page="downloads"]')).toBeVisible();
  await page.locator(".sidebar .profile-button").click();
  await expect(page.locator('main.page[data-page="players"]')).toBeVisible();
  await nav("设置");
  await expect(page.locator(".settings-page")).toBeVisible();
  expect(js).toEqual(initial);
  expect(errors).toEqual([]);
  console.log(JSON.stringify({ homeBytes, initial, wallpaper, samples }));
} finally {
  await browser?.close();
  await server.close();
}
