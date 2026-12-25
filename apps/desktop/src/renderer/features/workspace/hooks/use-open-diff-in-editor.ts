import { useCallback } from "react";
import { fileBasename } from "@/lib/file-path";
import { useOpenWorkspaceEditor } from "./use-open-workspace-editor";

export function useOpenDiffInEditor() {
  const openEditor = useOpenWorkspaceEditor();
  return useCallback((fullPath: string, diffText: string) => {
    openEditor({ name: fileBasename(fullPath), fullPath, type: "file" }, { diffText });
  }, [openEditor]);
}
