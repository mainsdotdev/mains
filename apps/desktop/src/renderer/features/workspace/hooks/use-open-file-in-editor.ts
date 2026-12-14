import { useCallback } from "react";
import { useStore } from "react-redux";
import type { RootState } from "@/lib/redux";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import {
  revealInEditor,
  setSelectedFile,
  setActiveTab,
} from "@/lib/redux/slices/workspaceSlice";
import { useGetWorkspaceQuery } from "@/lib/redux/api";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useDocumentViewer } from "@/hooks/use-document-viewer";
import { classifyDocType } from "@/lib/document-viewer";
import { selectSessionRunId } from "@/features/workspace/components/session-panel/select-session-run";
import { appApi } from "@/lib/transport";
import { toast } from "@/components/ui";
import { useReplicaView } from "@/hooks/use-replica-view";
import { fileBasename, fileHrefPath, isAbsoluteFilePath } from "@/lib/file-path";
import type {
  DirEntry,
  FileNode,
  ServiceResponse,
} from "@/features/workspace/types/file-explorer";
import { isOutputMediaType } from "@mains/contracts/output-files";
import { ANTIGRAVITY_ARTIFACT_DIRECTORY } from "@mains/contracts/runs";

/**
 * Opens a file the user clicked — a link in agent markdown, a tool card's path,
 * a changed-files row. Accepts absolute or workspace-relative paths.
 * Agent-written references are unreliable (bare filenames, stale or wrong
 * directory prefixes), so a path that doesn't exist on disk falls back to
 * locating the file in the workspace by basename, preferring the match whose
 * path ends with the referenced relative path.
 *
 * Where it opens depends on the mode: Developer has an editor tab, the
 * tab-less modes don't, so there the file goes to the OS. Every path that
 * fails says so — a click that silently does nothing reads as a broken app.
 */
export function useOpenFileInEditor() {
  const replica = useReplicaView();
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const { showTabs } = useModeConfig();
  const { open: openDocument } = useDocumentViewer();
  const workspaceId = useAppSelector(
    (s) => s.workspace.activeWorkspaceId,
  );
  const { data: workspace } = useGetWorkspaceQuery(workspaceId || "", {
    skip: !workspaceId,
  });
  const workspaceRoot = workspace?.rootPath;
  const sessionRunId = useAppSelector((s) => selectSessionRunId(s.workspace));

  return useCallback(
    async (filePath: string, line?: number) => {
      const reference = filePath?.trim() ?? "";
      const trimmed = /^file:/i.test(reference) ? fileHrefPath(reference) : reference;
      if (!trimmed) return;
      if (replica) {
        const docType = classifyDocType(trimmed, true);
        if (!replica.runId || !docType) { toast.error(`This file is available on ${replica.label}`); return; }
        try {
          const result = await appApi.runArtifacts.resolveFilePath({ runId: replica.runId, sourcePath: trimmed });
          if (!result.success) throw new Error(result.error);
          openDocument({ path: result.data, fileName: fileBasename(trimmed), docType });
        } catch (error) { toast.error(error instanceof Error ? error.message : `File available on ${replica.label}`); }
        return;
      }

      // Workspace-less runs (work, chat) still have a directory their files
      // live in — agents write bare filenames into their answers, and without
      // a base there is nothing to resolve them against.
      let rootPath = workspaceRoot;
      if (!rootPath && sessionRunId) {
        try {
          const res = await appApi.runs.getExecutionRoot(sessionRunId);
          if (res.success) rootPath = res.data ?? undefined;
        } catch {
          // Leave rootPath unset; resolution falls through to the toast.
        }
      }

      const open = (absolutePath: string) => {
        const name = fileBasename(absolutePath);
        const dotIdx = name.lastIndexOf(".");
        const extension = dotIdx > 0 ? name.slice(dotIdx + 1) : undefined;
        const docType = classifyDocType(absolutePath, true);
        if (docType && (!showTabs || isOutputMediaType(docType))) {
          openDocument({ path: absolutePath, fileName: name, docType });
          return;
        }
        if (!showTabs) {
          void window.api.shell.openPath(absolutePath);
          return;
        }
        const node: FileNode = {
          name,
          fullPath: absolutePath,
          type: "file",
          extension,
        };
        const { selectedFile, fileContentError } = store.getState().workspace;
        const fileAlreadyOpen = selectedFile?.fullPath === absolutePath && selectedFile.extension !== "diff";
        if (line === undefined || !fileAlreadyOpen || fileContentError) {
          dispatch(setSelectedFile(node));
        }
        if (line !== undefined) {
          dispatch(revealInEditor({ fullPath: absolutePath, line, start: 0, end: 0 }));
        }
        dispatch(setActiveTab("editor"));
      };

      const fileExists = async (p: string): Promise<boolean> => {
        try {
          const res = await appApi.fileExplorer.getPathInfo(p);
          return res.success && res.data.isFile;
        } catch {
          return false;
        }
      };

      const openRunMarkdown = async (runId: string): Promise<boolean> => {
        const source = { runId, filePath: reference };
        try {
          const result = await appApi.runs.readTextFile(source);
          if (!result.success) return false;
          openDocument({ path: trimmed, fileName: result.data.fileName, docType: "md", runTextFile: source });
          return true;
        } catch {
          return false;
        }
      };

      const absolute = isAbsoluteFilePath(trimmed);
      const markdownRunId = classifyDocType(trimmed) === "md" ? sessionRunId : null;
      // Antigravity links point outside the workspace, so the session reader
      // should get the first attempt before a workspace probe rejects the path.
      const runMarkdownFirst = absolute &&
        trimmed.replace(/\\/g, "/").includes(`/${ANTIGRAVITY_ARTIFACT_DIRECTORY}/`);
      if (markdownRunId && runMarkdownFirst && await openRunMarkdown(markdownRunId)) return;

      // 1. Direct resolution — absolute as-is, relative against the root.
      const cleaned = trimmed.replace(/^\.\//, "");
      const direct = absolute
        ? trimmed
        : rootPath
          ? `${rootPath.replace(/[\\/]$/, "")}/${cleaned}`
          : null;
      if (direct && (await fileExists(direct))) {
        open(direct);
        return;
      }

      // A relative Markdown link may name a file in the conversation's directory.
      if (markdownRunId && !runMarkdownFirst && await openRunMarkdown(markdownRunId)) return;

      // 2. Locate by basename anywhere in the workspace. Workspace-less runs
      // (work, chat) have no tree to search, so they end at the toast below.
      const basename = fileBasename(cleaned);
      if (rootPath) {
        try {
          const result: ServiceResponse<DirEntry[]> =
            await appApi.fileExplorer.searchFiles({
              rootPath,
              query: basename,
              max: 50,
            });
          if (result.success) {
            const candidates = result.data.filter((e) => e.name === basename);
            const best =
              candidates.find((e) => e.fullPath.replace(/\\/g, "/").endsWith(`/${cleaned.replace(/\\/g, "/")}`)) ??
              candidates[0];
            if (best) {
              open(best.fullPath);
              return;
            }
          }
        } catch {
          // Search failure falls through to the not-found toast.
        }
      }

      toast.error(`File not found: ${basename}`);
    },
    [dispatch, store, workspaceRoot, sessionRunId, showTabs, openDocument, replica],
  );
}
