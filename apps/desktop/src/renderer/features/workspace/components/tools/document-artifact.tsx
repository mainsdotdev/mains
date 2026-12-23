import { useSaveToAtlas } from "@/features/atlas/hooks/use-save-to-atlas";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Text,
  toast,
} from "@/components/ui";
import { ArrowUp, Download, Finder, Mains } from "@/components/ui/icons";
import { appApi } from "@/lib/transport";
import { useLazyGetAppsForFileQuery } from "@/lib/redux/api";
import { useDocumentViewer } from "@/hooks/use-document-viewer";
import { useCapabilities } from "@/lib/platform";
import { DOC_VIEWER_LABELS, type DocType } from "@/lib/document-viewer";
import { Globe } from "@/components/ui/icons/space";
import { documentPreviewLimit } from "@mains/contracts/output-files";
import { ARTIFACT_ACTION, ArtifactCard } from "./artifact-card";

/** Artifact card for a generated document or media file. Mirrors `ImageArtifact` but
 * opens in the in-app document viewer panel instead of an image preview modal. */
export function DocumentArtifact({
  runId,
  absPath,
  fileName,
  docType,
  byteSize,
}: {
  runId?: string;
  absPath: string;
  fileName: string;
  docType: DocType;
  byteSize?: number;
}) {
  const { open } = useDocumentViewer();
  const atlas = useSaveToAtlas();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number; anchorTop?: number }>({ x: 0, y: 0 });
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const [fetchApps, { data: handlerApps = [], isFetching }] =
    useLazyGetAppsForFileQuery();
  const { revealInFolder } = useCapabilities();

  useEffect(() => {
    if (menuOpen) void fetchApps(absPath, true);
  }, [menuOpen, absPath, fetchApps]);

  const openInMains = () => {
    setMenuOpen(false);
    open({ path: absPath, fileName, docType, byteSize });
  };

  const openMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (openBtnRef.current) {
      const r = openBtnRef.current.getBoundingClientRect();
      const menuWidth = 288;
      setMenuPos({ x: Math.max(8, r.right - menuWidth), y: r.bottom + 6, anchorTop: r.top - 6 });
    }
    setMenuOpen(true);
  };

  const openWithBundle = (bundleId: string) => {
    setMenuOpen(false);
    void window.api.shell.openFileWithBundle(absPath, bundleId);
  };

  const showInFinder = () => {
    setMenuOpen(false);
    void window.api.shell.showItemInFolder(absPath);
  };

  // Same action as the viewer panel's save button: main opens the native
  // dialog, a cancelled dialog comes back as a null path and says nothing.
  const saveCopy = async () => {
    setMenuOpen(false);
    try {
      const res = await appApi.fileExplorer.saveFileAs(absPath, fileName);
      if (!res.success) {
        toast.error(res.error ?? "Failed to save file");
        return;
      }
      if (res.data) toast.success(`Saved to ${res.data}`);
    } catch {
      toast.error("Failed to save file");
    }
  };

  return (
    <ArtifactCard
      kind={docType}
      name={fileName}
      subtitle={`${DOC_VIEWER_LABELS[docType]}${byteSize !== undefined && byteSize > documentPreviewLimit(docType) ? " · Too large for inline preview" : ""}`}
      title={absPath}
      onOpen={openInMains}
    >
      <Button
        ref={openBtnRef}
        type="button"
        onClick={openMenu}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={ARTIFACT_ACTION}
      >
        Open
        <ArrowUp className="size-3.5 rotate-180" />
      </Button>
      <DropdownMenu
        isOpen={menuOpen}
        aria-label="Document actions"
        position={menuPos}
        onClose={() => setMenuOpen(false)}
        minWidth={288}
        origin="right"
        className="w-72"
        scrollable
      >
        <DropdownMenuItem onClick={openInMains}>
          <Mains className="size-4 shrink-0" />
          Open in Mains
        </DropdownMenuItem>
        {runId && docType !== "video" && (
          <DropdownMenuItem
            disabled={atlas.saving}
            onClick={() => {
              setMenuOpen(false);
              void atlas.save(runId, absPath);
            }}
          >
            <Globe className="size-4 shrink-0" />
            Save to Atlas
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => void saveCopy()}>
          <Download className="size-4 shrink-0" />
          Save a copy…
        </DropdownMenuItem>
        {revealInFolder && (
          <DropdownMenuItem onClick={showInFinder}>
            <Finder className="size-4 shrink-0" />
            Show in Finder
          </DropdownMenuItem>
        )}
        {isFetching ? (
          <Text as="div" size="xs" tone="subtle" className="px-3 py-2">
            Loading applications…
          </Text>
        ) : (
          handlerApps.map((app) => (
            <DropdownMenuItem
              key={app.bundleId}
              onClick={() => openWithBundle(app.bundleId)}
            >
              {app.icon ? (
                <img
                  src={app.icon}
                  alt=""
                  draggable={false}
                  className="size-4 shrink-0 rounded-sm"
                />
              ) : null}
              <span className="min-w-0 flex-1 truncate text-left" title={`Open with ${app.name}`}>
                Open with {app.name}
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenu>
    </ArtifactCard>
  );
}
