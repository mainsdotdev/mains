import type { ReactNode } from "react";
import { ArtifactThumbnail, type ArtifactKind } from "./artifact-thumbnail";

export const ARTIFACT_ACTION = "artifact-card-action";

/** The card owns the presentation. Each reader supplies its open and secondary actions. */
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
    <span className="artifact-card-details">
      <span className="artifact-card-name" dir="auto">{name}</span>
      <span className="artifact-card-subtitle">{subtitle}</span>
    </span>
  </>;
  return (
    <div title={title} className="artifact-card">
      {onOpen
        ? <button type="button" onClick={onOpen} className="artifact-card-identity">{identity}</button>
        : <div className="artifact-card-identity">{identity}</div>}
      {children}
    </div>
  );
}
