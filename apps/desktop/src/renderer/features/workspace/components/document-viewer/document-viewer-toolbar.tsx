import { Button, Text } from "@/components/ui";
import { RequestEdits } from "@/components/ui/icons";
import { PreviewToolbar } from "@/components/layout/preview-toolbar";
import { isTextDocType } from "@/lib/document-viewer";
import { isOutputMediaType } from "@mains/contracts/output-files";
import { clamp } from "@/lib/layout";
import type { DocumentViewerDoc } from "@/lib/redux/slices/appSettingsSlice";

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 0.1;

interface DocumentViewerToolbarProps {
  docType: DocumentViewerDoc["docType"];
  zoom: number;
  onZoomChange: (zoom: number) => void;
  annotating?: boolean;
  onToggleAnnotating?: () => void;
}

export function DocumentViewerToolbar({ docType, zoom, onZoomChange, annotating, onToggleAnnotating }: DocumentViewerToolbarProps) {
  if (isTextDocType(docType) || isOutputMediaType(docType)) return null;
  const changeZoom = (step: number) => onZoomChange(clamp(+(zoom + step).toFixed(2), ZOOM_MIN, ZOOM_MAX));

  return (
    <PreviewToolbar aria-label="Document tools">
      {onToggleAnnotating && <Button onClick={onToggleAnnotating}
        tooltip={annotating ? "Exit edit request mode" : "Request edits"} tooltipPosition="bottom"
        aria-pressed={!!annotating}
        className={`button-neutral border-0 inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium focus-visible:ring-2 focus-visible:ring-accent/40 ${annotating
          ? "text-accent"
          : "text-primary-900 dark:text-primary-100"}`}>
        <RequestEdits className="size-4 shrink-0" aria-hidden="true" />
        Request edits
      </Button>}
      <Text as="div" size="inherit" tone="muted" className="button-neutral ml-auto flex h-8 shrink-0 items-center gap-0.5 rounded-full border-0 px-0.5">
        <Button variant="icon" iconSize="sm" tooltip="Zoom out" tooltipPosition="bottom"
          onClick={() => changeZoom(-ZOOM_STEP)} disabled={zoom <= ZOOM_MIN} aria-label="Zoom out">
          <Text as="span" size="sm" tone="inherit" className="leading-none">−</Text>
        </Button>
        <Button tooltip="Reset zoom" tooltipPosition="bottom" onClick={() => onZoomChange(1)}
          className="min-w-10 px-1 text-xxs tabular-nums rounded-full cursor-pointer hover:bg-primary-200/60 dark:hover:bg-primary-800/60"
          aria-label="Reset zoom">
          {Math.round(zoom * 100)}%
        </Button>
        <Button variant="icon" iconSize="sm" tooltip="Zoom in" tooltipPosition="bottom"
          onClick={() => changeZoom(ZOOM_STEP)} disabled={zoom >= ZOOM_MAX} aria-label="Zoom in">
          <Text as="span" size="sm" tone="inherit" className="leading-none">+</Text>
        </Button>
      </Text>
    </PreviewToolbar>
  );
}
