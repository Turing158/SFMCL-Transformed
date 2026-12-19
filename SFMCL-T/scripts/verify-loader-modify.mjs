import { expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { installComponentsFixture } from "./fixtures/install-components.mjs";
import { launchUiBrowser } from "./lib/ui-browser.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence = runtimePath("evidence/loader-modify-20261218/ui");
await mkdir(evidence, { recursive: true });
const browser = await launchUiBrowser();
const page = await browser.newPage({ viewport: { width: 1120, height: 850 } });
const checks = [],
  errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (
    message.type() === "error" &&
    !message.text().includes("unregisterListener") &&
    !message.text().includes("Failed to load resource")
  )
    errors.push(message.text());
});
await page.addInitScript(pixelAppFixture);
await page.addInitScript(installComponentsFixture);
await page.addInitScript(() => {
  const state = window.__pixelTest,
    base = window.__TAURI_INTERNALS__.invoke;
  state.data.settings.onboardingVersion = 1;
  state.loaderCurrent = { kind: "Fabric", version: "0.16.9", metadata: {} };
  state.loaderExternal = false;
  state.loaderPending = false;
  state.loaderCalls = [];
  state.loaderError = "";
  state.loaderJobError = "";
  state.loaderStartDelay = 0;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (command !== "request" || !args.operation.startsWith("versions.loader."))
      return base(command, args);
    const { operation, payload } = args;
    state.loaderCalls.push({ operation, payload: structuredClone(payload) });
    if (operation === "versions.loader.info")
      return {
        minecraft: "1.20.1",
        current: state.loaderCurrent,
        canModify: !state.loaderExternal,
        reason: state.loaderExternal
          ? "无法识别此版本的自定义启动配置，请另存新实例；原版本会完整保留。"
          : "",
        fingerprint: "fingerprint",
        warnings: [],
        backups: state.loaderPending
          ? [
              {
                id: "pending",
                state: "applying",
                createdAt: Math.floor(Date.now() / 1000),
              },
            ]
          : [],
      };
    if (operation === "versions.loader.start") {
      if (state.loaderStartDelay)
        await new Promise((resolve) =>
          setTimeout(resolve, state.loaderStartDelay),
        );
      if (state.loaderError) throw new Error(state.loaderError);
      const id = "loader-job-" + state.loaderCalls.length;
      state.tasks.jobs.push({
        id,
        title: "修改加载器",
        loaderModifyPath: state.versions.find(
          (version) => version.id === payload.id,
        ).path,
        status: state.loaderJobError ? "failed" : "running",
        clearable: !!state.loaderJobError,
        steps: [
          {
            name: "检查修改",
            detail: "检查目标加载器与模组兼容性",
            status: state.loaderJobError ? "failed" : "running",
          },
        ],
        currentStep: 0,
        log: [],
        error: state.loaderJobError || null,
      });
      return id;
    }
    if (operation === "versions.loader.restore") {
      state.loaderPending = false;
      return true;
    }
    throw new Error("Unexpected operation " + operation);
  };
});
async function open(options = {}) {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await page.evaluate(
    (options) => Object.assign(window.__pixelTest, options),
    options,
  );
  await page.getByRole("button", { name: "版本管理", exact: true }).click();
  await page.getByRole("button", { name: "管理 1.21.4", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "修改加载器", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "修改加载器", exact: true }),
  ).toBeVisible();
  if (!options.loaderPending)
    await expect(page.getByLabel("加载器修改对比")).toBeVisible();
}
const choose = async (kind, version) => {
  await page.getByRole("button", { name: `选择 ${kind}`, exact: true }).click();
  await page
    .getByRole("region", { name: `${kind} 组件`, exact: true })
    .getByRole("radio", { name: `${kind} ${version}`, exact: true })
    .click();
};
const confirm = async () => {
  const dialog = page.getByRole("dialog", { name: "确认操作", exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
};
const apply = () => page.getByRole("button", { name: "应用修改", exact: true });
const downloadsVisible = async () => {
  await expect(
    page.getByRole("heading", { name: "下载中心", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "修改加载器", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "确认操作", exact: true }),
  ).toHaveCount(0);
};
const startPayload = () =>
  page.evaluate(
    () =>
      window.__pixelTest.loaderCalls.find(
        (call) => call.operation === "versions.loader.start",
      ).payload,
  );
try {
  await open({ loaderStartDelay: 500 });
  await expect(apply()).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "检查修改", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "OptiFine 组件", exact: true }),
  ).toHaveCount(0);
  await choose("Fabric", "0.16.10");
  await expect(apply()).toBeEnabled();
  await page
    .getByRole("button", { name: "取消选择 Fabric", exact: true })
    .click();
  await choose("Forge", "47.2.18");
  await expect(page.getByRole("region", { name: "修改检查结果" })).toHaveCount(
    0,
  );
  expect(
    await page.evaluate(() =>
      window.__pixelTest.loaderCalls.every(
        (call) => call.operation === "versions.loader.info",
      ),
    ),
  ).toBe(true);
  checks.push("当前组件预选、无变更禁用、升级与切换选择、仅保留应用修改按钮");
  for (const theme of ["light", "dark"]) {
    await page.evaluate(
      (theme) => (document.documentElement.dataset.theme = theme),
      theme,
    );
    for (const width of [1120, 850, 375]) {
      await page.setViewportSize({ width, height: 850 });
      await expect
        .poll(() =>
          page
            .locator(".loader-modify-page")
            .evaluate((element) => element.scrollWidth - element.clientWidth),
        )
        .toBeLessThanOrEqual(3);
      await page.screenshot({
        path: evidence + "/" + theme + "-" + width + ".png",
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1120, height: 850 });
  await page.locator(".loader-modify-page form").evaluate((form) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(
    page.getByRole("button", { name: "正在提交…", exact: true }),
  ).toBeDisabled();
  await downloadsVisible();
  await expect(
    page.getByText("检查目标加载器与模组兼容性", { exact: true }),
  ).toBeVisible();
  expect(await startPayload()).toMatchObject({
    loader: { kind: "Forge", version: "47.2.18" },
    newName: null,
    expected: "fingerprint",
  });
  expect(
    await page.evaluate(
      () =>
        window.__pixelTest.loaderCalls.filter(
          (call) => call.operation === "versions.loader.start",
        ).length,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(() =>
      window.__pixelTest.loaderCalls.some(
        (call) => call.operation === "versions.loader.preview",
      ),
    ),
  ).toBe(false);
  checks.push(
    "两种主题三种宽度、重复提交只创建一个任务、检查期间跳转下载中心、正确传入目标及文件指纹",
  );
  const refreshes = await page.evaluate(
    () =>
      window.__pixelTest.requests.filter(
        (call) => call.operation === "bootstrap",
      ).length,
  );
  await page.evaluate(() => {
    const job = window.__pixelTest.tasks.jobs[0];
    job.status = "completed";
    job.clearable = true;
    job.steps[0].status = "completed";
    job.log.push("fabric-only.jar 不适用于 Forge");
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__pixelTest.requests.filter(
            (call) => call.operation === "bootstrap",
          ).length,
      ),
    )
    .toBeGreaterThan(refreshes);
  await page
    .getByRole("button", { name: "查看 修改加载器 日志", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "fabric-only.jar 不适用于 Forge",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "返回上一级", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "版本管理", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".loader-modify-page")).toHaveCount(0);
  checks.push(
    "检查结果在任务日志显示、完成后全局刷新、返回版本列表且关闭修改页",
  );

  const modifyingCard = page.locator(".version-card").filter({
    has: page.getByRole("heading", { name: "1.21.4", exact: true }),
  });
  const selectModifying = modifyingCard.getByRole("button", {
    name: "选择 1.21.4",
    exact: true,
  });
  const setJobStatus = (status) =>
    page.evaluate((status) => {
      const job = window.__pixelTest.tasks.jobs[0];
      job.status = status;
      job.clearable = ["completed", "failed", "cancelled"].includes(status);
    }, status);
  await modifyingCard.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await setJobStatus("running");
  await expect(selectModifying).toBeDisabled();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.evaluate(() => {
    window.__pixelTest.tasks.jobs[0].status = "failed";
    window.__pixelTest.tasks.jobs[0].clearable = false;
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .querySelector(".version-card[data-loader-modifying]")
          ?.getAttribute("aria-busy"),
      ),
    )
    .toBe("true");
  await expect(selectModifying).toBeDisabled();
  await setJobStatus("running");
  await expect(modifyingCard).toHaveAttribute("data-loader-modifying", "true");
  await expect(modifyingCard).not.toHaveClass(/selected/);
  await expect(selectModifying).toHaveAttribute("aria-pressed", "false");
  await expect(modifyingCard.getByRole("status")).toHaveText("加载器修改中");
  expect(await modifyingCard.locator("button:disabled").count()).toBe(5);
  const selectRequests = () =>
    page.evaluate(
      () =>
        window.__pixelTest.requests.filter(
          (request) => request.operation === "versions.select",
        ).length,
    );
  const requestsBefore = await selectRequests();
  await modifyingCard.click({ position: { x: 100, y: 80 } });
  await selectModifying.evaluate((button) => button.click());
  await modifyingCard.click({ button: "right" });
  await modifyingCard.dispatchEvent("keydown", { key: "F10", shiftKey: true });
  await modifyingCard.dispatchEvent("keydown", { key: "ContextMenu" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await selectRequests()).toBe(requestsBefore);
  const otherSelect = page.getByRole("button", {
    name: "选择 1.20.1-Fabric",
    exact: true,
  });
  await expect(otherSelect).toBeEnabled();
  await otherSelect.click();
  await expect(otherSelect).toHaveAttribute("aria-pressed", "true");
  checks.push(
    "修改中版本禁用选择及四个操作、清除已选外观和右键菜单，其他版本可正常选择",
  );

  for (const view of ["grid", "list"]) {
    if ((await page.locator(".version-list").count()) > 0 !== (view === "list"))
      await page
        .getByRole("button", {
          name: view === "list" ? "切换为列表视图" : "切换为卡片视图",
          exact: true,
        })
        .click();
    await expect(page.locator(".version-list")).toHaveCount(
      view === "list" ? 1 : 0,
    );
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      for (const width of [1120, 850, 375]) {
        await page.setViewportSize({ width, height: 850 });
        await expect
          .poll(() =>
            modifyingCard.evaluate(
              (element) => element.scrollWidth - element.clientWidth,
            ),
          )
          .toBeLessThanOrEqual(3);
        await expect(modifyingCard.getByRole("status")).toBeVisible();
        await page.mouse.move(0, 0);
        await page.screenshot({
          path: `${evidence}/busy-${view}-${theme}-${width}.png`,
          fullPage: true,
          animations: "disabled",
        });
      }
    }
  }
  await page.setViewportSize({ width: 1120, height: 850 });
  for (const status of ["completed", "failed", "cancelled"]) {
    await setJobStatus("running");
    await expect(selectModifying).toBeDisabled();
    await setJobStatus(status);
    await expect(selectModifying).toBeEnabled();
    await expect(modifyingCard).not.toHaveAttribute("data-loader-modifying");
    await expect(modifyingCard.getByRole("status")).toHaveCount(0);
    expect(await modifyingCard.locator("button:disabled").count()).toBe(0);
    await selectModifying.click();
    await expect(selectModifying).toHaveAttribute("aria-pressed", "true");
  }
  await page.getByRole("button", { name: "管理 1.21.4", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await setJobStatus("running");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await setJobStatus("completed");
  await expect(selectModifying).toBeEnabled();
  await expect(modifyingCard).toHaveClass(/selected/);
  checks.push(
    "修改状态覆盖卡片及列表、两种主题三种宽度；完成失败取消均恢复操作，任务开始会关闭已有管理弹窗",
  );

  await open({ loaderCurrent: null });
  const saveCopy = page.getByRole("checkbox", {
    name: "另存为新实例",
    exact: true,
  });
  await expect(saveCopy).not.toBeChecked();
  await expect(saveCopy).toBeEnabled();
  await saveCopy.check();
  await expect(
    page.getByRole("textbox", { name: "新实例名称", exact: true }),
  ).toBeVisible();
  await saveCopy.uncheck();
  await expect(
    page.getByRole("textbox", { name: "新实例名称", exact: true }),
  ).toHaveCount(0);
  await choose("Fabric", "0.16.10");
  await apply().click();
  await downloadsVisible();
  expect((await startPayload()).newName).toBeNull();
  checks.push("可识别旧原版默认原位修改、另存可自由切换、点击即提交并跳转");

  await open({ loaderExternal: true });
  await expect(saveCopy).toBeChecked();
  await expect(saveCopy).toBeDisabled();
  await page
    .getByRole("textbox", { name: "新实例名称", exact: true })
    .fill(" ");
  await expect(apply()).toBeDisabled();
  await page
    .getByRole("textbox", { name: "新实例名称", exact: true })
    .fill("copied-instance");
  await apply().click();
  await downloadsVisible();
  expect((await startPayload()).newName).toBe("copied-instance");
  checks.push("自定义版本仍要求另存、空名称不可提交、另存提交后跳转下载中心");

  await open({ loaderError: "版本文件发生变化，请刷新" });
  await page
    .getByRole("button", { name: "取消选择 Fabric", exact: true })
    .click();
  await apply().click();
  await expect(page.getByRole("alert")).toContainText("版本文件发生变化");
  await expect(
    page.getByRole("heading", { name: "修改加载器", exact: true }),
  ).toBeVisible();
  await expect(apply()).toBeEnabled();
  await page.evaluate(() => (window.__pixelTest.loaderError = ""));
  await apply().click();
  await downloadsVisible();
  expect((await startPayload()).loader).toBeNull();
  checks.push("创建任务前校验失败保留表单、可重试、支持移除回原版");

  await open({ loaderJobError: "目标加载器版本当前不可用" });
  await choose("Fabric", "0.16.10");
  await apply().click();
  await downloadsVisible();
  await expect(page.locator(".job-card")).toContainText(
    "目标加载器版本当前不可用",
  );
  checks.push("任务内自动检查失败在下载中心显示");

  await open({ loaderStartDelay: 700 });
  await choose("Fabric", "0.16.10");
  await apply().click();
  await page.getByRole("button", { name: "开始游戏", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.__pixelTest.tasks.jobs.length))
    .toBe(1);
  await expect(
    page.getByRole("heading", { name: "开始游戏", exact: true }),
  ).toBeVisible();
  checks.push("提交期间主动离开页面，任务创建后不抢占当前页面");

  await open({ loaderPending: true });
  await expect(page.getByText(/修改中断，需要恢复/)).toBeVisible();
  await expect(apply()).toHaveCount(0);
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await confirm();
  await expect(
    page.getByText("已恢复修改前的加载器配置。", { exact: true }),
  ).toBeVisible();
  checks.push("中断阻止新修改、保留备份恢复确认与刷新");
  expect(errors).toEqual([]);
} finally {
  await page.screenshot({ path: `${evidence}/last-state.png`, fullPage: true });
  await writeFile(
    `${evidence}/last-state.txt`,
    await page.locator("body").innerText(),
  );
  await writeFile(
    `${evidence}/calls.json`,
    JSON.stringify(
      await page.evaluate(() => window.__pixelTest.loaderCalls),
      null,
      2,
    ),
  );
  await writeFile(
    `${evidence}/checks.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  await browser.close();
}
console.log(JSON.stringify({ checks, errors }, null, 2));
