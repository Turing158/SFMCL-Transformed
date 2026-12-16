import { expect } from "@playwright/test";
import { launchUiBrowser } from "./lib/ui-browser.mjs";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { playersFixture } from "./fixtures/players.mjs";

const url = process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/";
const browser = await launchUiBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(10000);

await page.addInitScript({
  content: `(${pixelAppFixture.toString()})(); (${playersFixture.toString()})();
    window.__pixelTest.data.players = [
      { uuid: "steve", name: "Steve", online: false, skin: "", slim: false },
      { uuid: "builder", name: "Builder_07", online: false, skin: "", slim: false },
      { uuid: "alex", name: "Alex", online: true, skin: "", slim: true },
      {
        uuid: "ygg-littleskin",
        name: "StarWalker",
        online: true,
        skin: "",
        slim: false,
        yggdrasil: {
          server: "https://littleskin.cn/api/yggdrasil/",
          serverName: "LittleSkin",
          homepage: "https://littleskin.cn/",
          profileId: "ls-1",
        },
      },
      {
        uuid: "ygg-long",
        name: "AstralKnight",
        online: true,
        skin: "",
        slim: true,
        yggdrasil: {
          server: "https://skin.prinzeugen.net/api/yggdrasil/",
          serverName: "Blessing Skin Auth",
          homepage: "https://skin.prinzeugen.net/",
          profileId: "bs-1",
        },
      },
    ];
    window.__pixelTest.data.settings.activePlayer = "steve";
    window.__pixelTest.data.settings.interfaceMotion = "on";
    window.__identityMotions = [];
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const anim = origAnimate.call(this, frames, options);
      if (
        options?.id &&
        (options.id.startsWith("sfmcl-t-player-kind-") ||
          options.id.startsWith("sfmcl-t-player-action"))
      ) {
        window.__identityMotions.push({
          id: options.id,
          duration: anim.effect.getTiming().duration,
        });
      }
      return anim;
    };
  `,
});

const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const ui = page.locator(".players-page");
const select = (name) =>
  ui.getByRole("button", { name: `选择角色 ${name}`, exact: true });
const clearMotions = () =>
  page.evaluate(() => {
    window.__identityMotions.length = 0;
  });
const getMotions = () => page.evaluate(() => [...window.__identityMotions]);
const ghosts = ui.locator(
  ".players-kind-outgoing, .players-actions-outgoing, .players-action-item-outgoing",
);

try {
  await page.goto(url);
  await page.locator(".sidebar .profile-button").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Steve");
  await clearMotions();

  // 1. Offline -> Offline (same kind, same actions) => NO identity animation
  await select("Builder_07").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Builder_07");
  await page.waitForTimeout(320);
  expect(await getMotions()).toEqual([]);
  console.log("PASS 1: Offline -> Offline triggers no identity animation");

  // 2. Offline -> Microsoft => kind swaps, cape enters, rename moves
  await clearMotions();
  await select("Alex").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Alex");
  await page.waitForTimeout(320);
  const offToMs = await getMotions();
  expect(offToMs.map((m) => m.id).sort()).toEqual([
    "sfmcl-t-player-action-in-cape",
    "sfmcl-t-player-action-move-rename",
    "sfmcl-t-player-kind-in",
    "sfmcl-t-player-kind-out",
  ]);
  for (const m of offToMs) expect(m.duration).toBe(260);
  await expect(ghosts).toHaveCount(0);
  console.log(
    "PASS 2: Offline -> Microsoft animates badge, cape enter, rename move & cleans ghosts",
  );

  // 3. Microsoft -> Offline => kind swaps, cape exits, rename moves back
  await clearMotions();
  await select("Steve").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Steve");
  await page.waitForTimeout(320);
  const msToOff = await getMotions();
  expect(msToOff.map((m) => m.id).sort()).toEqual([
    "sfmcl-t-player-action-move-rename",
    "sfmcl-t-player-action-out-cape",
    "sfmcl-t-player-kind-in",
    "sfmcl-t-player-kind-out",
  ]);
  await expect(ghosts).toHaveCount(0);
  console.log(
    "PASS 3: Microsoft -> Offline animates badge, cape exit, rename move & cleans ghosts",
  );

  // 4. Offline -> Yggdrasil => kind swaps, actions row swaps to yggdrasil manage
  await clearMotions();
  await select("StarWalker").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("StarWalker");
  await page.waitForTimeout(320);
  const offToYgg = await getMotions();
  const offToYggIds = offToYgg.map((m) => m.id);
  expect(offToYggIds).toContain("sfmcl-t-player-kind-out");
  expect(offToYggIds).toContain("sfmcl-t-player-kind-in");
  expect(offToYggIds).toContain("sfmcl-t-player-actions-out");
  expect(offToYggIds).toContain("sfmcl-t-player-actions-in");
  await expect(ghosts).toHaveCount(0);
  console.log("PASS 4: Offline -> Yggdrasil animates badge & actions swap");

  // 5. Yggdrasil A -> Yggdrasil B (different server label) => only kind animates
  await clearMotions();
  await select("AstralKnight").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("AstralKnight");
  await page.waitForTimeout(320);
  const yggToYgg = await getMotions();
  expect(yggToYgg.map((m) => m.id).sort()).toEqual([
    "sfmcl-t-player-kind-in",
    "sfmcl-t-player-kind-out",
  ]);
  console.log("PASS 5: Yggdrasil A -> Yggdrasil B animates badge only");

  // 6. Reduced motion mode => durations scaled by 0.6 (156ms)
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await page
    .getByRole("group", { name: "界面动画" })
    .getByText("减弱", { exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-interface-motion",
    "reduced",
  );
  await page.locator(".sidebar .profile-button").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("AstralKnight");
  await clearMotions();
  await select("Alex").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Alex");
  await page.waitForTimeout(260);
  const reducedMotions = await getMotions();
  expect(reducedMotions.length).toBeGreaterThanOrEqual(4);
  for (const m of reducedMotions) expect(m.duration).toBeCloseTo(156, 1);
  console.log("PASS 6: Reduced motion scales durations to 156ms");

  // 7. Off motion mode => ZERO animations, ZERO ghosts
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "设置", exact: true })
    .click();
  await page
    .getByRole("group", { name: "界面动画" })
    .getByText("关闭", { exact: true })
    .click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-interface-motion",
    "off",
  );
  await page.locator(".sidebar .profile-button").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Alex");
  await clearMotions();
  await select("Steve").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Steve");
  await select("StarWalker").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("StarWalker");
  await page.waitForTimeout(100);
  expect(await getMotions()).toEqual([]);
  await expect(ghosts).toHaveCount(0);
  console.log("PASS 7: Motion off disables all identity animations cleanly");

  expect(errors).toEqual([]);
} finally {
  await browser.close();
}
