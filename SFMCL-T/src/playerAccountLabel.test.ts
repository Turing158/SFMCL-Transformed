import { describe, expect, it } from "vitest";
import {
  playerAccountKind,
  playerAccountLabel,
} from "./playerAccountLabel";
import type { Player } from "./types";

const basePlayer: Player = {
  uuid: "steve",
  name: "Steve",
  online: false,
  skin: "",
  slim: false,
};

describe("playerAccountKind and playerAccountLabel", () => {
  it("classifies offline players", () => {
    expect(playerAccountKind(basePlayer)).toBe("offline");
    expect(playerAccountLabel(basePlayer)).toBe("离线角色");
  });

  it("classifies Microsoft online players", () => {
    const msPlayer: Player = { ...basePlayer, uuid: "alex", name: "Alex", online: true };
    expect(playerAccountKind(msPlayer)).toBe("microsoft");
    expect(playerAccountLabel(msPlayer)).toBe("Microsoft");
  });

  it("classifies Yggdrasil players ahead of online flag", () => {
    const yggPlayer: Player = {
      ...basePlayer,
      uuid: "ygg-1",
      name: "Explorer",
      online: true,
      yggdrasil: {
        server: "https://littleskin.cn/api/yggdrasil/",
        serverName: "LittleSkin",
        homepage: "https://littleskin.cn/",
        profileId: "profile-1",
      },
    };
    expect(playerAccountKind(yggPlayer)).toBe("yggdrasil");
    expect(playerAccountLabel(yggPlayer)).toBe("LittleSkin");
  });
});
