import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, open, save } = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open, save }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("./startupReadiness", () => ({ beginStartupWork: () => () => {} }));
vi.mock("./autoSave", () => ({ flushAutoSaves: vi.fn() }));
vi.mock("./confirmation", () => ({ confirmAction: vi.fn() }));
import { pick, saveFile } from "./api";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", {});
});
afterEach(() => vi.unstubAllGlobals());

describe("平台文件选择器", () => {
  it.each([false, true])("Linux=%s 保留中文路径与过滤器", async (linux) => {
    window.__SFMCL_T_LINUX_FILE_DIALOG__ = linux;
    invoke.mockResolvedValue("/游戏/模组.zip");
    open.mockResolvedValue("/游戏/模组.zip");
    expect(
      await pick(false, ["zip"], { title: "选择整合包", filterName: "归档" }),
    ).toBe("/游戏/模组.zip");
    const options = {
      title: "选择整合包",
      directory: false,
      multiple: false,
      filters: [{ name: "归档", extensions: ["zip"] }],
    };
    if (linux) {
      expect(invoke).toHaveBeenCalledWith("linux_file_dialog", { options });
      expect(open).not.toHaveBeenCalled();
    } else {
      expect(open).toHaveBeenCalledWith(options);
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it.each([false, true])("Linux=%s 保存操作保留目标名称", async (linux) => {
    window.__SFMCL_T_LINUX_FILE_DIALOG__ = linux;
    invoke.mockResolvedValue("/备份/实例.mrpack");
    save.mockResolvedValue("/备份/实例.mrpack");
    const options = {
      title: "导出",
      defaultPath: "/备份/实例.mrpack",
      filterName: "Modrinth",
      extensions: ["mrpack"],
    };
    expect(await saveFile(options)).toBe(options.defaultPath);
    if (linux) {
      expect(invoke).toHaveBeenCalledWith("linux_file_dialog", {
        options: {
          title: options.title,
          defaultPath: options.defaultPath,
          save: true,
          filters: [{ name: "Modrinth", extensions: ["mrpack"] }],
        },
      });
      expect(save).not.toHaveBeenCalled();
    } else {
      expect(save).toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("Linux 目录选择取消返回 null，错误不伪装成取消", async () => {
    window.__SFMCL_T_LINUX_FILE_DIALOG__ = true;
    invoke
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("选择器不可用"));
    expect(await pick(true)).toBeNull();
    expect(invoke).toHaveBeenCalledWith("linux_file_dialog", {
      options: expect.objectContaining({ directory: true }),
    });
    await expect(pick(true)).rejects.toThrow("选择器不可用");
  });
});
