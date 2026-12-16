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
      const duration = motion.effect.getTiming().duration;
      let samples;
      if (
        duration > 0 &&
        (options.id.startsWith("sfmcl-t-navigation-") ||
          options.id === "sfmcl-t-resource-tab")
      ) {
        motion.pause();
        samples = [0, 0.5, 0.999].map((fraction) => {
          motion.currentTime = duration * fraction;
          const style = getComputedStyle(this);
          return {
            x: new DOMMatrixReadOnly(style.transform).m41,
            opacity: Number(style.opacity),
          };
        });
        motion.currentTime = 0;
        motion.play();
      }
      window.motionTimings.push({
        id: options.id,
        duration,
        moving: frames.some((frame) => "transform" in frame),
        fading: frames[0]?.opacity !== frames.at(-1)?.opacity,
        samples,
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
  const slider = settings.locator(".settings-indicator");
  const themeModes = page.getByRole("group", { name: "明暗模式", exact: true });
  const bgSegments = page
    .getByRole("region", { name: "背景", exact: true })
    .getByRole("radiogroup", { name: "背景", exact: true });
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
  const segmentState = (locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      const before = getComputedStyle(element, "::before");
      const after = getComputedStyle(element, "::after");
      const span = element.querySelector("span");
      const parentRect = element.parentElement.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const props = style.transitionProperty
        .split(",")
        .map((prop) => prop.trim());
      const durations = style.transitionDuration
        .split(",")
        .map((value) => parseFloat(value));
      const colorIndex = props.indexOf("color");
      return {
        color: style.color,
        beforeBg: before.backgroundColor,
        afterBg: after.backgroundColor,
        beforeDuration: parseFloat(before.transitionDuration),
        afterDuration: parseFloat(after.transitionDuration),
        colorDuration:
          durations[colorIndex >= 0 ? colorIndex : 0] ?? durations[0],
        transform: style.transform,
        spanTransform: span ? getComputedStyle(span).transform : "none",
        offsetX: rect.x - parentRect.x,
        offsetY: rect.y - parentRect.y,
        width: rect.width,
        height: rect.height,
      };
    });
  const verifySegmentHover = async (expectedDuration) => {
    const groups = [
      {
        active: themeModes
          .locator('.theme-option[aria-pressed="true"]')
          .first(),
        inactive: themeModes
          .locator('.theme-option:not([aria-pressed="true"])')
          .first(),
      },
      {
        active: settings.locator("label:has(input:checked)").first(),
        inactive: settings.locator("label:not(:has(input:checked))").first(),
      },
      {
        active: bgSegments.locator("label:has(input:checked)").first(),
        inactive: bgSegments.locator("label:not(:has(input:checked))").first(),
      },
    ];
    for (const { active, inactive } of groups) {
      await page.mouse.move(0, 0);
      await expect
        .poll(async () => {
          const state = await segmentState(inactive);
          return state.beforeBg === state.afterBg;
        })
        .toBe(true);
      const restInactive = await segmentState(inactive);
      expect(restInactive.beforeDuration).toBeCloseTo(expectedDuration, 3);
      expect(restInactive.afterDuration).toBeCloseTo(expectedDuration, 3);
      expect(restInactive.colorDuration).toBeCloseTo(expectedDuration, 3);
      await inactive.hover();
      await expect
        .poll(async () => {
          const state = await segmentState(inactive);
          return (
            state.color !== restInactive.color &&
            state.beforeBg !== restInactive.beforeBg &&
            state.afterBg !== restInactive.afterBg
          );
        })
        .toBe(true);
      const hoveredInactive = await segmentState(inactive);
      expect(hoveredInactive.transform).toBe("none");
      expect(hoveredInactive.spanTransform).toBe("none");
      expect(
        Math.abs(hoveredInactive.offsetX - restInactive.offsetX),
      ).toBeLessThan(0.5);
      expect(
        Math.abs(hoveredInactive.offsetY - restInactive.offsetY),
      ).toBeLessThan(0.5);
      expect(
        Math.abs(hoveredInactive.width - restInactive.width),
      ).toBeLessThan(0.5);
      expect(
        Math.abs(hoveredInactive.height - restInactive.height),
      ).toBeLessThan(0.5);

      await page.mouse.move(0, 0);
      await expect
        .poll(async () => {
          const state = await segmentState(active);
          return state.beforeBg === state.afterBg;
        })
        .toBe(true);
      const restActive = await segmentState(active);
      await active.hover();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const hoveredActive = await segmentState(active);
      expect(hoveredActive.color).toBe(restActive.color);
      expect(hoveredActive.beforeBg).toBe(restActive.beforeBg);
      expect(hoveredActive.afterBg).toBe(restActive.afterBg);
      expect(hoveredActive.transform).toBe("none");
      expect(hoveredActive.spanTransform).toBe("none");
      expect(
        Math.abs(hoveredActive.offsetX - restActive.offsetX),
      ).toBeLessThan(0.5);
      expect(
        Math.abs(hoveredActive.offsetY - restActive.offsetY),
      ).toBeLessThan(0.5);
    }
    await page.mouse.move(0, 0);
  };
  const previewMode = page.getByRole("combobox", {
    name: "默认预览方式",
    exact: true,
  });
  const recentMotions = (id, count) =>
    page
      .evaluate(
        (id) => window.motionTimings.filter((motion) => motion.id === id),
        id,
      )
      .then((motions) => motions.slice(-count));
  const verifySwitch = async (id, duration, distance, opacity) => {
    const [motion] = await recentMotions(id, 1);
    expect(motion).toMatchObject({ duration, moving: true, fading: true });
    const [start, middle, end] = motion.samples;
    expect(start.x).toBeCloseTo(distance);
    expect(start.opacity).toBeCloseTo(opacity);
    expect(middle.x * Math.sign(distance)).toBeGreaterThan(0);
    expect(Math.abs(middle.x)).toBeLessThan(Math.abs(start.x));
    expect(middle.opacity).toBeGreaterThan(start.opacity);
    expect(middle.opacity).toBeLessThan(1);
    expect(end.x).toBeCloseTo(0);
    expect(end.opacity).toBeCloseTo(1);
  };
  const selectMotion = async () => {
    await previewMode.click();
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
  await verifySwitch("sfmcl-t-navigation-content", 260, 24, 0.2);
  await verifySwitch("sfmcl-t-navigation-path", 260, 10, 0.4);
  expect(await duration(slider)).toBe(0.24);
  await aligned();
  await verifySegmentHover(0.18);
  await expect(settings.locator("label svg")).toHaveCount(0);
  expect(await selectMotion()).toMatchObject([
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
  await verifySegmentHover(0.108);
  expect(await selectMotion()).toMatchObject([
    { duration: 132, moving: false, fading: true },
    { duration: 96, moving: false, fading: true },
  ]);
  await saved("reduced");
  const settingsTab = (name) =>
    page
      .getByRole("tablist", { name: "设置分类" })
      .getByRole("tab", { name, exact: true });
  await settingsTab("全局设置").click();
  await verifySwitch("sfmcl-t-resource-tab", 144, 7.2, 0.15);
  await settingsTab("启动器设置").click();
  await verifySwitch("sfmcl-t-resource-tab", 144, -7.2, 0.15);
  await expect(page.getByRole("tabpanel")).toHaveCSS("transform", "none");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(root).toHaveAttribute("data-interface-motion", "reduced");
  await expect(page.locator("#startup-screen")).toHaveCount(0, {
    timeout: 15_000,
  });
  if (!(await settings.isVisible())) await navigate("设置");
  await expect(settings.getByRole("radio", { name: "减弱" })).toBeChecked();
  await verifyLoading();
  await verifySwitch("sfmcl-t-navigation-content", 156, 10.8, 0.2);
  await verifySwitch("sfmcl-t-navigation-path", 156, 4.5, 0.4);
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
  await page
    .getByRole("navigation", { name: "页面路径" })
    .getByRole("button", { name: "返回上一级", exact: true })
    .click();
  await verifySwitch("sfmcl-t-navigation-content", 156, -10.8, 0.2);
  await verifySwitch("sfmcl-t-navigation-path", 156, -4.5, 0.4);
  await expect(page.locator(".page")).toHaveCSS("transform", "none");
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
  await verifySegmentHover(0);
  await saved("off");
  expect((await selectMotion()).map(({ duration }) => duration)).toEqual([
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
  console.log(
    "界面动画四档、减弱模式页面与标签双向滑动淡入、登录等待、加载和下载动效通过",
  );
} finally {
  await browser.close();
}
