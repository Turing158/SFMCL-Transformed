import { useLayoutEffect, useRef, type ReactNode } from "react";
import { PixelFrame } from "../components";
import { PageTitle } from "../PageHeader";
import type { ResourceTab } from "../navigation";

export function ResourceSubpage({
  title,
  titleContent,
  tab,
  action,
  children,
  afterBody,
}: {
  title: string;
  titleContent?: ReactNode;
  tab: ResourceTab | "world" | "screenshot";
  action?: ReactNode;
  children: ReactNode;
  afterBody?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="resource-subpage" aria-label={title}>
      <PageTitle
        title={title}
        titleContent={titleContent}
        headingRef={heading}
      />
      {action && <header className="resource-subpage-header">{action}</header>}
      <div
        className={`resource-subpage-body has-surface ${tab === "minecraft" ? "minecraft-config" : ""}`}
      >
        <PixelFrame />
        {children}
      </div>
      {afterBody}
    </section>
  );
}
