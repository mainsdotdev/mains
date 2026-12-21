import { useCallback, useContext } from "react";
import { useStore } from "react-redux";
import { OpenWorkspaceEditorPaneContext } from "@/components/layout/split/context";
import type { RootState } from "@/lib/redux";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  revealInEditor, setActiveTab, setEditorMinimized, setSelectedFile, setSelectedFileContent,
  type EditorRevealTarget,
} from "@/lib/redux/slices/workspaceSlice";
import type { FileNode } from "../types/file-explorer";

interface OpenOptions {
  reveal?: EditorRevealTarget;
  diffText?: string;
}

export function useOpenWorkspaceEditor() {
  const split = useContext(OpenWorkspaceEditorPaneContext);
  const store = useStore<RootState>();
  const dispatch = useAppDispatch();
  return useCallback((file: FileNode, options: OpenOptions = {}) => {
    if (file.type !== "file") return;
    const { activeWorkspaceId, selectedFile, fileContentError, activeTab, previousNonEditorTab } = store.getState().workspace;
    const splitEditor = split && activeWorkspaceId;
    const { diffText, reveal } = options;
    if (diffText !== undefined) {
      dispatch(setSelectedFile({ ...file, name: `${file.name}.diff`, extension: "diff" }));
      dispatch(setSelectedFileContent({ content: diffText, size: diffText.length, isBinary: false, encoding: "utf-8" }));
    } else {
      const alreadyOpen = selectedFile?.fullPath === file.fullPath && selectedFile.extension !== "diff";
      if (!alreadyOpen || (!splitEditor && !reveal) || fileContentError) dispatch(setSelectedFile(file));
      if (reveal) dispatch(revealInEditor(reveal));
    }
    if (split && activeWorkspaceId) {
      if (activeTab === "editor") dispatch(setActiveTab(previousNonEditorTab ?? "new-run"));
      dispatch(setEditorMinimized(false));
      split({ kind: "editor", id: activeWorkspaceId, title: diffText === undefined ? file.name : `${file.name}.diff` });
      return;
    }
    dispatch(setActiveTab("editor"));
  }, [dispatch, split, store]);
}
