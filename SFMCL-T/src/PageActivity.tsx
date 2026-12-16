import {
  createContext,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import type { Page } from "./types";
import { InterfaceScope, preservePage, restorePageScroll } from "./windowSession";

const PageActivityContext = createContext(true);
const PageLock = createContext<((delta: number) => void) | null>(null);

// Background work can outlive a navigation. Release the page as soon as
// its last outstanding operation finishes, even without another navigation.
export function useKeepPageMounted(needed: boolean) {
  const lock = useContext(PageLock);
  useLayoutEffect(() => {
    if (!needed || !lock) return;
    lock(1);
    return () => lock(-1);
  }, [needed, lock]);
}

export function usePageActive() {
  return useContext(PageActivityContext);
}

export function PageActivity({
  page,
  view = page,
  active,
  cached,
  children,
}: {
  page: Page;
  view?: Page;
  active: boolean;
  cached: boolean;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const scope = `${page}:${view}`;
  const [locks, lock] = useReducer((count: number, delta: number) => count + delta, 0);
  const [mounted, setMounted] = useState(cached);

  useLayoutEffect(() => {
    if (cached) {
      setMounted(true);
    } else if (!locks && mounted && root.current) {
      // Snapshot while the child hooks are still registered. Ordinary child
      // unmounts (closing a form, going back) must still discard their state.
      preservePage(scope, root.current);
      setMounted(false);
    }
  }, [cached, locks, mounted, scope]);

  useLayoutEffect(() => {
    if (active && root.current) return restorePageScroll(root.current);
  }, [active]);

  if (!cached && !mounted) return null;
  return (
    <PageActivityContext.Provider value={active}>
      <main
        ref={root}
        data-page={page}
        data-view={view}
        className={active ? "page" : undefined}
        hidden={!active}
        inert={!active}
      >
        <PageLock.Provider value={lock}>
          <InterfaceScope.Provider value={scope}>
            {children}
          </InterfaceScope.Provider>
        </PageLock.Provider>
      </main>
    </PageActivityContext.Provider>
  );
}
