import { describe, expect, it, vi } from "vitest";
import { createImageCache, retainImage } from "./images";
import { imagePreview, imageSize, previewSize } from "./imagePreview";
import { mutationImagePaths } from "./imageInvalidation";
import type { Bootstrap } from "./types";

describe("image cache", () => {
  it("shares embedded previews and includes their source keys in the byte limit", async () => {
    const source = "data:image/png;base64,AAAA";
    const cache = createImageCache<Blob>(100, source.length * 2 + 4);
    const preview = vi.fn(async () => new Blob(["1234"]));
    const first = cache.load(source, preview, 160);
    expect(cache.load(source, preview, 160)).toBe(first);
    await first;
    await cache.load(source, preview, 160);
    expect(preview).toHaveBeenCalledTimes(1);
    await cache.load("other", preview, 160);
    await cache.load(source, preview, 160);
    expect(preview).toHaveBeenCalledTimes(3);
  });
  it("shares a live URL until the final consumer leaves", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    try {
      const blob = new Blob(["image"]);
      const a = retainImage(blob),
        b = retainImage(blob);
      expect(a.url).toBe(b.url);
      a.release();
      expect(revoke).not.toHaveBeenCalled();
      b.release();
      expect(revoke).toHaveBeenCalledWith(a.url);
      const c = retainImage(blob);
      expect(c.url).not.toBe(a.url);
      c.release();
    } finally {
      revoke.mockRestore();
    }
  });
  it("keeps original textures separate and invalidates every preview size", async () => {
    const cache = createImageCache<string | Blob>(10, 12);
    const preview = new Blob(["1234"]);
    await cache.load("a", async () => "orig");
    await cache.load("a", async () => preview, 160);
    expect(await cache.load("a", async () => "wrong")).toBe("orig");
    expect(await cache.load("a", async () => "wrong", 160)).toBe(preview);
    await cache.load("b", async () => "xx");
    expect(await cache.load("a", async () => "new")).toBe("new");
    cache.invalidate(["a"]);
    expect(await cache.load("a", async () => "ok", 160)).toBe("ok");
    expect(await cache.load("a", async () => "ok")).toBe("ok");
  });
  it("shares pending reads and invalidates only the selected path", async () => {
    const cache = createImageCache();
    const fetch = vi.fn(async () => "skin");
    const skin = vi.fn(),
      background = vi.fn();
    cache.subscribe("C:/skin.png", skin);
    cache.subscribe("C:/background.png", background);
    const first = cache.load("C:/skin.png", fetch);
    expect(cache.load("c:\\SKIN.png", fetch)).toBe(first);
    await first;
    await cache.load("C:/background.png", async () => "background");
    cache.invalidate(["c:\\SKIN.png"]);
    expect(skin).toHaveBeenCalledTimes(1);
    expect(background).not.toHaveBeenCalled();
    expect(await cache.load("C:/background.png", fetch)).toBe("background");
    await cache.load("C:/skin.png", fetch);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not restore stale content when an invalidated request finishes late", async () => {
    const cache = createImageCache();
    let finish!: (value: string) => void;
    const old = cache.load(
      "skin",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await Promise.resolve();
    cache.invalidate(["skin"]);
    await cache.load("skin", async () => "new");
    finish("old");
    await old;
    expect(await cache.load("skin", async () => "unexpected")).toBe("new");
  });

  it("shares UNC paths across separators and case", async () => {
    const cache = createImageCache();
    await cache.load("\\\\server\\share\\Skin.png", async () => "old");
    expect(
      await cache.load("//SERVER/share/skin.png", async () => "unexpected"),
    ).toBe("old");
    cache.invalidate(["//SERVER/share/skin.png"]);
    expect(
      await cache.load("\\\\server\\share\\Skin.png", async () => "new"),
    ).toBe("new");
  });

  it("evicts the least recently used entry without flushing every image", async () => {
    const cache = createImageCache(2);
    await cache.load("a", async () => "a");
    await cache.load("b", async () => "b");
    await cache.load("a", async () => "unexpected");
    await cache.load("c", async () => "c");
    expect(await cache.load("a", async () => "unexpected")).toBe("a");
    expect(await cache.load("c", async () => "unexpected")).toBe("c");
    expect(await cache.load("b", async () => "reloaded")).toBe("reloaded");
  });

  it("bounds cached bytes and allows a failed request to be retried", async () => {
    const cache = createImageCache(100, 8);
    await cache.load("a", async () => "aaa");
    await cache.load("b", async () => "bbb");
    expect(await cache.load("a", async () => "new")).toBe("new");
    await expect(
      cache.load("bad", async () => {
        throw Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(await cache.load("bad", async () => "ok")).toBe("ok");
  });
});

describe("image previews", () => {
  it("reads PNG and progressive JPEG dimensions without decoding pixels", () => {
    const png = new Uint8Array(24);
    png.set([137, 80, 78, 71]);
    png.set([0, 0, 16, 0, 0, 0, 8, 0], 16);
    expect(imageSize(png)).toEqual({ width: 4096, height: 2048 });
    const jpeg = new Uint8Array([
      255, 216, 255, 224, 0, 4, 0, 0, 255, 194, 0, 7, 8, 8, 0, 16, 0,
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 4096, height: 2048 });
    expect(imageSize(jpeg.subarray(0, 11))).toBeUndefined();
    expect(
      imageSize(new Uint8Array([255, 216, 255, 224, 0, 0, 0, 0, 0, 0, 0])),
    ).toBeUndefined();
  });
  it("preserves aspect ratio, never upscales, and keeps thin images nonempty", () => {
    expect(previewSize(7680, 4320, 2560)).toEqual({
      resizeWidth: 2560,
      resizeHeight: 1440,
    });
    expect(previewSize(64, 32, 160)).toEqual({
      resizeWidth: 64,
      resizeHeight: 32,
    });
    expect(previewSize(1, 4096, 160)).toEqual({
      resizeWidth: 1,
      resizeHeight: 160,
    });
  });
  it("leaves original textures and unsupported encodings alone", async () => {
    for (const url of [
      "data:image/png;base64,!!",
      "data:image/gif;base64,AA==",
      "/assets/steve.png",
    ])
      expect(await imagePreview(url, 160)).toBe(url);
    expect(await imagePreview("data:image/png;base64,AA==", 0)).toBe(
      "data:image/png;base64,AA==",
    );
  });
});

it("maps only image-changing mutations to their affected resources", () => {
  const data = {
    settings: { activeDir: "C:/Games" },
    players: [
      { uuid: "one", skin: "one.png", cape: "cape.png" },
      { uuid: "two", skin: "two.png", cape: "" },
    ],
  } as Bootstrap;
  expect(
    mutationImagePaths(
      "players.skin",
      { id: "one" },
      { skin: "new.png" },
      data,
    ),
  ).toEqual(["one.png", "cape.png", "new.png"]);
  expect(
    mutationImagePaths(
      "versions.icon",
      { id: "Game", directory: "D:\\Game\\.minecraft" },
      true,
      data,
    ),
  ).toEqual(["D:\\Game\\.minecraft/versions/Game/icon.png"]);
  const macRoot = "/Users/玩家/Library/Application Support/minecraft";
  expect(
    mutationImagePaths("versions.icon", { id: "Game" }, true, {
      ...data,
      settings: {
        ...data.settings,
        activeDir: macRoot,
        gameDirs: [{ path: macRoot, name: "游戏", directRoot: true }],
      },
    }),
  ).toEqual([macRoot + "/versions/Game/icon.png"]);
  for (const operation of [
    "players.select",
    "settings.save",
    "versions.favorite",
    "versions.select",
  ])
    expect(mutationImagePaths(operation, {}, {}, data)).toEqual([]);
});
