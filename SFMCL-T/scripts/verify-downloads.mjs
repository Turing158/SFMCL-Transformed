import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { downloadsFixture } from "./fixtures/downloads.mjs";
import { playersFixture } from "./fixtures/players.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence =
  process.env.SFMCL_T_TEST_ARTIFACT_DIR ||
  runtimePath("evidence/downloads-motion");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1120, height: 740 } });
page.setDefaultTimeout(8000);
const errors = [];
const checks = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(pixelAppFixture, { components: true });
await page.addInitScript(downloadsFixture);
await page.addInitScript(() => {
  window.__modalMotions = [];
  window.__presses = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const animation = animate.call(this, frames, options);
    if (options?.id?.startsWith("sfmcl-t-modal-")) {
      window.__modalMotions.push(animation);
      animation.pause();
      animation.currentTime = 0;
    }
    if (options?.id === "sfmcl-t-download-press")
      window.__presses.push(animation);
    return animation;
  };
});
const dialog = page.getByRole("dialog");
const finishModal = () =>
  page.evaluate(async () => {
    const host = document.querySelector("dialog");
    const animations = window.__modalMotions.filter(
      (a) => a.playState === "paused",
    );
    const finished = Promise.all(animations.map((a) => a.finished));
    animations.forEach((a) => a.finish());
    await finished;
    // Sample after the exit callback, before React can commit the removal.
    // Waiting for the dialog to detach alone misses a flash in this interval.
    await Promise.resolve();
    return {
      connected: host.isConnected,
      open: host.open,
      opacity: Number(getComputedStyle(host).opacity),
      backdrop: Number(getComputedStyle(host, "::backdrop").opacity),
    };
  });
const modalSample = (time) =>
  page.evaluate((time) => {
    const dialog = document.querySelector("dialog");
    window.__modalMotions
      .filter((a) => a.playState === "paused")
      .forEach((a) => {
        a.currentTime = time;
      });
    const style = getComputedStyle(dialog);
    return {
      opacity: Number(style.opacity),
      transform: style.transform,
      backdrop: Number(getComputedStyle(dialog, "::backdrop").opacity),
      open: dialog.open,
    };
  }, time);
async function closeModal(method) {
  if (method === "button")
    await dialog
      .getByRole("button", { name: "关闭对话框", exact: true })
      .click();
  else if (method === "escape") await page.keyboard.press("Escape");
  else await page.mouse.click(5, 5);
  await expect(dialog).toHaveAttribute("data-closing", "true");
  const start = await modalSample(0);
  const middle = await modalSample(75);
  expect(start.open).toBe(true);
  expect(middle.open).toBe(true);
  expect(middle.opacity).toBeLessThan(start.opacity);
  expect(middle.opacity).toBeGreaterThan(0);
  expect(middle.backdrop).toBeLessThan(start.backdrop);
  const afterExit = await finishModal();
  expect(
    afterExit.connected &&
      afterExit.open &&
      (afterExit.opacity > 0 || afterExit.backdrop > 0),
    "The dialog and backdrop must stay hidden between exit completion and unmount",
  ).toBe(false);
  await expect(dialog).toHaveCount(0);
  checks.push({ name: `dialog-close-${method}`, start, middle, afterExit });
}
const filesTrigger = () =>
  page
    .locator(".download-card")
    .first()
    .getByRole("button", { name: "查看文件" });
async function openFiles() {
  await filesTrigger().click();
  await expect(dialog).toHaveAttribute("open", "");
  const start = await modalSample(0);
  const middle = await modalSample(90);
  expect(start.opacity).toBe(0);
  expect(middle.opacity).toBeGreaterThan(0);
  expect(middle.opacity).toBeLessThan(1);
  expect(middle.backdrop).toBeGreaterThan(start.backdrop);
  await finishModal();
  await expect(dialog.locator(".file-table")).toHaveAttribute(
    "aria-busy",
    "false",
  );
}
async function pagerBounds() {
  return dialog.evaluate((host) => {
    const body = host.querySelector(".modal-body").getBoundingClientRect();
    const bar = host.querySelector(".pagination").getBoundingClientRect();
    return {
      bodyBottom: body.bottom,
      barBottom: bar.bottom,
      barTop: bar.top,
      bodyTop: body.top,
    };
  });
}

try {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await page.waitForFunction(
    () => !document.documentElement.hasAttribute("data-startup"),
  );
  await page.locator(".sidebar-task").click();
  await expect(
    page.getByRole("heading", { name: "下载中心", exact: true }),
  ).toBeVisible();
  const toggle = page.locator(".job-toggle").first();
  const body = page.locator(".job-body").first();
  const buttons = page.locator(
    '.downloads-page button:not([role="tab"]):enabled',
  );
  for (let i = 0; i < (await buttons.count()); i++) {
    const button = buttons.nth(i);
    await button.hover();
    await expect(button).toHaveCSS("transform", "none");
    await page.mouse.down();
    await expect(button).toHaveCSS("transform", "none");
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  const badge = page.locator(".job-header > .badge").first();
  await badge.hover();
  await expect(badge).toHaveCSS("transform", "none");
  const fullHeight = await body.evaluate(
    (node) => node.getBoundingClientRect().height,
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(body).toHaveAttribute("inert", "");
  const collapse = await body.evaluate((node) => {
    const animations = node.getAnimations();
    animations.forEach((a) => {
      a.pause();
      a.currentTime = 100;
    });
    return node.getBoundingClientRect().height;
  });
  expect(collapse).toBeGreaterThan(0);
  expect(collapse).toBeLessThan(fullHeight);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(body).not.toHaveAttribute("inert");
  await body.evaluate((node) =>
    node.getAnimations().forEach((a) => a.finish()),
  );
  await expect
    .poll(() => body.evaluate((node) => node.getBoundingClientRect().height))
    .toBeCloseTo(fullHeight, 1);
  expect(await page.evaluate(() => window.__presses.length)).toBe(0);
  checks.push({
    name: "buttons-badges-and-reversible-collapse",
    fullHeight,
    collapse,
  });

  for (const status of [
    "completed",
    "failed",
    "paused",
    "running",
    "queued",
    "cancelled",
  ]) {
    await page.evaluate((status) => {
      window.__pixelTest.tasks.jobs[0].steps[1].status = status;
    }, status);
    const step = page.locator(".job-card .steps li").nth(1);
    await expect(step).toHaveClass(status);
    const incoming = step.locator(".step-glyph > .animated-swap-in");
    await expect(incoming).toHaveCount(1);
    const frames = await incoming.evaluate((node) => {
      const animation = node.getAnimations()[0];
      animation.pause();
      animation.currentTime = 80;
      const opacity = Number(getComputedStyle(node).opacity);
      animation.finish();
      return { opacity };
    });
    expect(frames.opacity).toBeGreaterThan(0);
    expect(frames.opacity).toBeLessThan(1);
    await expect(step.locator(".step-glyph > .animated-swap-out")).toHaveCount(
      0,
    );
    checks.push({ name: `step-state-${status}`, ...frames });
  }
  await openFiles();
  await expect(dialog.locator("tbody tr")).toHaveCount(100);
  const startBounds = await pagerBounds();
  expect(startBounds.barBottom).toBeCloseTo(startBounds.bodyBottom, 1);
  await dialog.locator(".download-file-table-viewport").evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const endBounds = await pagerBounds();
  expect(endBounds.barBottom).toBeCloseTo(startBounds.barBottom, 1);
  const lastRow = await dialog.locator("tbody tr").last().boundingBox();
  expect(lastRow.y + lastRow.height).toBeLessThanOrEqual(endBounds.barTop + 1);
  await dialog.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(dialog.locator("tbody tr").first()).toContainText(
    "download-file-101.jar",
  );
  expect(
    await dialog.locator(".modal-body").evaluate((node) => node.scrollTop),
  ).toBe(0);
  expect(
    await dialog
      .locator(".download-file-table-viewport")
      .evaluate((node) => node.scrollTop),
  ).toBe(0);
  await dialog.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(5);
  const shortBounds = await pagerBounds();
  expect(shortBounds.barBottom).toBeCloseTo(startBounds.barBottom, 1);
  await expect(
    dialog.getByRole("button", { name: "下一页", exact: true }),
  ).toBeDisabled();
  await page.screenshot({ path: `${evidence}/files-last-page.png` });
  checks.push({
    name: "sticky-pagination-long-short-and-last-row",
    startBounds,
    endBounds,
    shortBounds,
  });
  await page.evaluate(() => {
    window.__pixelTest.fileDelay = 250;
  });
  await dialog.getByRole("button", { name: "上一页", exact: true }).click();
  await expect(dialog.locator(".file-table")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(dialog.locator(".page-indicator")).toHaveText("正在加载…");
  await expect(
    dialog.getByRole("button", { name: "下一页", exact: true }),
  ).toBeDisabled();
  await expect(dialog.locator("tbody tr").first()).toContainText(
    "download-file-101.jar",
  );
  await page.evaluate(() => {
    window.__pixelTest.fileDelay = 0;
    window.__pixelTest.fileFailure = true;
  });
  await dialog.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(dialog.locator(".inline-error")).toContainText(
    "文件清单暂时不可用",
  );
  await expect(dialog.locator(".file-placeholder")).toContainText("自动重试");
  await page.evaluate(() => {
    window.__pixelTest.fileFailure = false;
  });
  await expect(dialog.locator("tbody tr")).toHaveCount(5);
  await expect(dialog.locator(".inline-error")).toHaveCount(0);
  checks.push({ name: "pagination-loading-and-error-recovery" });
  await closeModal("button");
  await expect(filesTrigger()).toBeFocused();
  await openFiles();
  await closeModal("escape");
  await expect(filesTrigger()).toBeFocused();
  await openFiles();
  await closeModal("backdrop");
  await expect(filesTrigger()).toBeFocused();

  // Closing during entry starts at the visible frame, without flashing fully open.
  await filesTrigger().click();
  const interrupted = await modalSample(60);
  await page.keyboard.press("Escape");
  const reversed = await modalSample(0);
  expect(reversed.opacity).toBeCloseTo(interrupted.opacity, 4);
  expect(reversed.transform).toBe(interrupted.transform);
  await finishModal();
  await expect(dialog).toHaveCount(0);
  checks.push({ name: "close-during-entry", interrupted, reversed });

  await page
    .getByRole("button", {
      name: "查看 安装 Minecraft 1.21.4 日志",
      exact: true,
    })
    .click();
  await finishModal();
  await expect(dialog.locator(".log-view")).toContainText("资源下载任务已创建");
  await dialog.getByRole("button", { name: "复制日志", exact: true }).hover();
  await expect(
    dialog.getByRole("button", { name: "复制日志", exact: true }),
  ).toHaveCSS("transform", "none");
  await closeModal("escape");

  for (const width of [375, 768, 1120]) {
    await page.setViewportSize({ width, height: 640 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      window.__pixelTest.tasks.downloads[0].fileCount = 0;
    });
    await openFiles();
    await expect(dialog.getByText("暂无文件", { exact: true })).toBeVisible();
    const bounds = await pagerBounds();
    expect(bounds.barBottom).toBeCloseTo(bounds.bodyBottom, 1);
    expect(
      await dialog.evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: `${evidence}/files-empty-${width}.png` });
    await closeModal("button");
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    window.__pixelTest.data.settings.theme = "dark";
    window.__pixelTest.tasks.downloads[0].fileCount = 205;
  });
  for (const width of [1120, 375]) {
    await page.setViewportSize({ width, height: 640 });
    await page.locator("main.page").evaluate((node) => {
      node.scrollTop = 0;
    });
    expect(
      await page
        .locator("main.page")
        .evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: `${evidence}/downloads-dark-${width}.png` });
    await openFiles();
    await expect(dialog.locator("tbody tr")).toHaveCount(100);
    const bounds = await pagerBounds();
    expect(bounds.barBottom).toBeCloseTo(bounds.bodyBottom, 1);
    await page.screenshot({ path: `${evidence}/files-dark-${width}.png` });
    await closeModal("escape");
  }
  await page.setViewportSize({ width: 1120, height: 740 });
  await page.evaluate(() => {
    window.__pixelTest.tasks.downloads = [];
    window.__pixelTest.tasks.jobs = [
      {
        id: "launch-presentation",
        title: "启动 1.21.4",
        status: "running",
        currentStep: 4,
        launch: {
          versionId: "1.21.4",
          gameVersion: "1.21.4",
          directory: "test-game",
          playerName: "TestPlayer",
          running: false,
        },
        steps: [
          "检查游戏与 Java",
          "检查资源索引",
          "补全游戏文件",
          "准备运行环境",
          "游戏运行",
        ].map((name, index) => ({
          name,
          status: index < 4 ? "completed" : "running",
          detail: index === 4 ? "Minecraft 正在运行" : "",
        })),
        log: ["Java 进程已创建"],
      },
    ];
  });
  await expect(page.locator('[data-job-id="install-job"]')).toHaveAttribute(
    "data-exiting",
    "true",
  );
  await expect(page.locator('[data-job-id="install-job"]')).toHaveCount(0);
  let launchCard = page.locator(
    '[data-job-id="launch-presentation"] .job-card',
  );
  let launchBadge = launchCard.locator(".job-header .badge");
  const finalStep = launchCard.locator(".steps li").last();
  await expect(launchBadge).toHaveText("进行中");
  await expect(finalStep).toHaveClass("running");
  await page.evaluate(() => {
    window.__pixelTest.tasks.jobs[0].launch.running = true;
  });
  await expect(launchBadge).toHaveText("已启动");
  await expect(launchBadge).toHaveClass(/completed/);
  await expect(finalStep).toHaveClass("completed");
  await expect(finalStep.locator("strong")).toHaveText("已启动");
  await expect(finalStep.locator(".spin")).toHaveCount(0);
  await expect(page.locator(".sidebar-progress")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__pixelTest.tasks.jobs[0].status),
  ).toBe("running");
  await page.screenshot({ path: `${evidence}/launch-task-started.png` });
  await launchCard
    .getByRole("button", { name: "查看 启动 1.21.4 日志", exact: true })
    .click();
  await finishModal();
  await expect(dialog.locator(".badge")).toHaveText("已启动");
  await expect(dialog.locator(".log-view")).toContainText("Java 进程已创建");
  await closeModal("escape");
  await page.evaluate(() => {
    const job = window.__pixelTest.tasks.jobs[0];
    job.launch.running = false;
    job.status = "completed";
  });
  await expect(launchBadge).toHaveText("已启动");
  await page.evaluate(() => {
    const job = window.__pixelTest.tasks.jobs[0];
    job.status = "failed";
    job.error = "无法启动 Java 进程";
    job.clearable = true;
    job.retry = { kind: "command" };
    job.steps[4].status = "failed";
  });
  await expect(launchBadge).toHaveText("需要处理");
  await expect(launchCard.locator(".inline-error")).toHaveText(
    "无法启动 Java 进程",
  );
  checks.push({
    name: "launch-started-status-step-log-and-sidebar-completion",
  });
  const retryLaunch = launchCard.getByRole("button", {
    name: "重试 启动 1.21.4",
    exact: true,
  });
  await expect(retryLaunch).toHaveText("重试");
  await page.evaluate(() => {
    window.__pixelTest.failures["jobs.retry"] = "暂时无法重新启动";
  });
  await retryLaunch.click();
  await expect(page.getByText(/暂时无法重新启动/).first()).toBeVisible();
  await expect(retryLaunch).toBeEnabled();
  await expect(launchCard.locator(".inline-error")).toContainText(
    "无法启动 Java 进程",
  );
  await page.evaluate(() => {
    delete window.__pixelTest.failures["jobs.retry"];
    window.__pixelTest.delays["jobs.retry"] = 500;
  });
  await retryLaunch.evaluate((button) => {
    button.click();
    button.click();
  });
  await expect(retryLaunch).toBeDisabled();
  await expect(
    launchCard.getByRole("button", { name: /^清理 / }),
  ).toBeDisabled();
  await expect(launchBadge).toHaveText("进行中");
  await expect(retryLaunch).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__pixelTest.requests
        .filter((request) => request.operation === "jobs.retry")
        .map((request) => request.payload.id),
    ),
  ).toEqual(["launch-presentation", "launch-presentation"]);
  checks.push({
    name: "retry-finished-job-once-and-retain-errors-on-rejection",
  });

  await page.evaluate(() => {
    const state = window.__pixelTest;
    state.delays["downloads.control"] = 500;
    const job = state.tasks.jobs[0];
    job.downloadId = "batch";
    job.status = "failed";
    job.steps[0].status = "failed";
    state.tasks.downloads = [
      {
        id: "batch",
        title: "游戏文件",
        status: "failed",
        completed: 1,
        fileCount: 2,
        failed: 1,
        total: 1024,
        downloaded: 512,
        speed: 0,
        workers: 0,
        steps: [],
        error: "网络中断",
      },
    ];
  });
  const fileRetry = page
    .locator(".download-card")
    .getByRole("button", { name: "重试 游戏文件" });
  await expect(fileRetry).toBeVisible();
  await expect(retryLaunch).toBeVisible();
  await expect(page.locator(".download-speed")).toHaveCount(1);
  await expect(launchCard.locator(".job-header > .badge")).toContainText(
    "需要处理",
  );
  await page.setViewportSize({ width: 850, height: 740 });
  await page.screenshot({ path: `${evidence}/retry-linked.png` });
  await page.setViewportSize({ width: 375, height: 740 });
  await expect(launchCard.locator(".job-toggle strong")).toBeVisible();
  expect(
    (await launchCard.locator(".job-toggle strong").boundingBox()).height,
  ).toBeLessThan(40);
  await page.screenshot({ path: `${evidence}/retry-narrow-operation.png` });
  for (const button of [retryLaunch, fileRetry]) {
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport();
    const box = await button.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  }
  await page.screenshot({ path: `${evidence}/retry-narrow.png` });
  await page.setViewportSize({ width: 850, height: 740 });
  await fileRetry.click();
  await expect(retryLaunch).toBeDisabled();
  await expect(fileRetry).toBeDisabled();
  await expect(
    page.locator(".download-card").getByRole("button", { name: /^清理 / }),
  ).toBeDisabled();
  await expect(fileRetry).toHaveCount(0);
  await expect(retryLaunch).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.__pixelTest.requests
        .filter(
          ({ operation, payload }) =>
            operation === "downloads.control" && payload.id === "batch",
        )
        .map(({ payload }) => payload.action),
    ),
  ).toEqual(["retry"]);
  await page.evaluate(() => {
    const state = window.__pixelTest;
    state.tasks.downloads[0].status = "paused";
    state.tasks.jobs[0].status = "paused";
    delete state.delays["downloads.control"];
  });
  await expect(
    page.getByRole("button", { name: "继续 游戏文件" }),
  ).toBeVisible();
  await expect(page.locator(".downloads-page .task-retry")).toHaveCount(0);
  checks.push({ name: "retry-shared-transfer-lock-and-pause-distinction" });
  await page.evaluate(() => {
    window.__pixelTest.tasks.jobs = [];
    const base = {
      title: "Fabulously Optimized",
      downloaded: 170000,
      total: 170000,
      unknownSize: false,
      completed: 1,
      failed: 0,
      fileCount: 1,
      speed: 0,
      workers: 0,
      steps: [],
    };
    window.__pixelTest.tasks.downloads = [
      { ...base, id: "folder-pack", status: "completed", folderDownload: true },
      {
        ...base,
        id: "installed-pack",
        status: "completed",
        folderDownload: false,
      },
      { ...base, id: "legacy-pack", status: "completed" },
    ];
  });
  const folderCard = page.locator('[data-download-id="folder-pack"]');
  for (const status of [
    "completed",
    "running",
    "paused",
    "failed",
    "cancelled",
    "queued",
  ]) {
    await page.evaluate((status) => {
      window.__pixelTest.tasks.downloads[0].status = status;
    }, status);
    const folderButton = folderCard.getByRole("button", {
      name: "前往文件夹",
      exact: true,
    });
    await expect(folderButton).toBeVisible();
    await expect(
      folderCard.getByRole("button", { name: "查看文件", exact: true }),
    ).toHaveCount(0);
    const requestCount = await page.evaluate(
      () => window.__pixelTest.requests.length,
    );
    await folderButton.click();
    await expect
      .poll(() =>
        page.evaluate(
          (offset) =>
            window.__pixelTest.requests
              .slice(offset)
              .filter(
                (request) =>
                  request.operation === "downloads.folder.open" &&
                  request.payload.id === "folder-pack",
              ).length,
          requestCount,
        ),
      )
      .toBe(1);
    await expect(dialog).toHaveCount(0);
  }
  for (const id of ["installed-pack", "legacy-pack"]) {
    const card = page.locator(`[data-download-id="${id}"]`);
    await expect(
      card.getByRole("button", { name: "前往文件夹", exact: true }),
    ).toHaveCount(0);
    await card.getByRole("button", { name: "查看文件", exact: true }).click();
    await finishModal();
    await expect(dialog.locator("tbody tr")).toHaveCount(1);
    await closeModal("escape");
  }
  await page.evaluate(() => {
    window.__pixelTest.tasks.downloads[0].status = "completed";
  });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      window.__pixelTest.data.settings.theme = theme;
    }, theme);
    for (const width of [1120, 850]) {
      await page.setViewportSize({ width, height: 640 });
      await expect(
        folderCard.getByRole("button", { name: "前往文件夹", exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: `${evidence}/folder-download-${theme}-${width}.png`,
      });
    }
  }
  checks.push({
    name: "folder-download-actions-all-statuses-installation-legacy-and-themes",
  });
  const routes = await browser.newPage({
    viewport: { width: 1120, height: 740 },
  });
  routes.setDefaultTimeout(8000);
  routes.on("pageerror", (e) => errors.push(e.message));
  await routes.addInitScript({
    content: `(${pixelAppFixture.toString()})(); (${playersFixture.toString()})();`,
  });
  await routes.addInitScript(() => {
    const state = window.__pixelTest;
    state.data.settings.downloadTaskDisplay = "always";
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const target = { directory: state.data.settings.activeDir, id: "1.21.4" };
    const job = (id, retry, status = "failed") => ({
      id,
      title: id,
      status,
      retry,
      clearable: true,
      currentStep: 0,
      steps: [{ name: "检查", detail: "", status }],
      log: [],
    });
    state.tasks.jobs = [
      ...Array.from({ length: 12 }, (_, index) =>
        job("完成-" + index, undefined, "completed"),
      ),
      job("登录", { kind: "login" }),
      job("更新", { kind: "modpackUpdate", ...target, apply: true }),
      job("导出", { kind: "modpackExport", ...target }),
    ];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "request" || !args.operation.startsWith("modpacks."))
        return invoke(command, args);
      state.requests.push(structuredClone(args));
      if (args.operation === "modpacks.update.info")
        return {
          current: { name: "整合包", version: "1" },
          backups: [],
          record: null,
        };
      if (args.operation === "modpacks.update.discover")
        return { status: "local", message: "选择本地整合包" };
      if (args.operation === "modpacks.export.inspect")
        return {
          token: "scan",
          gameDirectory: target.directory,
          minecraft: target.id,
          loader: null,
          files: [],
          warnings: [],
          draft: null,
        };
      throw new Error("Unexpected operation " + args.operation);
    };
  });
  await routes.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  const center = routes.locator(".sidebar-task");
  const retryButton = (name) =>
    routes.getByRole("button", { name: "重试 " + name, exact: true });
  await center.click();
  await expect(routes.locator(".job-card .task-retry")).toHaveCount(3);
  await retryButton("登录").click();
  await expect(routes.locator(".device-code")).toBeVisible();
  await center.click();
  await expect(retryButton("登录")).toHaveCount(0);
  await retryButton("更新").click();
  await expect(
    routes.getByRole("button", { name: "选择新版整合包" }),
  ).toBeVisible();
  await center.click();
  await expect(retryButton("更新")).toBeVisible();
  await retryButton("导出").click();
  const confirm = routes.getByRole("dialog");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(retryButton("导出")).toBeVisible();
  await retryButton("导出").click();
  await confirm.getByRole("button", { name: "确认", exact: true }).click();
  await expect(
    routes.locator(".modpack-export-page .export-source"),
  ).toBeVisible();
  const requests = await routes.evaluate(() => window.__pixelTest.requests);
  expect(
    requests.filter(({ operation }) => operation === "players.login"),
  ).toHaveLength(1);
  expect(
    requests.filter(
      ({ operation }) =>
        operation === "jobs.retry" ||
        operation === "modpacks.update.start" ||
        operation === "modpacks.export.start",
    ),
  ).toHaveLength(0);
  await routes.close();
  checks.push({
    name: "retry-older-failures-with-fresh-login-and-modpack-review",
  });
  expect(errors).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        window.__modalMotions.filter(
          (a) => a.playState === "paused" && !a.effect.target.isConnected,
        ).length,
    ),
  ).toBe(0);
  await writeFile(
    `${evidence}/report.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.log(
    "PASS Downloads buttons, badges, reversible steps, state transitions, sticky pagination, dialog entry/exit, interruption and focus restoration.",
  );
} finally {
  await browser.close();
}
