import { useId, useRef, useState, type CSSProperties } from "react";
import { ActionDropdown, Button, DropdownMenuItem } from "@/components/ui";
import { Keyboard, Relay, Settings, Sun } from "@/components/ui/icons";
import { AccountAvatar } from "@/features/settings/components/account-avatar";
import type { SettingsRouteId } from "@/features/settings/settings-sections";
import { useCapabilities } from "@/lib/platform";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { helpActions, HelpMenuItems } from "./help-menu";

interface SidebarProfileMenuProps {
  settingsActive: boolean;
  onSettingsClick: (section: SettingsRouteId) => void;
}

const profileLinks = [
  { section: "appearance", label: "Appearance", Icon: Sun, symbol: "sun.max" },
  { section: "backends", label: "Connect", Icon: Relay, symbol: "network" },
] as const;

const dividerClass = "mx-2 h-[0.5px] bg-primary-200/80 dark:bg-primary-700/60";

// Reuse the trigger's loaded photo. Match its circular object-cover crop at 16 pt @2x.
function profileIconPng(avatar: HTMLSpanElement | null) {
  const image = avatar?.querySelector("img");
  if (!image?.complete || image.crossOrigin !== "anonymous" || !image.naturalWidth || !image.naturalHeight) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return;
  const { naturalWidth: width, naturalHeight: height } = image;
  const side = Math.min(width, height);
  context.arc(16, 16, 16, 0, 2 * Math.PI);
  context.clip();
  context.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 32, 32);
  return canvas.toDataURL("image/png").split(",")[1];
}

export function SidebarProfileMenu({ settingsActive, onSettingsClick }: SidebarProfileMenuProps) {
  const capabilities = useCapabilities();
  const { currentData: account } = useGetAccountQuery();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const avatarRef = useRef<HTMLSpanElement>(null);
  const menuId = useId();
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const settingsShortcut = keyboardShortcutLabel(useKeyboardShortcutBinding("app.openSettings"));

  const displayName = account?.displayName?.trim();
  const profileLabel = displayName || "Profile";
  const close = () => setPosition(null);

  const openSettings = (section: SettingsRouteId) => {
    close();
    onSettingsClick(section);
  };

  const toggle = () => {
    const rect = avatarRef.current?.getBoundingClientRect();
    if (rect) setPosition(position ? null : { x: rect.left, y: rect.top - 8 });
  };

  return (
    <>
      <div
        className="pointer-events-none fixed bottom-(--nav-rail-inset) left-(--nav-rail-inset) z-(--z-panel) grid h-(--sidebar-bottom-row-height) w-(--nav-rail-size) place-items-center"
        style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
      >
        <Button
          ref={triggerRef}
          variant="bare"
          className="pointer-events-auto grid size-8.5 place-items-center rounded-xl text-primary-700 hover:bg-primary-300/20 dark:text-primary-300 dark:hover:bg-primary/10"
          tooltip={profileLabel}
          tooltipPosition="right"
          aria-label={displayName ? `Profile for ${displayName}` : "Profile"}
          aria-haspopup="menu"
          aria-expanded={!!position}
          aria-controls={position ? menuId : undefined}
          onClick={toggle}
        >
          <span ref={avatarRef}>
            <AccountAvatar avatarUrl={account?.avatarUrl} displayName={displayName} className="size-6 text-xt"
              forNativeMenu={capabilities.macWindowChrome} />
          </span>
        </Button>
      </div>
      {position && (
        <ActionDropdown
          key={account?.id}
          id={menuId}
          label="Profile"
          aboveBrowser
          items={[
            { label: profileLabel, symbol: "person.crop.circle", disabled: true,
              nativeIcon: async () => profileIconPng(avatarRef.current) },
            { separator: true },
            ...profileLinks.map(({ section, label, symbol }) => ({ label, symbol, onSelect: () => onSettingsClick(section) })),
            { separator: true },
            { label: "Help", disabled: true },
            ...(capabilities.windowChrome ? [{ label: "Keyboard Shortcuts", symbol: "keyboard", onSelect: () => onSettingsClick("shortcuts") }] : []),
            ...helpActions,
            { separator: true },
            { label: settingsShortcut ? `Settings  ${settingsShortcut}` : "Settings", symbol: "gearshape", onSelect: () => onSettingsClick("general") },
          ]}
          position={position}
          origin="bottom-left"
          openUpward
          onClose={close}
          triggerRef={triggerRef}
          surface="solid"
          className="ring-1 ring-primary-300/50 dark:ring-primary-800 [&_[role=menuitem]]:min-h-7 [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:py-1 [&_[role=menuitem]>svg:first-child]:size-3.5"
          scrollable
          minWidth={248}
        >
          <div className="flex max-w-59 items-center gap-2 px-2 py-1.5 text-s font-medium text-primary-900 dark:text-primary-50">
            <AccountAvatar avatarUrl={account?.avatarUrl} displayName={displayName} className="size-6 text-xt" />
            <span className="min-w-0 wrap-anywhere">{profileLabel}</span>
          </div>
          <div role="separator" className={dividerClass} />
          <div role="group" aria-label="Preferences" className="space-y-px">
            {profileLinks.map(({ section, label, Icon }) => (
              <DropdownMenuItem key={section} onClick={() => openSettings(section)}>
                <Icon className="size-4 shrink-0" aria-hidden />
                <span className="flex-1 text-left">{label}</span>
              </DropdownMenuItem>
            ))}
          </div>
          <div role="separator" className={dividerClass} />
          <div role="group" aria-labelledby={`${menuId}-help`} className="space-y-px">
            <div id={`${menuId}-help`} className="px-2 pt-0.5 text-xs font-medium text-primary-600 dark:text-primary-400">Help</div>
            {capabilities.windowChrome && (
              <DropdownMenuItem onClick={() => openSettings("shortcuts")}>
                <Keyboard className="size-4 shrink-0" aria-hidden />
                <span className="flex-1 text-left">Keyboard Shortcuts</span>
              </DropdownMenuItem>
            )}
            <HelpMenuItems onClose={close} />
          </div>
          <div role="separator" className={dividerClass} />
          <DropdownMenuItem onClick={() => openSettings("general")}>
            <Settings className="size-4 shrink-0" filled={settingsActive} aria-hidden />
            <span className="flex-1 text-left">Settings</span>
            {settingsShortcut && <span className="text-xs opacity-60" aria-hidden>{settingsShortcut}</span>}
          </DropdownMenuItem>
        </ActionDropdown>
      )}
    </>
  );
}
