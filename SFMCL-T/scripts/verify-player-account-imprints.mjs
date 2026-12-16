import { expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { launchUiBrowser } from "./lib/ui-browser.mjs";
import { runtimePath } from "./lib/paths.mjs";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { playersFixture } from "./fixtures/players.mjs";

const url = process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/";
const evidence = runtimePath("player-account-imprints");
await mkdir(evidence, { recursive: true });

const browser = await launchUiBrowser();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(10000);
await page.addInitScript({
  content: `(${pixelAppFixture.toString()})(); (${playersFixture.toString()})();
    window.__pixelTest.data.players = [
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
      { uuid: "steve", name: "Steve", online: false, skin: "", slim: false },
      { uuid: "builder", name: "Builder_07", online: false, skin: "", slim: false },
    ];
    window.__pixelTest.data.settings.activePlayer = "alex";
  `,
});

const errors = [];
const checks = [];
page.on("pageerror", (error) => errors.push(error.message));
const ui = page.locator(".players-page");

try {
  await page.goto(url);
  await page.locator(".sidebar .profile-button").click();
  await expect(ui.locator(".players-identity h2")).toHaveText("Alex");
  await page.evaluate(() => document.fonts.ready);

  // Verify unified card surfaces with distinct Minecraft-themed nameplates
  const msCard = ui.locator('.players-card[data-player-key="alex"]');
  const yggCard = ui.locator('.players-card[data-player-key="ygg-littleskin"]');
  const yggLongCard = ui.locator('.players-card[data-player-key="ygg-long"]');
  const offCard = ui.locator('.players-card[data-player-key="steve"]');

  await expect(msCard).toHaveAttribute("data-account-kind", "microsoft");
  await expect(yggCard).toHaveAttribute("data-account-kind", "yggdrasil");
  await expect(yggLongCard).toHaveAttribute("data-account-kind", "yggdrasil");
  await expect(offCard).toHaveAttribute("data-account-kind", "offline");

  await expect(ui.locator(".players-card-imprint")).toHaveCount(0);
  await expect(ui.locator(".players-plate-rivet")).toHaveCount(0);

  await expect(
    msCard.locator('.players-account-badge[data-account-kind="microsoft"]'),
  ).toContainText("Microsoft");
  await expect(
    yggCard.locator('.players-account-badge[data-account-kind="yggdrasil"]'),
  ).toContainText("LittleSkin");
  await expect(
    yggLongCard.locator('.players-account-badge[data-account-kind="yggdrasil"]'),
  ).toHaveAttribute("data-tooltip", "Blessing Skin Auth");
  await expect(
    offCard.locator('.players-account-badge[data-account-kind="offline"]'),
  ).toContainText("离线角色");

  const cardSurfaceCheck = await ui.evaluate((el) => {
    const unselected = [...el.querySelectorAll(".players-card:not(.selected)")];
    const read = (card) => {
      const cardStyle = getComputedStyle(card);
      const avatarStyle = getComputedStyle(card.querySelector(".players-avatar"));
      return {
        kind: card.dataset.accountKind,
        edge: cardStyle.getPropertyValue("--surface-edge").trim(),
        fill: cardStyle.getPropertyValue("--surface-fill").trim(),
        avatarEdge: avatarStyle.getPropertyValue("--surface-edge").trim(),
      };
    };
    return unselected.map(read);
  });
  for (const entry of cardSurfaceCheck) {
    expect(entry.edge).toBe(cardSurfaceCheck[0].edge);
    expect(entry.fill).toBe(cardSurfaceCheck[0].fill);
    expect(entry.avatarEdge).toBe(cardSurfaceCheck[0].avatarEdge);
  }
  checks.push("All account cards share unified option styling with distinct nameplates");

  // Capture gallery & grove in light & dark themes, and verify no overflow
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
      document.documentElement.dataset.accent = "forest";
    }, theme);
    for (const view of ["gallery", "grove"]) {
      if ((await ui.getAttribute("data-view")) !== view)
        await ui.locator(".players-view-switch").click();
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-player-view-transition",
      );
      const overflow = await ui.evaluate((el) =>
        [...el.querySelectorAll(".players-card")].map(
          (card) => card.scrollWidth - card.clientWidth,
        ),
      );
      expect(overflow.every((n) => n <= 1)).toBe(true);
      await page.screenshot({
        path: `${evidence}/${view}-${theme}-forest.png`,
        animations: "disabled",
      });
    }
  }
  checks.push("Gallery and grove views render cleanly in light and dark themes with zero overflow");

  // Select each account type and verify preview identity badge syncs
  for (const [name, kind] of [
    ["StarWalker", "yggdrasil"],
    ["Steve", "offline"],
    ["Alex", "microsoft"],
  ]) {
    await ui.getByRole("button", { name: `选择角色 ${name}`, exact: true }).click();
    await expect(ui.locator(".players-identity h2")).toHaveText(name);
    await expect(
      ui.locator(`.players-identity .players-account-badge[data-account-kind="${kind}"]`),
    ).toBeVisible();
  }
  checks.push("Selecting each account type updates preview identity badge accordingly");

  // Capture Nether dark & End light palette harmonies
  await ui.locator(".players-view-switch").click();
  await expect(ui).toHaveAttribute("data-view", "gallery");
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.dataset.accent = "end";
  });
  await page.screenshot({
    path: `${evidence}/gallery-dark-end.png`,
    animations: "disabled",
  });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.accent = "nether";
  });
  await page.screenshot({
    path: `${evidence}/gallery-light-nether.png`,
    animations: "disabled",
  });

  // Narrow viewport check (375px)
  await page.setViewportSize({ width: 375, height: 800 });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.accent = "forest";
  });
  await page.waitForTimeout(200);
  const narrowOverflow = await ui.evaluate((el) =>
    [...el.querySelectorAll(".players-card")].map(
      (card) => card.scrollWidth - card.clientWidth,
    ),
  );
  expect(narrowOverflow.every((n) => n <= 1)).toBe(true);
  await page.screenshot({
    path: `${evidence}/narrow-light-375.png`,
    animations: "disabled",
  });
  checks.push("Palette harmonies and 375px narrow viewport pass with zero overflow");

  expect(errors).toEqual([]);
  await writeFile(
    `${evidence}/report.json`,
    JSON.stringify({ checks, errors }, null, 2),
  );
  for (const c of checks) console.log(`PASS ${c}`);
} finally {
  await browser.close();
}
