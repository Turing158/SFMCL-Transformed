import { describe, expect, it } from "vitest";
import {
  activeLoaderModificationPaths,
  loaderModificationPathKey,
} from "./loaderModify";
import type { Job, Status } from "./types";

const job = (status: Status, loaderModifyPath?: string): Job => ({
  id: "modify",
  title: "修改同名版本",
  status,
  steps: [],
  currentStep: 0,
  log: [],
  loaderModifyPath,
});

describe("正在修改加载器的实例", () => {
  it("只锁定任务指向的目录，不按标题或版本名匹配", () => {
    const paths = activeLoaderModificationPaths([
      job("running", "D:\\Games\\versions\\1.21.4"),
    ]);
    expect(paths).toContain(
      loaderModificationPathKey("d:/games/versions/1.21.4/"),
    );
    expect(paths).not.toContain(
      loaderModificationPathKey("E:/Games/versions/1.21.4"),
    );
    expect(activeLoaderModificationPaths([job("running")])).toEqual([]);
  });

  it.each(["completed", "failed", "cancelled"] as const)(
    "任务 %s 后恢复可选",
    (status) => {
      expect(
        activeLoaderModificationPaths([job(status, "D:/Games/versions/test")]),
      ).toEqual([]);
    },
  );

  it("准备、暂停和提交阶段都保持锁定，重复路径只保留一次", () => {
    expect(
      activeLoaderModificationPaths([
        job("queued", "D:/Games/versions/test"),
        job("paused", "d:\\games\\versions\\test"),
        { ...job("running", "D:/Games/versions/test"), nonCancellable: true },
      ]),
    ).toEqual(["d:/games/versions/test"]);
  });

  it("下载失败等待重试或取消清理未结束时仍不可选，任务结束后恢复", () => {
    for (const status of ["failed", "cancelled"] as const) {
      const pending = {
        ...job(status, "D:/Games/versions/test"),
        clearable: false,
      };
      expect(activeLoaderModificationPaths([pending])).toEqual([
        "d:/games/versions/test",
      ]);
      expect(
        activeLoaderModificationPaths([{ ...pending, clearable: true }]),
      ).toEqual([]);
    }
  });

  it("兼容 Windows 长路径及 UNC，保留 Unix 路径大小写", () => {
    expect(loaderModificationPathKey("\\\\?\\D:\\Games\\versions\\test")).toBe(
      "d:/games/versions/test",
    );
    expect(
      loaderModificationPathKey("\\\\?\\UNC\\server\\share\\versions\\test"),
    ).toBe("//server/share/versions/test");
    expect(loaderModificationPathKey("/Games/versions/Test")).not.toBe(
      loaderModificationPathKey("/Games/versions/test"),
    );
  });
});
