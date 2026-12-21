import { useContext } from "react";
import { createPortal } from "react-dom";
import { EditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { Button, Text } from "@/components/ui";
import { NEUTRAL_ICON_CLASS } from "@/lib/icon-registry";
import { Star } from "@/components/ui/icons/space";
import type { AtlasPageAction } from "../lib/page-actions";
import { AtlasPageMenu } from "./atlas-page-menu";
import { AtlasPageIcon } from "./atlas-page-icon";

interface AtlasPageToolbarProps {
  title: string;
  icon?: string;
  isFavorite: boolean;
  trashed: boolean;
  collectionId: string | null;
  collections: { id: string; name: string }[];
  onFavorite: () => void;
  onAction: (action: AtlasPageAction) => void;
}

export function AtlasPageToolbar({
  title,
  icon,
  isFavorite,
  trashed,
  collectionId,
  collections,
  onFavorite,
  onAction,
}: AtlasPageToolbarProps) {
  const host = useContext(EditorToolbarHost);
  const toolbar = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2 pl-3">
      <span aria-current="page" className="flex min-w-0 items-center gap-2">
        <AtlasPageIcon icon={icon} className={NEUTRAL_ICON_CLASS} />
        <Text as="span" size="s" className="truncate font-medium">
          {title || "Untitled page"}
        </Text>
      </span>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="icon"
          aria-label={
            isFavorite ? "Remove page from favorites" : "Add page to favorites"
          }
          aria-pressed={isFavorite}
          tooltip={isFavorite ? "Remove from favorites" : "Favorite"}
          tooltipPosition="bottom"
          onClick={onFavorite}
        >
          <Star filled={isFavorite} className={isFavorite ? "text-accent" : ""} />
        </Button>
        <AtlasPageMenu
          tooltip="Page options"
          trashed={trashed}
          collectionId={collectionId}
          collections={collections}
          onAction={onAction}
        />
      </div>
    </div>
  );
  if (host === undefined) return toolbar;
  return host && createPortal(toolbar, host);
}
