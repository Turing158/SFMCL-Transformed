import { useEffect, useState } from "react";
import { api } from "./api";
import { usePageActive } from "./PageActivity";
import { startPolling } from "./windowActivity";

export function useAvailableMemory() {
  const pageActive = usePageActive();
  const [availableMb, setAvailableMb] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!pageActive) return;
    let active = true;
    const refresh = async () => {
      setRefreshing(true);
      try {
        const memory = await api<{ availableMb: number }>("system.memory");
        if (!Number.isFinite(memory.availableMb) || memory.availableMb < 0)
          throw new Error("Invalid available memory");
        if (active) {
          setAvailableMb(Math.floor(memory.availableMb));
          setError("");
        }
      } catch {
        if (active) setError("无法读取可用内存，暂时无法调整内存。");
      } finally {
        if (active) setRefreshing(false);
      }
    };
    const stop = startPolling(refresh, 10000, { refreshOnFocus: true });
    return () => {
      active = false;
      stop();
    };
  }, [revision, pageActive]);

  const refresh = () => {
    setRefreshing(true);
    setRevision((value) => value + 1);
  };
  return { availableMb, error, refreshing, refresh };
}
