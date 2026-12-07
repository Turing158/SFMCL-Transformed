import { useSyncExternalStore } from "react";
import {
  effectiveInterfaceMotion,
  subscribeInterfaceMotion,
} from "./interfaceMotion";

export function useInterfaceMotion() {
  return useSyncExternalStore(
    subscribeInterfaceMotion,
    effectiveInterfaceMotion,
  );
}
