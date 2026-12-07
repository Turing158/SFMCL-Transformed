import { chromium, expect } from "@playwright/test";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { playersFixture } from "./fixtures/players.mjs";
import { openPlayerLogin } from "./lib/player-login.mjs";

function motionFixture() {
  const { settings } = window.__pixelTest.data;
  window.__pixelTest.delays["players.login"] = 100;
  if (settings.interfaceMotion) window.__SFMCL_T_APPEARANCE__ = { ...settings };
  let releaseManifest;
  window.releaseMotionTestManifest = () => releaseManifest?.();
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (command, args) => {
    if (args?.operation === "manifest")
      await new Promise((resolve) => {
        releaseManifest = resolve;
      });
    return invoke(command, args);
  };
  window.motionTimings = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const motion = animate.call(this, frames, options);
    if (options?.id) {
      const frames = motion.effect.getKeyframes();
      window.motionTimings.push({
        id: options.id,
        duration: motion.effect.getTiming().duration,
        moving: frames.some((frame) => "transform" in frame),
        fading: frames[0]?.opacity !== frames.at(-1)?.opacity,
      });
    }
    return motion;
  };
}

const browser = await chromium.launch(
  process.platform === "win32" ? { channel: "msedge" } : {},
);
try {
  const page = await browser.newPage({
    viewport: { width: 850, height: 660 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript({
    content: `(${pixelAppFixture})({components:true,persistJavaLists:true});(${playersFixture})();(${motionFixture})();`,
  });
  const root = page.locator("html");
  const navigate = (name) =>
    page
      .getByRole("navigation", { name: "主导航" })
      .getByRole("button", { name, exact: true })
      .click();
  const settings = page.getByRole("group", { name: "界面动画" });
  const slider = settings.locator(".interface-motion-indicator");
  const choose = (text) => settings.getByText(text, { exact: true }).click();
  const saved = (value) =>
    expect
      .poll(() =>
        page.evaluate(() => window.__pixelTest.data.settings.interfaceMotion),
      )
      .toBe(value);
  const aligned = () =>
    expect
      .poll(() =>
        slider.evaluate((element) => {
          const selected = element.parentElement
            .querySelector("label:has(input:checked)")
            .getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          return Math.max(
            Math.abs(rect.x - selected.x),
            Math.abs(rect.width - selected.width),
          );
        }),
      )
      .toBeLessThan(1);
  const duration = (locator) =>
    locator.evaluate((element) =>
      parseFloat(getComputedStyle(element).transitionDuration),
    );
  const palette = page.getByRole("combobox", { name: "主题配色" });
  const recentMotions = (id, count) =>
    page
      .evaluate(
        (id) => window.motionTimings.filter((motion) => motion.id === id),
        id,
      )
      .then((motions) => motions.slice(-count));
  const paletteMotion = async () => {
    await palette.click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await expect(page.locator(".pixel-select-popup")).toHaveCSS("opacity", "1");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    return recentMotions("sfmcl-t-select-popup", 2);
  };
  const playing = (locator, name, duration) =>
    expect
      .poll(() =>
        locator.evaluate(
          async (element, { name, duration }) => {
            const animation = element
              .getAnimations()
              .find((item) => item.animationName === name);
            if (
              animation?.playState !== "running" ||
              animation.effect.getTiming().duration !== duration
            )
              return false;
            const time = animation.currentTime;
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            return animation.currentTime > time;
          },
          { name, duration },
        ),
      )
      .toBe(true);
  const spinner = page.locator(".loading-state-spinner").first();
  const verifyLoading = async () => {
    await navigate("资源中心");
    await expect(spinner).toBeVisible();
    await playing(spinner, "loading-state-spin", 900);
    expect(
      await page.evaluate(() =>
        window.motionTimings.some(
          ({ id, duration }) =>
            id === "sfmcl-t-loading-icon-in" && duration === 240,
        ),
      ),
    ).toBe(true);
    await page.evaluate(() => window.releaseMotionTestManifest());
  };
  const verifyDownload = async () => {
    await page.getByRole("button", { name: /^下载中心：/ }).click();
    const mine = page.locator('.download-mining[data-state="running"]');
    await expect(mine).toBeVisible();
    const pick = mine.locator(".download-mine-pick");
    const pickPose = () => pick.evaluate((element) => element.style.transform);
    const firstPose = await pickPose();
    await expect.poll(pickPose).not.toBe(firstPose);
    const progress = page
      .locator(".download-card .progress.running > span")
      .first();
    await expect(progress).toHaveCSS("transition-duration", "0.2s");
  };
  const verifyWaiting = async () => {
    await page.locator(".sidebar .profile-button").click();
    await openPlayerLogin(page, "microsoft");
    await expect(page.locator(".players-page")).toHaveAttribute(
      "data-login-state",
      "waiting",
    );
    const scene = page.locator(
      '.players-auth-stage[data-provider="microsoft"]',
    );
    await expect(scene).toBeVisible();
    await playing(
      scene.locator(".players-auth-orbit"),
      "players-provider-orbit",
      26000,
    );
    await playing(
      scene.locator(".players-auth-logo"),
      "players-provider-float",
      3500,
    );
    expect(await recentMotions("sfmcl-t-player-login-stage", 1)).toMatchObject([
      { duration: 280, moving: true, fading: true },
    ]);
  };

  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await expect(page.locator("#startup-screen")).toHaveCount(0, {
    timeout: 15_000,
  });
  await navigate("设置");
  expect(await settings.locator("label").allTextContents()).toEqual([
    "跟随系统",
    "减弱",
    "开启",
    "关闭",
  ]);
  await expect(settings.getByRole("radio", { name: "开启" })).toBeChecked();
  await expect(root).toHaveAttribute("data-interface-motion", "on");
  expect(await duration(slider)).toBe(0.24);
  await aligned();
  await expect(settings.locator("label svg")).toHaveCount(0);
  expect(await paletteMotion()).toMatchObject([
    { duration: 220, moving: true, fading: true },
    { duration: 160, moving: true, fading: true },
  ]);

  await choose("跟随系统");
  await expect(root).toHaveAttribute("data-interface-motion", "off");
  expect(await duration(slider)).toBe(0);
  await aligned();
  await saved("system");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(root).toHaveAttribute("data-interface-motion", "on");
  await settings.getByRole("radio", { name: "跟随系统" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(settings.getByRole("radio", { name: "减弱" })).toBeChecked();
  await expect(root).toHaveAttribute("data-interface-motion", "reduced");
  expect(await duration(slider)).toBeCloseTo(0.144);
  await aligned();
  expect(await paletteMotion()).toMatchObject([
    { duration: 132, moving: false, fading: true },
    { duration: 96, moving: false, fading: true },
  ]);
  await saved("reduced");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(root).toHaveAttribute("data-interface-motion", "reduced");
  await expect(page.locator("#startup-screen")).toHaveCount(0, {
    timeout: 15_000,
  });
  if (!(await settings.isVisible())) await navigate("设置");
  await expect(settings.getByRole("radio", { name: "减弱" })).toBeChecked();
  await verifyLoading();
  expect(await recentMotions("sfmcl-t-navigation-content", 1)).toMatchObject([
    { duration: 156, moving: false, fading: true },
  ]);
  await verifyDownload();
  await page
    .locator(".download-card")
    .first()
    .getByRole("button", { name: "查看文件" })
    .click();
  const dialog = page.getByRole("dialog", { name: "文件下载详情" });
  await expect(dialog).toHaveCSS("opacity", "1");
  expect(await recentMotions("sfmcl-t-modal-enter", 1)).toMatchObject([
    { duration: 132, moving: false, fading: true },
  ]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await recentMotions("sfmcl-t-modal-exit", 1)).toMatchObject([
    { duration: 108, moving: false, fading: true },
  ]);
  await verifyWaiting();
  await navigate("设置");
  await settings.getByRole("radio", { name: "减弱" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(settings.getByRole("radio", { name: "开启" })).toBeChecked();
  await expect(root).toHaveAttribute("data-interface-motion", "on");
  await aligned();

  await choose("关闭");
  await expect(root).toHaveAttribute("data-interface-motion", "off");
  expect(await duration(slider)).toBe(0);
  await aligned();
  await saved("off");
  expect((await paletteMotion()).map(({ duration }) => duration)).toEqual([
    0, 0,
  ]);

  await page.reload();
  await expect(root).toHaveAttribute("data-interface-motion", "off");
  await expect(page.locator("#startup-screen")).toHaveCount(0, {
    timeout: 15_000,
  });
  if (!(await settings.isVisible())) await navigate("设置");
  await expect(settings.getByRole("radio", { name: "关闭" })).toBeChecked();
  await verifyLoading();
  await verifyDownload();
  await verifyWaiting();
  expect(errors).toEqual([]);
  console.log("界面动画四档、减弱淡入淡出、登录等待、加载和下载动效通过");
} finally {
  await browser.close();
}
