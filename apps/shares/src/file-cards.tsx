import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import type { SharedConversationFile } from "@mains/contracts/conversation-share";
import { ARTIFACT_ACTION, ArtifactCard } from "../../desktop/src/renderer/components/ui/artifact-card";
import { DOC_VIEWER_LABELS } from "../../desktop/src/renderer/lib/document-viewer";

export interface FileCardGroup {
  element: HTMLDivElement;
  files: SharedConversationFile[];
}

export function mountFileCards(groups: FileCardGroup[], openFile: (file: SharedConversationFile) => void): () => void {
  const root = createRoot(document.createDocumentFragment());
  root.render(groups.map(({ element, files }, groupIndex) => createPortal(
    files.map((file, index) => {
      const kind = file.format === "markdown" ? "md" : file.format === "text" ? "txt" : file.format;
      const open = () => openFile(file);
      return (
        <ArtifactCard key={index} kind={kind} name={file.name} subtitle={kind === "image" ? "Image" : DOC_VIEWER_LABELS[kind]} title={file.name} onOpen={open}>
          <button type="button" className={ARTIFACT_ACTION} aria-label={`Open ${file.name}`} aria-haspopup="dialog" onClick={open}>
            Open
          </button>
        </ArtifactCard>
      );
    }),
    element,
    String(groupIndex),
  )));
  return () => root.unmount();
}
