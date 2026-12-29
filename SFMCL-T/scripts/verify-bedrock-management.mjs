import { chromium, expect } from "@playwright/test";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { createServer } from "vite";
const server = await createServer({
  server: { host: "127.0.0.1", port: 15421, strictPort: false, open: false },
});
await server.listen();
const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
try {
  const page = await browser.newPage({ viewport: { width: 864, height: 591 } });
  page.setDefaultTimeout(4500);
  page.on("pageerror", (e) => console.error(e));
  await page.addInitScript(pixelAppFixture, { javaPlatform: "windows" });
  await page.addInitScript(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let items = [
      {
        build: {
          id: "GDK:release:1.26.71.1",
          channel: "release",
          version: "1.26.71.1",
          packageType: "GDK",
        },
        managed: false,
        name: null,
        icon: null,
        favorite: false,
      },
      {
        build: {
          id: "GDK:preview:1.27.0.22",
          channel: "preview",
          version: "1.27.0.22",
          packageType: "GDK",
        },
        managed: true,
        deploymentWarning:
          "此版本直接运行 Minecraft.Windows.exe，未启用微软启动引导。若启动失败，请先备份存档，再卸载此版本并用新版启动器重装。",
        name: "预览测试",
        icon: null,
        favorite: true,
      },
    ];
    window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
      if (cmd === "request") {
        const p = args.payload;
        switch (args.operation) {
          case "bedrock.installed":
            return structuredClone({ items, wdapp: false });
          case "bedrock.launch":
            if (p.id === items[0].build.id)
              return { licenseError: "0x803F8001" };
            return new Promise((_, reject) => {
              window.failPreview = () => reject("基岩版启动失败（0xC0000020）");
            });
          case "bedrock.customize":
            Object.assign(
              items.find((i) => i.build.id === p.id),
              { icon: p.icon, name: p.name },
            );
            return;
          case "bedrock.uninstall":
            items = items.filter((i) => i.build.id !== p.id);
            return;
        }
      }
      return invoke(cmd, args);
    };
  });
  await page.goto(server.resolvedUrls.local[0]);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "版本管理" })
    .click({ timeout: 15000 });
  await expect(button("仅显示收藏版本")).toBeVisible();
  await page.getByRole("tab", { name: "基岩版" }).click();
  const cards = page.locator(".bedrock-local .version-card");
  await expect(cards).toHaveCount(2);

  const local = page.locator(".bedrock-local");
  await expect(local.getByRole("button", { name: /收藏/ })).toHaveCount(0);
  if (!(await local.locator(".version-list").count()))
    await button("切换为列表视图").click();
  await expect(local.locator(".version-list")).toBeVisible();
  for (const width of [615, 441, 440]) {
    await local.evaluate((el, w) => (el.style.width = w + "px"), width);
    const layout = await cards.first().evaluate((card) => {
      const copy = card.querySelector(".version-copy").getBoundingClientRect();
      const buttons = [...card.querySelectorAll("button")];
      return {
        fits: card.scrollWidth <= card.clientWidth,
        inline: buttons.every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.left >= copy.right && rect.top < copy.bottom;
        }),
      };
    });
    expect(layout).toEqual({ fits: true, inline: width > 440 });
  }
  await local.evaluate((el) => el.style.removeProperty("width"));
  await expect(cards.first().locator(".inline-error")).toHaveCount(0);
  await expect(cards.last()).toContainText("未启用微软启动引导");
  await cards
    .first()
    .getByRole("button", { name: "启动", exact: true })
    .click();
  await expect(page.locator("dialog.confirmation-dialog")).toContainText(
    "0x803F8001",
  );
  await button("取消").click();

  await cards.first().click({ button: "right" });
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const drawer = page.locator("dialog.version-inspector-drawer");
  const open = async (index = 0) => {
    await button("更多基岩版操作").nth(index).click();
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("更多Minecraft操作");
    await expect(drawer).toContainText("实例操作");
    await expect(drawer).toContainText("危险操作");
    await expect
      .poll(() => drawer.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBeTruthy();
  };
  await open();
  await expect(drawer).toHaveCSS("width", "464px");
  await button("重命名版本 Minecraft 1.26.71.1").click();
  await page.getByLabel("版本名称", { exact: true }).fill("新名称");
  await button("重命名").click();
  await expect(cards.first()).toContainText("新名称");
  await expect(cards.first()).toContainText("Windows");
  async function changeIcon() {
    const chooser = page.waitForEvent("filechooser");
    await button("更换图标").click();
    await (await chooser).setFiles("public/assets/element/bedrock.png");
    await expect(cards.first().locator("img")).toHaveAttribute(
      "src",
      /^data:image\/png/,
    );
  }
  await open();
  await changeIcon();
  await open();
  await button("恢复默认图标").click();
  await expect(cards.first().locator("img")).toHaveAttribute(
    "src",
    "/assets/element/bedrock.png",
  );
  await expect(cards.first()).toContainText("新名称");
  await open();
  await changeIcon();
  await open();
  await button("恢复默认").click();
  await expect(cards.first()).toContainText("Minecraft 1.26.71.1");
  await expect(cards.first().locator("img")).toHaveAttribute(
    "src",
    "/assets/element/bedrock.png",
  );
  await page.setViewportSize({ width: 375, height: 720 });
  await open(1);
  await expect(drawer).toContainText("未启用微软启动引导");
  await button("启动版本").click();
  await expect(button("启动中")).toBeDisabled();
  await expect(button("刷新基岩版")).toBeEnabled();
  await page.evaluate(() => window.failPreview());
  await expect(page.locator(".notification-deck")).toContainText("0xC0000020");
  await expect(page.locator("dialog.confirmation-dialog")).toHaveCount(0);
  await expect(
    cards.last().getByRole("button", { name: "启动", exact: true }),
  ).toBeEnabled();
  await open(1);
  for (const answer of ["取消", "确认卸载"]) {
    await button("卸载版本").click();
    await expect(page.locator("dialog.confirmation-dialog")).toContainText(
      "备份存档",
    );
    await button(answer).click();
    await expect(page.locator("dialog.confirmation-dialog")).toHaveCount(0);
    await expect(cards).toHaveCount(answer === "取消" ? 2 : 1);
  }
  await expect(drawer).toHaveCount(0);
  await expect(cards.first()).toContainText("Windows");
  console.log("Bedrock management passed");
} finally {
  await browser.close();
  await server.close();
}
