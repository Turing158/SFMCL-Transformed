import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { TabList } from "./components";
import { TitlebarTabHost } from "./Titlebar";

type Props = Omit<ComponentProps<typeof TabList>, "titlebar"> & {
  titlebarTabs: boolean;
  collapsed?: boolean;
  children?: (tabs: ReactNode) => ReactNode;
};

export function PageTabList({
  titlebarTabs,
  collapsed = false,
  children,
  ...props
}: Props) {
  const host = useContext(TitlebarTabHost);
  const inBar = titlebarTabs && !!host;
  const region = useRef<HTMLDivElement>(null);
  const [keepInline, setKeepInline] = useState(!inBar);

  // Let the grid transition reverse from its current height on a rapid toggle.
  // Release the old controls once the actual transitions (if any) finish.
  useLayoutEffect(() => {
    if (!inBar || !keepInline) {
      setKeepInline(!inBar);
      return;
    }
    const animations = region.current?.getAnimations() ?? [];
    if (!animations.length) {
      setKeepInline(false);
      return;
    }
    let cancelled = false;
    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (!cancelled) setKeepInline(false);
    });
    return () => {
      cancelled = true;
    };
  }, [inBar, keepInline]);

  // The live strip owns the IDs referenced by the panel throughout the swap.
  const inline = (
    <TabList {...props} id={inBar ? `${props.id}-inline-out` : props.id} />
  );
  return (
    <>
      {host && (
        <TabList
          {...props}
          id={inBar ? props.id : `${props.id}-titlebar-out`}
          titlebar={{ host, visible: inBar && !collapsed }}
        />
      )}
      <div
        ref={region}
        className="page-tabs-region"
        inert={inBar}
        aria-hidden={inBar}
      >
        <div className="page-tabs-clip">
          {(!inBar || keepInline) && (children ? children(inline) : inline)}
        </div>
      </div>
    </>
  );
}
