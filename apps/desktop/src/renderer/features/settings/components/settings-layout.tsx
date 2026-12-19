import { createContext, useCallback, useContext, type ReactNode } from "react";
import { Body, Caption, Heading3, Muted } from "@/components/ui";

export const SettingsSearchTarget = createContext<{ id: string; navigationKey: string } | null>(null);

const searchFocusClass = "scroll-mt-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

function useSearchTarget(searchId?: string, title?: string) {
  const target = useContext(SettingsSearchTarget);
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (element && target?.id === searchId) {
      element.focus({ preventScroll: true });
      element.scrollIntoView?.({ block: "start" });
    }
  }, [searchId, target]);

  if (!target || target.id !== searchId) return;
  return { ref, tabIndex: -1, role: "group", "aria-label": title };
}

export function SettingsPageShell({
  title,
  titleClassName,
  isLoading,
  error,
  loadingMessage = "Loading...",
  errorMessage,
  headerActions,
  className = "",
  children,
}: {
  title: string;
  titleClassName?: string;
  isLoading?: boolean;
  error?: unknown;
  loadingMessage?: string;
  errorMessage?: string;
  headerActions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const heading = <Heading3 className={titleClassName}>{title}</Heading3>;
  const header = headerActions ? (
    <div className="flex items-center justify-between mb-8">
      {heading}
      {headerActions}
    </div>
  ) : (
    <div className="mb-4">
      {heading}
    </div>
  );

  let body: ReactNode;
  if (isLoading) {
    body = <Muted>{loadingMessage}</Muted>;
  } else if (error) {
    body = (
      <Muted>{errorMessage ?? `Unable to load ${title.toLowerCase()}.`}</Muted>
    );
  } else {
    body = children;
  }

  return (
    <div className={`bg-primary dark:bg-primary-950 ${className}`}>
      {header}
      {body}
    </div>
  );
}

export function PlaceholderSection({ title }: { title: string }) {
  return (
    <SettingsPageShell title={title}>
      <Muted>{title} settings will be available here.</Muted>
    </SettingsPageShell>
  );
}

export function SettingsSection({
  title,
  searchId,
  titleActions,
  actions,
  footerActions,
  children,
}: {
  title?: string;
  searchId?: string;
  /** Controls immediately after the title, e.g. the scope being edited. */
  titleActions?: ReactNode;
  /** Controls beside the title, e.g. a section-wide picker or copy button. */
  actions?: React.ReactNode;
  footerActions?: ReactNode;
  children: React.ReactNode;
}) {
  const target = useSearchTarget(searchId, title);
  return (
    <div {...target} className={`mb-10 ${searchFocusClass}`}>
      {actions || titleActions ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {title && <Body>{title}</Body>}
            {titleActions}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      ) : (
        title && (
          <Body className=" mb-3">
            {title}
          </Body>
        )
      )}
      <div className="rounded-3xl glass-surface px-6 py-1.5">
        {children}
      </div>
      {footerActions && <div className="mt-3 flex justify-end gap-2">{footerActions}</div>}
    </div>
  );
}

export function SettingsRow({
  title,
  searchId,
  description,
  children,
  variant = "default",
}: {
  title: string;
  searchId?: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  variant?: "default" | "detail";
}) {
  const target = useSearchTarget(searchId, title);
  if (variant === "detail") {
    // Stack on mobile — the fixed w-120 (480px) title block overflows narrow
    // screens; side-by-side only from md up.
    return (
      <div {...target} className={`flex flex-col gap-3 py-5 md:flex-row md:items-start md:justify-between md:gap-8 ${searchFocusClass}`}>
        <div className="md:w-120 md:shrink-0">
          <Body className=" mb-1">
            {title}
          </Body>
          {description && (
            <Caption className="mt-1">
              {description}
            </Caption>
          )}
        </div>
        <div className="flex md:flex-1 md:justify-end md:text-right">{children}</div>
      </div>
    );
  }

  return (
    <div {...target} className={`flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between ${searchFocusClass}`}>
      <div className="md:flex-1 md:pr-8">
        <Body className=" mb-1">
          {title}
        </Body>
        {description && (
          <Caption>
            {description}
          </Caption>
        )}
      </div>
      <div className="md:shrink-0">{children}</div>
    </div>
  );
}

export function SettingsDivider() {
  return (
    <div className="border-b border-primary-200/60 dark:border-primary-800/20" />
  );
}
