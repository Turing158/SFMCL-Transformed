import { useCallback, useLayoutEffect, useRef, type CSSProperties } from "react";
import { api } from "../api";
import { Badge, PixelFrame, Skin } from "../components";
import { getMemberRoute, getMemberSignal } from "../multiplayerMembers";
import type { Player } from "../types";
import type { MultiplayerMember } from "../useMultiplayer";

const SIGNAL_BARS = [0, 1, 2, 3] as const;

function RemoteFace({ avatar }: { avatar: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const pixels = Uint8ClampedArray.from(atob(avatar), (ch) => ch.charCodeAt(0));
    context.putImageData(new ImageData(pixels, 8, 8), 0, 0);
  }, [avatar]);
  return <canvas ref={canvas} width={8} height={8} className="skin-face" />;
}

export function useShareFace(avatarSession: string | null) {
  const previous = useRef("");
  const shareFace = useCallback(
    (canvas: HTMLCanvasElement, draw: () => void) => {
      draw();
      const pixels = canvas.getContext("2d")?.getImageData(0, 0, 8, 8).data;
      if (!pixels || !avatarSession) return;
      const signature = avatarSession + ":" + pixels.join(",");
      if (previous.current === signature) return;
      previous.current = signature;
      void api("multiplayer.avatar", {
        sessionId: avatarSession,
        pixels: Array.from(pixels),
      }).catch(() => {
        if (previous.current === signature) previous.current = "";
      });
    },
    [avatarSession],
  );
  return avatarSession ? shareFace : undefined;
}

export function MultiplayerMembers({
  members,
  localPlayer,
  shareFace,
}: {
  members: MultiplayerMember[];
  localPlayer?: Player;
  shareFace?: ReturnType<typeof useShareFace>;
}) {
  return (
    <ul className="multiplayer-members" aria-label="你的小伙伴">
      {members.map((member) => {
        const signal = getMemberSignal(member);
        const route = getMemberRoute(member);
        return (
          <li
            key={member.id}
            className="multiplayer-member-row has-surface"
            data-local={member.local ? "true" : undefined}
            data-route={route.kind}
          >
            <PixelFrame />
            <span
              className="multiplayer-member-avatar has-surface"
              aria-hidden="true"
            >
              <PixelFrame />
              {member.local ? (
                <Skin face player={localPlayer} onDraw={shareFace} />
              ) : shareFace && member.avatar ? (
                <RemoteFace avatar={member.avatar} />
              ) : (
                <Skin face />
              )}
            </span>
            <div className="multiplayer-member-identity">
              <strong className="multiplayer-member-name">{member.name}</strong>
              {member.ip && (
                <small className="multiplayer-member-ip">{member.ip}</small>
              )}
            </div>
            <div className="multiplayer-member-status">
              <span
                className="multiplayer-signal-tower"
                role="img"
                tabIndex={0}
                aria-label={signal.tooltip}
                data-tooltip={signal.tooltip}
                data-signal-tone={signal.tone}
                data-signal-bars={signal.bars}
              >
                {SIGNAL_BARS.map((bar) => (
                  <span
                    key={bar}
                    className="multiplayer-signal-bar"
                    data-active={bar < signal.bars ? "true" : "false"}
                    style={{ "--bar-index": bar } as CSSProperties}
                    aria-hidden="true"
                  />
                ))}
              </span>
              <Badge
                className="multiplayer-route-pill"
                data-route={route.kind}
              >
                <span className="multiplayer-route-dot" aria-hidden="true" />
                <span>{route.label}</span>
              </Badge>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
