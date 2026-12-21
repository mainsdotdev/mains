import type { ReactNode } from "react";
import {
  Clipboard,
  Clock,
  Ellipsis,
  Export,
  Import,
  ProjectFolder,
  Trash,
} from "@/components/ui/icons";
import type { AtlasPageAction } from "../lib/page-actions";
import { AtlasMenu } from "./atlas-menu";

export function AtlasPageMenu({
  trashed,
  collectionId,
  collections,
  onAction,
  label = "Page options",
  tooltip,
  className = "size-6 rounded-lg text-primary-500 hover:bg-primary/5",
  trigger = <Ellipsis className="size-4" />,
  side = "bottom",
}: {
  trashed: boolean;
  collectionId: string | null;
  collections: { id: string; name: string }[];
  onAction: (action: AtlasPageAction) => void;
  label?: string;
  tooltip?: string;
  className?: string;
  trigger?: ReactNode;
  side?: "bottom" | "right";
}) {
  return (
    <AtlasMenu label={label} tooltip={tooltip} className={className} trigger={trigger} side={side}
      actions={() => [
        { label: "Copy page contents", symbol: "doc.on.doc", icon: <Clipboard className="size-4" />,
          onSelect: () => onAction({ type: "copy" }) },
        { label: "Export", symbol: "square.and.arrow.up", icon: <Export className="size-4" />, submenu: [
          { label: "Markdown", onSelect: () => onAction({ type: "export", format: "markdown" }) },
          { label: "JSON", onSelect: () => onAction({ type: "export", format: "json" }) },
        ] },
        { label: "Import", symbol: "square.and.arrow.down", icon: <Import className="size-4" />,
          disabled: trashed, onSelect: () => onAction({ type: "import" }) },
        { label: "Page history", symbol: "clock", icon: <Clock className="size-4" />,
          onSelect: () => onAction({ type: "history" }) },
        { label: "Move to", symbol: "folder", icon: <ProjectFolder className="size-4" />,
          submenu: [{ id: "", name: "No project" }, ...collections].map(collection => ({
            label: collection.name, disabled: trashed, selected: (collectionId ?? "") === collection.id,
            onSelect: () => onAction({ type: "move", collectionId: collection.id || null }),
          })) },
        { label: "Move to Trash", symbol: "trash", icon: <Trash className="size-4" />,
          disabled: trashed, danger: true, onSelect: () => onAction({ type: "trash" }) },
      ]} />
  );
}
