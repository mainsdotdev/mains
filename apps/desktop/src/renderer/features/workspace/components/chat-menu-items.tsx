import type { ChatSection } from "@mains/contracts/chat-sections";
import type { DropdownAction } from "@/components/ui";
import { Archive, Close, Edit, List, Pin, Plus, Trash } from "@/components/ui/icons";

export interface ChatSectionActions {
  sections: readonly ChatSection[];
  onCreate: () => void;
  onMove: (sectionId: string | null) => void;
}

function sectionMenu(actions: ChatSectionActions, sectionId?: string | null): DropdownAction {
  const submenu: DropdownAction[] = actions.sections.map(section => ({
    label: section.name,
    icon: <List className="size-3.5 shrink-0" />,
    selected: section.id === sectionId,
    onSelect: () => { if (section.id !== sectionId) actions.onMove(section.id); },
  }));
  if (sectionId) {
    const current = actions.sections.find(section => section.id === sectionId);
    submenu.push({
      label: `Remove from ${current?.name ?? "section"}`, symbol: "xmark", icon: <Close className="size-3.5" />,
      onSelect: () => actions.onMove(null),
    });
  }
  if (submenu.length) submenu.push({ separator: true });
  submenu.push({ label: "New section…", symbol: "plus", icon: <Plus className="size-3.5" />, onSelect: actions.onCreate });
  return { label: "Section", symbol: "list.bullet", icon: <List className="size-3.5" />, submenu };
}

interface Options {
  isPinned: boolean;
  onTogglePin?: () => void;
  onRename: () => void;
  onArchive: () => void;
  onDelete: () => void;
  sectionId?: string | null;
  sectionActions?: ChatSectionActions;
  extra?: DropdownAction[];
}

export function chatMenuItems(options: Options): DropdownAction[] {
  const { isPinned, onTogglePin, onRename, onArchive, onDelete, sectionId, sectionActions, extra } = options;
  const items: DropdownAction[] = [
    { label: "Rename", symbol: "pencil", icon: <Edit className="size-3.5" />, onSelect: onRename },
  ];
  if (onTogglePin) items.push({
    label: isPinned ? "Unpin" : "Pin", symbol: isPinned ? "pin.slash" : "pin",
    icon: <Pin className="size-3.5" />, onSelect: onTogglePin,
  });
  if (sectionActions) items.push(sectionMenu(sectionActions, sectionId));
  if (extra?.length) items.push({ separator: true }, ...extra);
  items.push(
    { separator: true },
    { label: "Archive", symbol: "archivebox", icon: <Archive className="size-3.5" />, onSelect: onArchive },
    { label: "Delete", symbol: "trash", icon: <Trash className="size-3.5" />, danger: true, onSelect: onDelete },
  );
  return items;
}
