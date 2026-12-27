import { useState, useSyncExternalStore } from "react";
import { SquareSpinner, toast, type DropdownAction } from "@/components/ui";
import { External, OpenWith } from "@/components/ui/icons";
import { nativeAppIconPng } from "@/lib/native-control-image";
import { useGetInstalledAppsQuery, type InstalledApp } from "@/lib/redux/api/shellApi";
import { getTransport, onTransportChange } from "@/lib/transport/registry";

export interface WorkspaceOpenWith {
  preload: () => void;
  loading: boolean;
  items: () => DropdownAction[];
}

async function openWorkspace(app: InstalledApp, rootPath: string) {
  try {
    if (app.id === "finder") await window.api.shell.openPath(rootPath);
    else await window.api.shell.openInApp(app.id, rootPath);
  } catch {
    toast.error(`Could not open the workspace in ${app.name}`);
  }
}

function openWithItems(rootPath: string, apps: InstalledApp[], loading: boolean): DropdownAction[] {
  const submenu: DropdownAction[] = apps.map(app => {
    const icon = app.icon;
    return {
      label: app.name, symbol: "arrow.up.right.square",
      nativeIcon: icon ? () => nativeAppIconPng(icon) : undefined,
      icon: icon ? <img src={icon} alt="" draggable={false} className="size-4 shrink-0 rounded-sm" />
        : <External className="size-4 shrink-0" />,
      onSelect: () => void openWorkspace(app, rootPath),
    };
  });
  if (loading) submenu.unshift({ label: "Detecting apps…", disabled: true, icon: <SquareSpinner className="size-3.5" /> });
  return submenu.length
    ? [{ label: "Open with", symbol: "arrow.up.forward.app", icon: <OpenWith className="size-3.5" />, submenu }]
    : [];
}

/** Share one app lookup across the list. Build the submenu only for the open row. */
export function useWorkspaceOpenWith() {
  const local = useSyncExternalStore(onTransportChange, () => getTransport().kind === "ipc");
  const [requested, setRequested] = useState(false);
  const { data: apps = [], isLoading } = useGetInstalledAppsQuery(undefined, { skip: !local || !requested });
  const preload = () => setRequested(true);

  return (rootPath?: string): WorkspaceOpenWith | undefined => {
    if (!local || !rootPath) return;
    return { preload, loading: isLoading, items: () => openWithItems(rootPath, apps, isLoading) };
  };
}
