import type { ReactNode, Ref } from "react";

type PageTitleProps = {
  title: string;
  titleContent?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
};

// The titlebar identifies the visible page; keep a semantic heading and the
// existing detail-page focus target without another title block in the content.
export function PageTitle({ title, titleContent, headingRef }: PageTitleProps) {
  return (
    <h1
      className="sr-only"
      ref={headingRef}
      tabIndex={headingRef ? -1 : undefined}
      aria-label={titleContent ? title : undefined}
    >
      {titleContent ?? title}
    </h1>
  );
}

export function PageHeader({
  description,
  action,
  ...titleProps
}: PageTitleProps & {
  description?: string;
  action?: ReactNode;
}) {
  return (
    <>
      <PageTitle {...titleProps} />
      {(description || action) && (
        <header className="page-heading">
          {description && <p className="page-description">{description}</p>}
          {action}
        </header>
      )}
    </>
  );
}
