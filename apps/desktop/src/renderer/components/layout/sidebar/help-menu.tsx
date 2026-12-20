import { BookOpen, Feed, External, Bug } from "@/components/ui/icons";
import { ActionDropdown, DropdownMenuItem } from "@/components/ui";

interface HelpMenuProps {
  isOpen: boolean;
  position: { x: number; y: number };
  onClose: () => void;
}

export default function HelpMenu({ isOpen, position, onClose }: HelpMenuProps) {
  const adjustedPosition = {
    x: Math.max(8, Math.min(position.x - 60, window.innerWidth - 220)),
    y: Math.max(8, position.y - 115),
  };

  return isOpen ? (
    <ActionDropdown label="Help" origin="bottom-left" position={adjustedPosition}
      onClose={onClose} minWidth={180} items={helpActions} aboveBrowser>
      <HelpMenuItems onClose={onClose} />
    </ActionDropdown>
  ) : null;
}

export const helpActions = [
  { label: "Docs", Icon: BookOpen, symbol: "book", url: "https://docs.mains.dev" },
  { label: "Changelog", Icon: Feed, symbol: "newspaper", url: "https://mains.dev/changelog" },
  { label: "Report a Bug", Icon: Bug, symbol: "ladybug", url: "https://github.com/mainsdotdev/mains/issues" },
].map(({ url, ...link }) => ({ ...link, onSelect: () => { void window.api.shell.openExternal(url); } }));

export function HelpMenuItems({ onClose }: { onClose: () => void }) {
  return helpActions.map(({ Icon, label, onSelect }) => (
    <DropdownMenuItem key={label} onClick={() => { onClose(); onSelect(); }}>
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="flex-1 text-left">{label}</span>
      <External className="size-3 text-primary-900 dark:text-primary-100" aria-hidden />
    </DropdownMenuItem>
  ));
}
