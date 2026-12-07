import { describe, expect, it } from "vitest";
import {
  gameDirectoryName,
  gameDirectoryPath,
  minecraftDirectoryPath,
  filePathKey,
} from "./gameDirectories";

describe("游戏目录的显示路径和数据路径", () => {
  it.each([
    [
      "E:\\Game\\Minecraft\\test",
      "E:\\Game\\Minecraft\\test",
      "E:\\Game\\Minecraft\\test\\.minecraft",
    ],
    [
      "E:\\Game\\Minecraft\\test\\.minecraft\\",
      "E:\\Game\\Minecraft\\test",
      "E:\\Game\\Minecraft\\test\\.minecraft",
    ],
    [
      "C:/Users/Alice/AppData/Roaming/.minecraft",
      "C:/Users/Alice/AppData/Roaming",
      "C:/Users/Alice/AppData/Roaming/.minecraft",
    ],
    ["D:\\.minecraft", "D:\\", "D:\\.minecraft"],
    ["D:\\", "D:\\", "D:\\.minecraft"],
    [
      "\\\\server\\share\\我的游戏\\.minecraft",
      "\\\\server\\share\\我的游戏",
      "\\\\server\\share\\我的游戏\\.minecraft",
    ],
    [
      "/home/alice/My Games/",
      "/home/alice/My Games",
      "/home/alice/My Games/.minecraft",
    ],
    ["/", "/", "/.minecraft"],
    ["/home/张 三/.minecraft/", "/home/张 三", "/home/张 三/.minecraft"],
    [
      "/home/me/.MINECRAFT",
      "/home/me/.MINECRAFT",
      "/home/me/.MINECRAFT/.minecraft",
    ],
    ["/home/me/pack\\", "/home/me/pack\\", "/home/me/pack\\/.minecraft"],
    [
      "/home/me/literal\\.minecraft",
      "/home/me/literal\\.minecraft",
      "/home/me/literal\\.minecraft/.minecraft",
    ],
    [
      "/games/.minecraft-backup",
      "/games/.minecraft-backup",
      "/games/.minecraft-backup/.minecraft",
    ],
    ["", "", ""],
  ])("%s 显示外层目录并定位数据目录", (input, display, root) => {
    expect(gameDirectoryPath(input)).toBe(display);
    expect(minecraftDirectoryPath(input)).toBe(root);
    expect(minecraftDirectoryPath(root)).toBe(root);
    expect(minecraftDirectoryPath(display)).toBe(root);
  });

  it("替换旧记录的文件夹名，保留用户命名", () => {
    const path = "E:\\Games\\test\\.minecraft";
    expect(gameDirectoryName({ name: ".minecraft", path })).toBe("test");
    expect(gameDirectoryName({ name: "默认游戏目录", path })).toBe(
      "默认游戏目录",
    );
  });

  it("同一路径下按保存的目录布局解析 Mac 官方目录和旧实例", () => {
    const path = "/Users/张 三/Library/Application Support/minecraft";
    const direct = [{ path, name: "官方目录", directRoot: true }];
    expect(minecraftDirectoryPath(path, direct)).toBe(path);
    expect(minecraftDirectoryPath(path, [{ path, name: "旧实例" }])).toBe(
      path + "/.minecraft",
    );
    expect(gameDirectoryPath(path + "/.minecraft", direct)).toBe(
      path + "/.minecraft",
    );
    expect(minecraftDirectoryPath("/games/minecraft", direct)).toBe(
      "/games/minecraft/.minecraft",
    );
    expect(filePathKey("/games/A\\B")).not.toBe(filePathKey("/games/a/b"));
  });
});
