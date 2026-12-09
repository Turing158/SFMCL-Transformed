import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence =
  process.env.SFMCL_T_TEST_ARTIFACT_DIR || runtimePath("evidence/startup-updates");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
const errors = [];
const checks = [];
const available = {
  status: "available",
  currentVersion: "1.1.1",
  latestVersion: "1.2.0",
  htmlUrl: "https://github.com/Turing158/SFMCL-Transformed/releases/tag/v1.2.0",
};
const fresh = async ({
  enabled = true,
  result = available,
  restored,
  blocked = false,
  deferredOpen = false,
  theme = "light",
  accent = "forest",
  viewport = { width: 1120, height: 720 },
} = {}) => {
  const page = await browser.newPage({
    viewport,
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(pixelAppFixture);
  await page.addInitScript(
    ({ enabled, result, restored, blocked, deferredOpen, theme, accent }) => {
      window.__pixelTest.data.settings.autoUpdate = enabled;
      window.__pixelTest.data.settings.theme = theme;
      window.__pixelTest.data.settings.accent = accent;
      if (restored) window.__SFMCL_T_SESSION__ = restored;
      window.__startupUpdateTest = {
        calls: 0,
        calledDuringSplash: false,
        result,
        opened: [],
        openError: "",
      };
      const base = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === "request" && args.operation === "updates.install") {
          const test = window.__startupUpdateTest;
          test.opened.push(args.payload.version);
          if (deferredOpen)
            await new Promise((resolve, reject) => {
              test.finishOpen = () =>
                test.openError ? reject(new Error(test.openError)) : resolve();
            });
          window.__pixelTest.tasks.jobs = [{ id: "launcher-update", title: `更新启动器 v${args.payload.version}`, status: "running", currentStep: 1, log: [], steps: ["获取更新", "下载更新", "校验文件", "安装启动器"].map((name, i) => ({ name, status: i === 0 ? "completed" : i === 1 ? "running" : "queued", detail: "" })) }];
          return "launcher-update";
        }
        if (command === "plugin:opener|open_url") throw new Error("更新不应打开浏览器");
        if (command === "request" && args.operation === "updates") {
          const test = window.__startupUpdateTest;
          test.calls++;
          test.calledDuringSplash =
            document.documentElement.hasAttribute("data-startup");
          if (blocked) {
            const dialog = document.createElement("dialog");
            dialog.id = "existing-dialog";
            dialog.textContent = "已有对话框";
            document.body.append(dialog);
            dialog.showModal();
          }
          return new Promise((resolve, reject) => {
            test.finish = () =>
              result === "failure"
                ? reject(new Error("offline"))
                : resolve(result);
          });
        }
        return base(command, args);
      };
    },
    { enabled, result, restored, blocked, deferredOpen, theme, accent },
  );
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await expect(page.locator("#startup-screen")).toHaveCount(0, {
    timeout: 30000,
  });
  await expect(page.locator(".app")).toBeVisible();
  return page;
};
const calls = (page) => page.evaluate(() => window.__startupUpdateTest.calls);
const finish = (page) =>
  page.evaluate(() => window.__startupUpdateTest.finish());
const dialog = (page) => page.getByRole("dialog", { name: "发现新版本" });
const about = async (page) => {
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await page.getByRole("tab", { name: "关于", exact: true }).click();
};

try {
  const disabled = await fresh({ enabled: false });
  await about(disabled);
  await disabled.getByRole("button", { name: "自动更新", exact: true }).click();
  await expect(disabled.locator(".settings-page")).toHaveAttribute(
    "data-saving",
    "false",
  );
  expect(await calls(disabled)).toBe(0);
  await expect(dialog(disabled)).toHaveCount(0);
  checks.push(
    "Disabled at startup makes no request; enabling applies to the next startup.",
  );
  await disabled.close();

  const update = await fresh();
  await expect.poll(() => calls(update)).toBe(1);
  expect(
    await update.evaluate(() => window.__startupUpdateTest.calledDuringSplash),
  ).toBe(false);
  await about(update);
  await expect(dialog(update)).toHaveCount(0);
  await finish(update);
  await expect(dialog(update)).toBeVisible();
  await expect(
    dialog(update).getByRole("heading", { name: "v1.2.0", exact: true }),
  ).toBeVisible();
  await expect(
    dialog(update).getByText("当前版本 v1.1.1", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog(update).getByText("稳定版", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog(update).getByText("自动检测更新", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog(update).getByText("界面体验优化", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog(update).getByRole("button", { name: "更新日志" }),
  ).toHaveCount(0);
  await expect(
    dialog(update).getByRole("button", { name: "稍后", exact: true }),
  ).toBeFocused();
  await expect(dialog(update)).toHaveCSS("opacity", "1");
  await update.screenshot({ path: `${evidence}/update-dialog-light.png` });
  await update.keyboard.press("Escape");
  await expect(dialog(update)).toHaveCount(0);
  await update.getByRole("tab", { name: "启动器设置", exact: true }).click();
  await about(update);
  const toggle = update.getByRole("button", { name: "自动更新", exact: true });
  await toggle.click();
  await expect(update.locator(".settings-page")).toHaveAttribute(
    "data-saving",
    "false",
  );
  await toggle.click();
  await expect(update.locator(".settings-page")).toHaveAttribute(
    "data-saving",
    "false",
  );
  expect(await calls(update)).toBe(1);
  await expect(dialog(update)).toHaveCount(0);
  const snapshot = await update.evaluate(async () => {
    const { captureInterface } = await import("/src/windowSession.ts");
    return captureInterface();
  });
  expect(snapshot.values["app/AutoUpdate.startup"].checked).toBe(true);
  expect(snapshot.values["app/AutoUpdate.startup"].release).toBeNull();
  await update.reload();
  await expect.poll(() => calls(update)).toBe(1);
  await finish(update);
  await expect(dialog(update)).toBeVisible();
  await dialog(update).getByRole("button", { name: "关闭对话框" }).click();
  await expect(dialog(update)).toHaveCount(0);
  checks.push(
    "One request after splash; StrictMode, navigation and toggles do not repeat; fresh startup checks again; scheme C shows real versions and approved copy, focuses Later, and closes with Escape and X.",
  );
  await update.close();

  const resumed = await fresh({ restored: snapshot });
  await about(resumed);
  expect(await calls(resumed)).toBe(0);
  await expect(dialog(resumed)).toHaveCount(0);
  checks.push(
    "Restoring the native window session does not recheck or reopen a dismissed dialog.",
  );
  await resumed.close();

  for (const result of [
    "failure",
    { status: "latest", currentVersion: "1.1.1", latestVersion: "1.1.1" },
    { status: "unpublished", currentVersion: "1.1.1" },
  ]) {
    const page = await fresh({ result });
    await expect.poll(() => calls(page)).toBe(1);
    await finish(page);
    await about(page);
    await expect(dialog(page)).toHaveCount(0);
    expect(await calls(page)).toBe(1);
    await page.close();
  }
  checks.push(
    "Latest, unpublished and failed checks show no update dialog and do not retry automatically.",
  );

  const cancelled = await fresh();
  await expect.poll(() => calls(cancelled)).toBe(1);
  await about(cancelled);
  await cancelled
    .getByRole("button", { name: "自动更新", exact: true })
    .click();
  await expect(cancelled.locator(".settings-page")).toHaveAttribute(
    "data-saving",
    "false",
  );
  await finish(cancelled);
  await cancelled.getByRole("tab", { name: "启动器设置", exact: true }).click();
  await expect(dialog(cancelled)).toHaveCount(0);
  checks.push(
    "Turning off while the request is pending suppresses the eventual dialog.",
  );
  await cancelled.close();

  const blocked = await fresh({ blocked: true });
  await expect.poll(() => calls(blocked)).toBe(1);
  await finish(blocked);
  await expect(dialog(blocked)).toHaveCount(0);
  await blocked.evaluate(() =>
    document.getElementById("existing-dialog").remove(),
  );
  await expect(dialog(blocked)).toBeVisible();
  checks.push(
    "An existing modal is respected; the update dialog waits until it closes.",
  );
  await blocked.close();

  const download = await fresh({ deferredOpen: true });
  await expect.poll(() => calls(download)).toBe(1);
  await finish(download);
  await dialog(download)
    .getByRole("button", { name: "立即更新", exact: true })
    .click();
  const opening = dialog(download).getByRole("button", {
    name: "正在加入任务…",
    exact: true,
  });
  await expect(opening).toBeDisabled();
  await expect(opening).toHaveAttribute("aria-busy", "true");
  await opening.evaluate((button) => {
    button.click();
    button.click();
  });
  expect(
    await download.evaluate(() => window.__startupUpdateTest.opened),
  ).toEqual([available.latestVersion]);
  await download.evaluate(() => {
    window.__startupUpdateTest.openError = "测试：无法创建更新任务";
    window.__startupUpdateTest.finishOpen();
  });
  await expect(dialog(download).getByRole("alert")).toContainText(
    "无法创建更新任务，请重试",
  );
  await expect(
    dialog(download).getByRole("button", { name: "立即更新", exact: true }),
  ).toBeEnabled();
  await expect(
    dialog(download).locator(".startup-update-error .error-banner"),
  ).toHaveCSS("opacity", "1");
  await dialog(download)
    .locator(".startup-update-error")
    .evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished),
      );
    });
  await download.screenshot({
    path: `${evidence}/update-dialog-open-error.png`,
  });
  await download.evaluate(() => {
    window.__startupUpdateTest.openError = "";
  });
  await dialog(download)
    .getByRole("button", { name: "立即更新", exact: true })
    .click();
  await download.evaluate(() => window.__startupUpdateTest.finishOpen());
  await expect(dialog(download)).toHaveCount(0);
  expect(
    await download.evaluate(() => window.__startupUpdateTest.opened),
  ).toEqual([available.latestVersion, available.latestVersion]);
  const updateCard = download.locator(".job-card");
  const cancelUpdate = updateCard.getByRole("button", {
    name: "取消 更新启动器 v1.2.0",
    exact: true,
  });
  const clearUpdate = updateCard.getByRole("button", {
    name: "清理 更新启动器 v1.2.0",
    exact: true,
  });
  await expect(updateCard).toContainText("安装启动器");
  await expect(cancelUpdate).toBeVisible();
  await download.evaluate(() => {
    const job = window.__pixelTest.tasks.jobs[0];
    job.nonCancellable = true;
    job.currentStep = 3;
  });
  await expect(cancelUpdate).toHaveCount(0);
  await expect(clearUpdate).toHaveCount(0);
  expect(await calls(download)).toBe(1);
  checks.push(
    "Update creates one task while busy; failure stays in the dialog; retry closes it and shows installation as the last task step; committing cannot be cancelled.",
  );
  await download.evaluate(() => {
    const job = window.__pixelTest.tasks.jobs[0];
    job.nonCancellable = false;
    job.status = "failed";
    job.steps[3].status = "failed";
    job.error = "安装失败";
    job.clearable = true;
  });
  await expect(updateCard.locator(".badge")).toHaveText("需要处理");
  await clearUpdate.click();
  await expect(updateCard).toHaveCount(0);
  expect(await download.evaluate(() => window.__pixelTest.requests)).toContainEqual(
    { operation: "jobs.clear", payload: { id: "launcher-update" } },
  );
  checks.push("A failed launcher update can be cleared from the task center.");
  await download.close();

  for (const [theme, accent, latestVersion, badge, width] of [
    ["dark", "nether", "2.3.4", "稳定版", 1120],
    ["light", "end", "2.3.4-preview.12345678901234567890", "预发布", 375],
    ["light", "forest", "2.3.4+build-preview", "稳定版", 800],
  ]) {
    const page = await fresh({
      theme,
      accent,
      viewport: { width, height: 720 },
      result: { ...available, latestVersion, currentVersion: "1.1.1" },
    });
    await expect.poll(() => calls(page)).toBe(1);
    await finish(page);
    await expect(
      dialog(page).getByRole("heading", {
        name: `v${latestVersion}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(dialog(page).getByText(badge, { exact: true })).toBeVisible();
    await expect(dialog(page)).toHaveCSS("opacity", "1");
    expect(
      await dialog(page).evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    const bounds = await dialog(page).boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `${evidence}/update-dialog-${theme}-${accent}.png`,
    });
    await dialog(page)
      .getByRole("button", { name: "稍后", exact: true })
      .click();
    await expect(dialog(page)).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__startupUpdateTest.opened),
    ).toEqual([]);
    const saved = await page.evaluate(async () => {
      const { captureInterface } = await import("/src/windowSession.ts");
      return captureInterface();
    });
    expect(saved.values["app/AutoUpdate.startup"].release).toBeNull();
    await page.close();
  }
  checks.push(
    "Theme colors, narrow windows and long versions fit; stable/prerelease labels respect SemVer build metadata; Later dismisses without opening the browser.",
  );
  expect(errors).toEqual([]);
  await writeFile(
    `${evidence}/verification.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(
    `Startup update checks passed (${checks.length} groups). Evidence: ${evidence}`,
  );
} catch (error) {
  await writeFile(
    `${evidence}/failure.json`,
    JSON.stringify({ message: String(error), checks, errors }, null, 2),
  );
  for (const [index, page] of browser
    .contexts()
    .flatMap((context) => context.pages())
    .entries()) {
    await page.screenshot({ path: `${evidence}/failure-${index}.png` });
  }
  throw error;
} finally {
  await browser.close();
}
