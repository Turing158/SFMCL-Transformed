import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { api, desktop } from "./api";
import { createTaskStore } from "./taskStore";
import { startPolling, useWindowVisible } from "./windowActivity";
import { usePageActive } from "./PageActivity";
import type { Tasks } from "./types";

const TasksContext = createContext<ReturnType<typeof createTaskStore> | null>(
  null,
);
const TaskActionsContext = createContext<{
  isClearing: (collection: keyof Tasks, id: string) => boolean;
  clearTask: (collection: keyof Tasks, id: string) => Promise<void>;
} | null>(null);

export function TaskProvider({
  initialized,
  refresh,
  reportError,
  children,
}: {
  initialized: boolean;
  refresh: () => Promise<void>;
  reportError: (error: string) => void;
  children: ReactNode;
}) {
  const [store] = useState(createTaskStore);
  const generation = useRef(0);
  const pendingClears = useRef(new Set<string>());
  const [clearing, setClearing] = useState<ReadonlySet<string>>(new Set());
  const clearTask = useCallback(
    async (collection: keyof Tasks, id: string) => {
      const key = `${collection}:${id}`;
      if (pendingClears.current.has(key)) return;
      pendingClears.current.add(key);
      setClearing(new Set(pendingClears.current));
      try {
        if (collection === "jobs") {
          await api("jobs.clear", { id });
        } else {
          await api("downloads.control", { id, action: "clear" });
        }
        generation.current++;
        const current = store.getSnapshot();
        store.update({
          ...current,
          [collection]: current[collection].filter((item) => item.id !== id),
        });
      } catch (error) {
        reportError(String(error));
      } finally {
        pendingClears.current.delete(key);
        setClearing(new Set(pendingClears.current));
      }
    },
    [store, reportError],
  );

  useEffect(() => {
    if (!desktop || !initialized) return;
    let active = true;
    let lastPollError = "";
    const completed = new Set<string>();
    const poll = async () => {
      try {
        const revision = generation.current;
        const next = await api<Tasks>("tasks");
        lastPollError = "";
        if (active && revision === generation.current) store.update(next);
        const newlyCompleted = next.jobs.filter(
          (job) => job.status === "completed" && !completed.has(job.id),
        );
        newlyCompleted.forEach((job) => completed.add(job.id));
        if (active && newlyCompleted.length > 0) await refresh();
      } catch (error) {
        const message = String(error);
        if (active && message !== lastPollError) reportError(message);
        lastPollError = message;
      }
    };
    // Keep job completion, login and launch tracking alive in the tray.
    const stop = startPolling(poll, 500, { backgroundInterval: 5000 });
    return () => {
      active = false;
      stop();
    };
  }, [initialized, store, refresh, reportError]);

  const actions = useMemo(
    () => ({
      isClearing: (collection: keyof Tasks, id: string) =>
        clearing.has(`${collection}:${id}`),
      clearTask,
    }),
    [clearing, clearTask],
  );
  return (
    <TasksContext.Provider value={store}>
      <TaskActionsContext.Provider value={actions}>
        {children}
      </TaskActionsContext.Provider>
    </TasksContext.Provider>
  );
}

export function useTaskSnapshot() {
  const store = useContext(TasksContext);
  if (!store) throw new Error("Task provider missing");
  return store.getSnapshot;
}

export function useTaskSelector<T>(select: (tasks: Tasks) => T): T {
  const store = useContext(TasksContext);
  if (!store) throw new Error("Task provider missing");
  const snapshot = useCallback(
    () => select(store.getSnapshot()),
    [store, select],
  );
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

const allTasks = (tasks: Tasks) => tasks;
export function useTasks() {
  return useTaskSelector(allTasks);
}

// Display-only lists can read the latest snapshot when they become visible.
// Launch, login and other task-driven workflows stay subscribed independently.
const skipSubscription = () => () => {};
export function useVisibleTasks() {
  const store = useContext(TasksContext);
  const active = usePageActive();
  const visible = useWindowVisible();
  if (!store) throw new Error("Task provider missing");
  return useSyncExternalStore(
    active && visible ? store.subscribe : skipSubscription,
    store.getSnapshot,
  );
}

export function useTaskActions() {
  const actions = useContext(TaskActionsContext);
  if (!actions) throw new Error("Task provider missing");
  return actions;
}
