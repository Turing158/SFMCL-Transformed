import type { HolidayConfig } from "./types";
import type { animateInterface } from "../interfaceMotion";

export interface HolidayOverlay {
  update(config: HolidayConfig): void;
  dispose(): void;
}
export function mountHolidayOverlay(
  config: HolidayConfig,
  options?: {
    animate?: typeof animateInterface;
    visibleFrames?: (draw: FrameRequestCallback) => () => void;
    notify?: (message: string) => void;
    onSurrender?: () => void;
    onUnlock?: () => void;
    onCapabilities?: (value: {
      tabs: boolean;
      tabIcons: boolean;
      menu: boolean;
    }) => void;
    manageGreeting?: boolean;
  },
): HolidayOverlay;
