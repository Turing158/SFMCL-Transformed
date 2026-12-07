import { chromium, webkit } from "@playwright/test";

export function launchUiBrowser() {
  const engine = process.env.SFMCL_T_TEST_BROWSER || "chromium";
  if (engine === "webkit") return webkit.launch();
  if (engine !== "chromium") throw new Error("Unknown UI test browser: " + engine);
  return chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
}
