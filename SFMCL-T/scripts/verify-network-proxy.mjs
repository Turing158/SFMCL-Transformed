import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { pixelAppFixture } from "./fixtures/pixel-app.mjs";
import { waitForAutoSave } from "./lib/auto-save.mjs";
import { runtimePath } from "./lib/paths.mjs";

const evidence = runtimePath("evidence/network-proxy-20261219");
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  ...(process.platform === "win32" ? { channel: "msedge" } : {}),
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1120, height: 800 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.addInitScript(pixelAppFixture, { persistJavaLists: true });
const nav = () =>
  page
    .getByRole("navigation", { name: "主导航" })
    .getByRole("button", { name: "设置", exact: true })
    .click();
const section = page.getByRole("region", { name: "网络代理", exact: true });
const input = (name) => section.getByRole("textbox", { name, exact: true });
const port = section.getByRole("spinbutton", { name: "代理端口", exact: true });
const config = () => page.evaluate(() => window.__pixelTest.data.settings);
const select = async (name, option) => {
  await section.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await waitForAutoSave(page);
};
try {
  await page.goto(process.env.SFMCL_T_UI_URL || "http://127.0.0.1:1420/");
  await nav();
  await expect(
    section.getByRole("combobox", { name: "代理模式", exact: true }),
  ).toContainText("跟随系统（默认）");
  await expect(input("代理服务器地址")).toHaveCount(0);
  await select("代理模式", "手动配置");
  await expect(input("代理服务器地址")).toHaveValue("127.0.0.1");
  await input("代理服务器地址").fill("proxy.example.com");
  await port.fill("1080");
  await input("代理用户名（可选）").fill("proxy-user");
  await section
    .getByLabel("代理密码（可选）", { exact: true })
    .fill("proxy-password");
  await select("代理协议", "SOCKS5");
  const savedProxy = (await config()).networkProxy;
  expect(savedProxy).toEqual({
    mode: "manual",
    protocol: "socks5",
    host: "proxy.example.com",
    port: 1080,
    username: "proxy-user",
    password: "proxy-password",
  });
  await expect(
    section.getByLabel("代理密码（可选）", { exact: true }),
  ).toHaveAttribute("type", "password");
  await port.fill("0");
  await expect(section.getByRole("alert")).toContainText(
    "代理端口必须在 1–65535 之间",
  );
  await waitForAutoSave(page);
  expect((await config()).networkProxy).toEqual(savedProxy);
  await page
    .getByRole("spinbutton", { name: "同时下载数", exact: true })
    .fill("6");
  await waitForAutoSave(page);
  expect((await config()).downloadConcurrency).toBe(6);
  expect((await config()).networkProxy).toEqual(savedProxy);
  await port.fill("7890");
  await input("代理服务器地址").fill("http://localhost:7890");
  await expect(section.getByRole("alert")).toBeVisible();
  await waitForAutoSave(page);
  expect((await config()).networkProxy.host).toBe("proxy.example.com");
  await input("代理服务器地址").fill("::1");
  await select("代理协议", "HTTPS");
  await expect(section.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await nav();
  await expect(input("代理服务器地址")).toHaveValue("::1");
  await expect(port).toHaveValue("7890");
  await expect(
    section.getByRole("combobox", { name: "代理协议", exact: true }),
  ).toContainText("HTTPS");
  await select("代理模式", "不使用代理");
  expect((await config()).networkProxy.mode).toBe("direct");
  await expect(input("代理服务器地址")).toHaveCount(0);
  await select("代理模式", "跟随系统（默认）");
  expect((await config()).networkProxy.mode).toBe("system");
  await select("代理模式", "手动配置");
  await expect(input("代理服务器地址")).toHaveValue("::1");
  await expect(
    section.getByLabel("代理密码（可选）", { exact: true }),
  ).toHaveValue("proxy-password");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    for (const width of [1120, 850, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await section.scrollIntoViewIfNeeded();
      expect(
        await section.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: `${evidence}/settings-${theme}-${width}.png`,
      });
    }
  }
  expect(errors).toEqual([]);
  const result = {
    checks: [
      "旧配置默认跟随系统",
      "三种模式与三种协议",
      "认证保存与密码遮蔽",
      "非法配置保留旧值且不阻塞其他设置",
      "重新载入保留配置",
      "浅深色与三种窗口宽度",
    ],
    errors,
  };
  await writeFile(
    `${evidence}/ui-result.json`,
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
} catch (error) {
  await page.screenshot({ path: `${evidence}/failure.png` });
  console.error(await page.locator("body").innerText());
  console.error(errors);
  throw error;
} finally {
  await browser.close();
}
