import { expect } from "@playwright/test";

export async function enterHomeLayoutEditing(page) {
  const home = page.locator('main[data-page="home"]');
  await expect(page.locator("html")).not.toHaveAttribute("data-startup", {
    timeout: 15000,
  });
  await expect(home).toBeVisible();
  await home.evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .filter(
          (motion) =>
            motion.playState === "running" &&
            motion.effect?.getComputedTiming().iterations !== Infinity,
        )
        .map((motion) => motion.finished),
    );
  });
  const bounds = await home.boundingBox();
  // The page padding is blank even when every component has been hidden.
  await page.mouse.move(bounds.x + 8, bounds.y + 8);
  await page.mouse.down();
  await page.waitForTimeout(550);
  await page.mouse.up();
  await expect(home.locator(".home-widget-list")).toHaveAttribute(
    "data-home-editing",
    "true",
  );
  await home.locator(".home-edit-toolbar").evaluate(async (element) => {
    await Promise.allSettled(
      element.getAnimations().map((motion) => motion.finished),
    );
  });
}
