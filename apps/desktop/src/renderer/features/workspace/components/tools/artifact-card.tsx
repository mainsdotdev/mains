import type { ReactNode } from "react";
import { Button, Text } from "@/components/ui";
import { ArtifactThumbnail, type ArtifactKind } from "./artifact-thumbnail";

/** The action pill shared by every output card. */
export const ARTIFACT_ACTION =
  "shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium text-primary-800 dark:text-primary-200 bg-primary-100/80 dark:bg-primary-800/40 hover:bg-primary-200/60 dark:hover:bg-primary-700/35 transition-colors cursor-pointer";

const IDENTITY = "flex h-full min-w-0 flex-1 items-center gap-4 rounded-2xl text-left";

/** Shell for a file or app the agent delivered: artwork and name on the left, `children` as its action. */
export function ArtifactCard({ kind, icon, name, subtitle, title, onOpen, children }: {
  kind: ArtifactKind;
  icon?: string | null;
  name: string;
  subtitle: string;
  title?: string;
  /** Makes the artwork and name one button. */
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const identity = <>
    <ArtifactThumbnail kind={kind} icon={icon} />
    <span className="min-w-0 flex-1">
      <Text as="span" size="sm" tone="contrast" weight="medium" className="block truncate">{name}</Text>
      <Text as="span" size="xs" tone="subtle" className="mt-0.5 block truncate">{subtitle}</Text>
    </span>
  </>;
  return (
    <div title={title}
      className="mb-2 flex h-16 w-full max-w-xl items-center gap-3 overflow-hidden rounded-2xl bg-primary-50 pr-3 text-primary-950 shadow-sm dark:bg-primary-900/85 dark:text-primary">
      {onOpen
        ? <Button onClick={onOpen} className={`group/artifact ${IDENTITY}`}>{identity}</Button>
        : <div className={IDENTITY}>{identity}</div>}
      {children}
    </div>
  );
}
