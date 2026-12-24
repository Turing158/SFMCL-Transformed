import { chromium, expect } from "@playwright/test";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";

const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1220, height: 850 },
  });
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(pixelAppFixture, {
    components: true,
    persistJavaLists: true,
  });
  await page.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.windowCalls = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (
        command.endsWith("|start_dragging") ||
        command.endsWith("|toggle_maximize")
      ) {
        window.windowCalls.push(command);
        return;
      }
      if (args?.operation === "multiplayer.status") {
        return {
          state: "idle",
          members: [],
          componentReady: true,
          terracottaReady: true,
        };
      }
      return invoke(command, args);
    };
  });
  const go = async (name) => {
    await page
      .locator("#sidebar-navigation")
      .getByRole("button", { name, exact: true })
      .click();
    await page
      .locator(".page")
      .evaluate((el) =>
        Promise.allSettled(el.getAnimations().map((a) => a.finished)),
      );
  };
  const bar = page.locator(".topbar");
  const group = bar.getByRole("tablist");
  const main = page.locator("main.page");
  const toggle = page.getByRole("switch", {
    name: "标题栏标签页",
    exact: true,
  });
  const saved = () =>
    page.evaluate(() => window.__pixelTest.data.settings.titlebarTabs);
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 850 });
    await page
      .locator(".app")
      .evaluate((el) =>
        Promise.allSettled(el.getAnimations().map((a) => a.finished)),
      );
  };
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await go("设置");
  await expect(toggle).toBeChecked();
  // Sample the navigation frame before Playwright waits for layout stability.
  const navigateFrame = (name) =>
    page.evaluate(async (destination) => {
      const nav = document.querySelector("#sidebar-navigation");
      const button = [...nav.querySelectorAll("button")].find(
        (item) => item.getAttribute("aria-label") === destination,
      );
      button.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const strips = [...document.querySelectorAll(".topbar-tab-strip")];
      return strips.map((strip) => {
        const animation = strip
          .getAnimations()
          .find((item) => item.id.startsWith("sfmcl-t-titlebar-tabs-"));
        if (!animation) return { name: "static", inert: strip.inert };
        const duration = animation.effect.getTiming().duration;
        animation.pause();
        animation.currentTime = duration / 2;
        const style = getComputedStyle(strip);
        const frame = {
          name: animation.id,
          duration,
          inert: strip.inert,
          pointer: style.pointerEvents,
          opacity: Number(style.opacity),
          y: new DOMMatrixReadOnly(style.transform).m42,
        };
        animation.play();
        return frame;
      });
    }, name);
  const settle = async () => {
    await expect
      .poll(() =>
        bar.evaluate(
          (el) =>
            el.querySelectorAll(".topbar-tab-strip[inert]").length +
            el
              .getAnimations({ subtree: true })
              .filter((a) => a.id.startsWith("sfmcl-t-titlebar-tabs-")).length,
        ),
      )
      .toBe(0);
  };
  const checkMotion = async (scale) => {
    const leaving = await navigateFrame("开始游戏");
    const expected = (entering) => ({
      name: entering ? "sfmcl-t-titlebar-tabs-in" : "sfmcl-t-titlebar-tabs-out",
      duration: (entering ? 220 : 140) * scale,
      inert: !entering,
    });
    if (scale) {
      expect(leaving).toMatchObject([{ ...expected(false), pointer: "none" }]);
      expect(leaving[0].y).toBeLessThan(0);
    } else expect(leaving).toEqual([]);
    await settle();
    await expect(bar.locator(".topbar-tab-strip")).toHaveCount(0);
    const entering = await navigateFrame("联机");
    if (scale) {
      expect(entering).toMatchObject([expected(true)]);
      expect(entering[0].y).toBeGreaterThan(0);
      for (const frame of [...leaving, ...entering]) {
        expect(frame.opacity).toBeGreaterThan(0);
        expect(frame.opacity).toBeLessThan(1);
      }
    } else expect(entering).toEqual([{ name: "static", inert: false }]);
    await settle();
    const swap = await navigateFrame("设置");
    if (scale) {
      expect(swap).toHaveLength(2);
      expect(swap).toEqual(
        expect.arrayContaining([
          expect.objectContaining(expected(true)),
          expect.objectContaining(expected(false)),
        ]),
      );
    } else expect(swap).toEqual([{ name: "static", inert: false }]);
    await expect(group).toHaveAccessibleName("设置分类");
    await settle();
    return entering[0].y;
  };
  const chooseMotion = async (label, effective) => {
    await page
      .getByRole("group", { name: "界面动画" })
      .getByText(label, { exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute(
      "data-interface-motion",
      effective,
    );
  };
  // A narrow titlebar offsets the live strip to leave room for window controls.
  // Check the outgoing node both before and immediately after animation cleanup.
  for (const width of [530, 1220]) {
    await resize(width);
    await settle();
    await expect(group).toBeVisible();
    const exit = await page.evaluate(async () => {
      const strip = document.querySelector(".topbar-tab-strip:not([inert])");
      const left = strip.getBoundingClientRect().left;
      document
        .querySelector('#sidebar-navigation [aria-label="开始游戏"]')
        .click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const animation = strip
        .getAnimations()
        .find((a) => a.id === "sfmcl-t-titlebar-tabs-out");
      if (!animation) throw new Error("Missing titlebar exit");
      const shift = strip.getBoundingClientRect().left - left;
      animation.finish();
      await animation.finished;
      return {
        shift,
        opacity: strip.isConnected
          ? Number(getComputedStyle(strip).opacity)
          : 0,
      };
    });
    expect(Math.abs(exit.shift)).toBeLessThan(1);
    expect(exit.opacity).toBe(0);
    await settle();
    await go("设置");
  }
  // Observe actual layout as well as opacity. The content below must move
  // with the row, and the outgoing tabs must never capture focus.
  const checkLayout = async (opening, scale) => {
    const result = await toggle.evaluate(async (control) => {
      const region = document.querySelector(".page .page-tabs-region");
      const panel = document.getElementById("settings-panel");
      const read = () => ({
        height: region.getBoundingClientRect().height,
        top: panel.getBoundingClientRect().top,
        opacity: Number(getComputedStyle(region).opacity),
      });
      const before = read();
      control.click();
      await new Promise((r) => requestAnimationFrame(r));
      const animations = region.getAnimations();
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration / 2;
      }
      const during = read();
      const durations = animations.map((a) => a.effect.getTiming().duration);
      const tabbable = document.querySelectorAll(
        '[role="tablist"][aria-label="设置分类"]:not([inert] *)',
      ).length;
      const ids = document.querySelectorAll("#settings-tab-launcher").length;
      const inert = region.inert;
      for (const a of animations) a.finish();
      await new Promise((r) => requestAnimationFrame(r));
      return { before, during, after: read(), durations, tabbable, ids, inert };
    });
    const { before, during, after, durations } = result;
    expect(result.tabbable).toBe(1);
    expect(result.ids).toBe(1);
    expect(result.inert).toBe(!opening);
    expect(opening ? before.height : after.height).toBe(0);
    expect(opening ? after.height : before.height).toBeGreaterThan(40);
    expect(after.top - before.top).toBeCloseTo(after.height - before.height, 0);
    if (scale) {
      expect(durations).toContain(260 * scale);
      expect(during.height).toBeGreaterThan(0);
      expect(during.height).toBeLessThan(Math.max(before.height, after.height));
      expect(during.opacity).toBeGreaterThan(0);
      expect(during.opacity).toBeLessThan(1);
    } else {
      expect(durations).toHaveLength(0);
      expect(during).toEqual(after);
    }
    await settle();
    await expect(main.locator(".settings-tabs")).toHaveCount(opening ? 1 : 0);
    await expect(group).toHaveCount(opening ? 0 : 1);
  };
  for (const [label, effective, scale] of [
    ["开启", "on", 1],
    ["减弱", "reduced", 0.6],
    ["关闭", "off", 0],
    ["跟随系统", "off", 0],
  ]) {
    if (label === "跟随系统")
      await page.emulateMedia({ reducedMotion: "reduce" });
    await chooseMotion(label, effective);
    await checkLayout(true, scale);
    await checkLayout(false, scale);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await chooseMotion("开启", "on");
  await toggle.evaluate(async (control) => {
    for (let i = 0; i < 4; i++) {
      control.click();
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  await settle();
  await expect(main.locator(".settings-tabs")).toHaveCount(0);
  await expect(group).toHaveAccessibleName("设置分类");
  console.log("页内标签栏展开、收起、快速反转和四档动画通过");
  const fullTravel = await checkMotion(1);
  await chooseMotion("减弱", "reduced");
  const reducedTravel = await checkMotion(0.6);
  expect(reducedTravel / fullTravel).toBeCloseTo(0.45);
  await chooseMotion("关闭", "off");
  await checkMotion(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await chooseMotion("跟随系统", "off");
  await checkMotion(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.locator("html")).toHaveAttribute(
    "data-interface-motion",
    "on",
  );
  await checkMotion(1);
  await chooseMotion("开启", "on");
  await navigateFrame("联机");
  await navigateFrame("设置");
  await navigateFrame("开始游戏");
  await settle();
  await expect(bar.locator(".topbar-tab-strip")).toHaveCount(0);
  await go("设置");
  console.log("标题栏标签进出、直接切换、快速切页与四档界面动画通过");

  for (const [name, label] of [
    ["设置", "设置分类"],
    ["联机", "联机服务"],
  ]) {
    if (name === "联机") await go(name);
    await expect(group).toHaveAccessibleName(label);
    const tabs = page.getByRole("tablist", { name: label });
    for (const width of [1440, 851, 768, 540, 490, 460, 375, 1220]) {
      await resize(width);
      await expect(tabs).toHaveCount(1);
      if (width === 375)
        await expect(main.getByRole("tablist", { name: label })).toBeVisible();
      if (width >= 768) await expect(group).toHaveAccessibleName(label);
      const bounds = await bar.evaluate((b) => {
        const rect = (s) => b.querySelector(s)?.getBoundingClientRect();
        const x = b.getBoundingClientRect();
        const t = rect("[role=tablist]");
        const c = rect(".window-controls");
        const l = rect(".topbar-breadcrumb");
        return {
          fits:
            b.scrollWidth <= b.clientWidth + 1 &&
            c.right <= x.right + 1 &&
            (!t || (l.right <= t.left && c.left >= t.right + 15)),
          offset: t
            ? Math.round(t.x + t.width / 2 - (x.x + x.width / 2))
            : null,
        };
      });
      expect(bounds.fits, name + " at " + width).toBe(true);
      if (width >= 768) expect(Math.abs(bounds.offset ?? 900)).toBeLessThan(2);
    }
    const other = group.getByRole("tab").nth(1);
    const first = group.getByRole("tab").first();
    await expect(other).toBeEnabled();
    await page.mouse.move(0, 0);
    const initial = await other.evaluate((el) => getComputedStyle(el).color);
    await other.hover();
    await expect(other).toHaveCSS("color", "rgb(255, 255, 255)");
    expect(initial).not.toBe("rgb(255, 255, 255)");
    await expect(other).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(other).toHaveCSS("transform", "none");
    await expect(other).toHaveCSS("transition-property", "color");
    const line = (tab) =>
      tab.evaluate((el) => {
        const style = getComputedStyle(el, "::after");
        return [
          new DOMMatrixReadOnly(style.transform).a,
          Number(style.opacity),
          style.transitionDuration,
        ];
      });
    await other.click();
    await expect.poll(() => line(other)).toEqual([1, 1, "0.24s, 0.18s"]);
    await expect.poll(() => line(first)).toEqual([0, 0, "0.24s, 0.18s"]);
    await other.focus();
    await page.keyboard.press("Home");
    await expect(first).toBeFocused();
    await first.dblclick();
    expect(await page.evaluate(() => window.windowCalls)).toEqual([]);
    await bar.locator(".topbar-drag-space").dblclick();
    expect(await page.evaluate(() => window.windowCalls.length)).toBe(2);
    await page.evaluate(() => {
      window.windowCalls = [];
    });
    if (name === "设置") {
      await first.focus();
      await page.keyboard.press("Tab");
      await expect(
        main.getByRole("tabpanel", { name: "启动器设置" }),
      ).toBeFocused();
      await main.evaluate((m) => {
        m.scrollTop = m.scrollHeight;
      });
      await other.click();
      await expect.poll(() => main.evaluate((m) => m.scrollTop)).toBe(0);
      await first.click();
    } else {
      await expect(
        main.getByRole("tablist", { name: "联机方式" }),
      ).toBeVisible();
      await other.click();
    }
    console.log(name, "layout and interactions passed");
  }
  await go("设置");
  await toggle.click();
  await expect(main.getByRole("tablist", { name: "设置分类" })).toBeVisible();
  await expect.poll(saved).toBe(false);
  await go("联机");
  await expect(main.locator(".multiplayer-service-tabs")).toBeVisible();
  await expect(main.getByRole("tab", { name: "SFMCL联机" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await go("设置");
  await toggle.click();
  await expect.poll(saved).toBe(true);
  await go("联机");
  await expect(group).toHaveAccessibleName("联机服务");
  await expect(group.getByRole("tab", { name: "SFMCL联机" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await go("开始游戏");
  await expect(group).toHaveCount(0);
  await go("设置");
  await toggle.click();
  await expect.poll(saved).toBe(false);
  await page.reload();
  await go("设置");
  await expect(toggle).not.toBeChecked();
  await expect(main.getByRole("tablist", { name: "设置分类" })).toBeVisible();
  await go("联机");
  await expect(main.getByRole("tablist", { name: "联机服务" })).toBeVisible();
  await expect(group).toHaveCount(0);
  expect(errors).toEqual([]);
  console.log("titlebar layout preference and page retention passed");
} finally {
  await browser.close();
}
