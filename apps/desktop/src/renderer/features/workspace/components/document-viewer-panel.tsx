import { useState } from "react";
import { toast } from "@/components/ui";
import { appApi } from "@/lib/transport";
import { useAppSelector } from "@/lib/redux/hooks";
import type { DocumentViewerDoc } from "@/lib/redux/slices/appSettingsSlice";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { isTextDocType } from "@/lib/document-viewer";
import { PreviewSurface } from "./preview-surface";
import { DocumentRenderHost } from "./document-viewer/document-render-host";
import { MarkdownDocument } from "./document-viewer/markdown-document";
import { PdfDocument } from "./document-viewer/pdf-document";
import { DocumentViewerToolbar } from "./document-viewer/document-viewer-toolbar";
import { DocumentFallback } from "./document-viewer/document-fallback";
import { MediaDocument } from "./document-viewer/media-document";
import { documentPreviewLimit, isOutputMediaType } from "@mains/contracts/output-files";
import { documentOwnerMatchesBackend } from "../lib/document-lifecycle";

/** Each file owns its zoom, scroll containers and renderer for its open lifetime. */
export function DocumentViewerPanel() {
  const preview = usePreviewPanel();
  const groups = useAppSelector((state) => state.preview.byOwner);
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  return <>{Object.entries(groups).flatMap(([ownerKey, group]) => documentOwnerMatchesBackend(ownerKey, backendId) ? group.tabs.flatMap((tab) => tab.kind === "document"
    ? [<PreviewSurface key={tab.id} id={tab.id}
        selected={preview.isOpen && preview.ownerKey === ownerKey && preview.activeTab?.id === tab.id}>
        {active => <DocumentPreview currentDoc={tab.doc} active={active} />}
      </PreviewSurface>] : []) : [])}</>;
}

function DocumentPreview({ currentDoc, active }: { currentDoc: DocumentViewerDoc; active: boolean }) {
  // Restoring groups must not read every file from every chat at startup.
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  if (!visited && !active) return null;
  return <OpenedDocument currentDoc={currentDoc} active={active} />;
}

function OpenedDocument({ currentDoc, active }: { currentDoc: DocumentViewerDoc; active: boolean }) {
  const [zoom, setZoom] = useState(1);
  const [isSaving, setIsSaving] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  // "Save a copy": the viewer shows a file that lives in a run directory or a
  // workspace, and the user's own copy belongs wherever they say. Main owns the
  // native dialog; cancelling comes back as a null path, which is not an error.
  const saveCopy = async () => {
    if (!currentDoc || isSaving) return;
    setIsSaving(true);
    try {
      const res = await appApi.fileExplorer.saveFileAs(
        currentDoc.path,
        currentDoc.fileName,
      );
      if (!res.success) {
        toast.error(res.error ?? "Failed to save file");
        return;
      }
      if (res.data) toast.success(`Saved to ${res.data}`);
    } catch {
      toast.error("Failed to save file");
    } finally {
      setIsSaving(false);
    }
  };

  return <div data-document-viewer-panel="" hidden={!active} inert={!active}
    className="absolute inset-0 flex min-h-0 flex-col overflow-hidden" style={{ display: active ? undefined : "none" }}>
    <DocumentViewerToolbar doc={currentDoc} zoom={zoom} onZoomChange={setZoom}
      annotating={annotating && active} onToggleAnnotating={["pptx", "pdf", "docx"].includes(currentDoc.docType) && !currentDoc.path.startsWith("blob:") &&
        (currentDoc.byteSize === undefined || currentDoc.byteSize <= documentPreviewLimit(currentDoc.docType))
        ? () => setAnnotating((value) => !value) : undefined}
      isSaving={isSaving} onSaveCopy={currentDoc.runTextFile ? undefined : () => void saveCopy()} />
    {currentDoc.byteSize !== undefined && currentDoc.byteSize > documentPreviewLimit(currentDoc.docType) ? (
      <div className="relative flex-1">
        <DocumentFallback doc={currentDoc} message={`This file exceeds the ${documentPreviewLimit(currentDoc.docType) / (1024 * 1024)} MiB inline preview limit. Save a copy or open it in another app.`} />
      </div>
    ) : isOutputMediaType(currentDoc.docType) ? (
      <MediaDocument doc={currentDoc} active={active} />
    ) : isTextDocType(currentDoc.docType) ? (
      <MarkdownDocument path={currentDoc.path} docType={currentDoc.docType} runTextFile={currentDoc.runTextFile} />
    ) : currentDoc.docType === "pdf" ? (
      <PdfDocument doc={currentDoc} zoom={zoom} annotating={annotating && active} onExitAnnotation={() => setAnnotating(false)} />
    ) : (
      <DocumentRenderHost doc={{ ...currentDoc, docType: currentDoc.docType }} zoom={zoom}
        annotating={annotating && active} onExitAnnotation={() => setAnnotating(false)} />
    )}
  </div>;
}
