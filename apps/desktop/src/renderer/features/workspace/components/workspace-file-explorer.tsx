import { useCallback, useEffect, useMemo } from "react";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  addContextItem,
  toggleExplorerPath,
  expandExplorerPaths,
  collapseAllExplorerPaths,
  type EditorRevealTarget,
} from "@/lib/redux/slices/workspaceSlice";
import { useOpenWorkspaceEditor } from "../hooks/use-open-workspace-editor";
import type { FileNode } from "../types/file-explorer";
import { FileExplorer } from "./file-explorer";

interface WorkspaceFileExplorerProps {
  rootPath: string;
  onFileOpen?: () => void;
  listClassName?: string;
}

/** Both workspace panels share the selection, folder expansion and editor. */
export function WorkspaceFileExplorer({
  rootPath,
  onFileOpen,
  listClassName,
}: WorkspaceFileExplorerProps) {
  const dispatch = useAppDispatch();
  const openEditor = useOpenWorkspaceEditor();
  const selectedFile = useAppSelector((state) => state.workspace.selectedFile);
  const explorerExpandedPaths = useAppSelector(
    (state) => state.workspace.explorerExpandedPaths,
  );
  const expandedPathSet = useMemo(
    () => new Set(explorerExpandedPaths),
    [explorerExpandedPaths],
  );
  const handleToggleExpand = useCallback(
    (path: string) => {
      dispatch(toggleExplorerPath(path));
    },
    [dispatch],
  );
  const handleCollapseAll = useCallback(() => {
    dispatch(collapseAllExplorerPaths());
  }, [dispatch]);

  // Reveal the selected file: expand its ancestor folders no matter how it
  // was opened (tree click, file search, "@" menu, diff link).
  useEffect(() => {
    const fullPath = selectedFile?.fullPath;
    if (!fullPath || !rootPath) return;
    const root = rootPath.replace(/\/$/, "");
    if (!fullPath.startsWith(`${root}/`)) return;
    const parts = fullPath.slice(root.length + 1).split("/").slice(0, -1);
    if (parts.length === 0) return;
    const ancestors: string[] = [];
    let acc = root;
    for (const part of parts) {
      acc = `${acc}/${part}`;
      ancestors.push(acc);
    }
    dispatch(expandExplorerPaths(ancestors));
  }, [selectedFile?.fullPath, rootPath, dispatch]);

  const handleFileSelect = useCallback(
    (node: FileNode, reveal?: EditorRevealTarget) => {
      openEditor(node, { reveal });
      onFileOpen?.();
    },
    [onFileOpen, openEditor],
  );

  const handleAddToContext = useCallback(
    (node: FileNode) => {
      dispatch(addContextItem({ kind: "file", ...node }));
    },
    [dispatch],
  );

  return (
    <FileExplorer
      rootPath={rootPath}
      onFileSelect={handleFileSelect}
      onAddToContext={handleAddToContext}
      selectedPath={selectedFile?.fullPath ?? null}
      expandedPaths={expandedPathSet}
      onToggleExpand={handleToggleExpand}
      onCollapseAll={handleCollapseAll}
      listClassName={listClassName}
      className="flex-1 min-h-0"
    />
  );
}
