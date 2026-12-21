import { useMemo, useState } from "react";
import { PatchDiff } from "@pierre/diffs/react";
import { useGetWorkspaceQuery } from "@/lib/redux/api";
import { normalizePatchForPatchDiff } from "../lib/patch-utils";
import type { ReviewDiffStyle } from "../lib/review-diff";
import { ImagePreviewModal } from "./image-preview-modal";
import { useLocalImageUrl } from "@/hooks/use-local-image-url";
import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import { DIFF_TYPOGRAPHY_STYLE, patchDiffOptions } from "@/lib/diff-style";
import { useDiffHighlighterReady } from "@/lib/diff-highlighter";
import { Button, Text } from "@/components/ui";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"]);

function isImagePath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.has(ext);
}

function ImageDiffView({ absPath, fileName }: { absPath: string; fileName: string }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = useLocalImageUrl(absPath);

  return (
    <div className="h-full overflow-auto px-2  ">
      <div className="mx-auto ">
        {error ? (
          <Text as="div" size="xs" tone="danger" className="rounded-xl border border-danger/30 bg-danger/5 px-4 py-3 break-all">
            <Text as="div" size="inherit" tone="inherit" weight="medium" className="mb-1">Image failed to load</Text>
            <div className="opacity-70">{error}</div>
            <div className="mt-1 font-mono opacity-60">{absPath}</div>
          </Text>
        ) : url ? (
          <Button
            type="button"
            onClick={() => setPreviewOpen(true)}
            className="block w-full overflow-hidden  cursor-pointer"
            title={absPath}
          >
            <img
              src={url}
              alt={fileName}
              className="w-full max-h-[70vh] object-contain"
              loading="lazy"
              onError={(e) => {
                setError(`Failed to load (src=${(e.currentTarget as HTMLImageElement).src})`);
              }}
            />
          </Button>
        ) : null}
        {previewOpen && url && (
          <ImagePreviewModal name={fileName} src={url} onClose={() => setPreviewOpen(false)} />
        )}
      </div>
    </div>
  );
}

interface DiffViewerProps {
  diffText: string;
  diffStyle?: ReviewDiffStyle;
  filename?: string;
  className?: string;
  workspaceId?: string;
  filePath?: string;
}

export function DiffViewer({
  diffText,
  diffStyle = "unified",
  className = "",
  workspaceId,
  filePath,
}: DiffViewerProps) {
  const isDarkMode = useIsDarkMode();
  // Don't mount PatchDiff before the highlighter is live — it renders nothing
  // and doesn't repaint when the highlighter lands, so the pane would stay
  // blank until an unrelated re-render (opening another file) revived it.
  const highlighterReady = useDiffHighlighterReady();

  const { currentData: workspace } = useGetWorkspaceQuery(workspaceId!, { skip: !workspaceId });

  const singleFilePatch = useMemo(
    () => normalizePatchForPatchDiff(diffText, filePath),
    [diffText, filePath],
  );

  if (isImagePath(filePath) && workspace?.rootPath && filePath) {
    const fileName = filePath.split("/").pop() ?? filePath;
    const absPath = `${workspace.rootPath.replace(/\/$/, "")}/${filePath}`;
    return (
      <div className={`h-full overflow-auto ${className}`}>
        <ImageDiffView key={absPath} absPath={absPath} fileName={fileName} />
      </div>
    );
  }

  return (
    <div className={`h-full overflow-auto ${className}`}>
      {!singleFilePatch.trim() ? (
        <Text as="div" size="xs" tone="subtle" className="px-4 py-3">No diff content to display.</Text>
      ) : !highlighterReady ? (
        <Text as="div" size="xs" tone="subtle" className="px-4 py-3 shine-text">Loading diff...</Text>
      ) : (
        <PatchDiff
          patch={singleFilePatch}
          style={DIFF_TYPOGRAPHY_STYLE}
          options={{ ...patchDiffOptions(isDarkMode), diffStyle }}
        />
      )}
    </div>
  );
}
