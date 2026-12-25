import { useEffect } from "react";
import { useStore } from "react-redux";
import type { RootState } from "@/lib/redux";
import { appApi } from "@/lib/transport";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  setSelectedFileContent,
  setFileContentLoading,
  setFileContentError,
} from "@/lib/redux/slices/workspaceSlice";
import type {
  FileContentResponse,
  ServiceResponse,
} from "@/features/workspace/types/file-explorer";
import { isPreviewableImagePath } from "../lib/previewable-image";

interface SelectedFile {
  type: string;
  fullPath: string;
  extension?: string;
  name?: string;
}

export function useFileContentLoader(
  selectedFile: SelectedFile | null,
  rootPath: string | undefined,
) {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();

  useEffect(() => {
    if (
      !selectedFile ||
      selectedFile.type !== "file" ||
      !rootPath ||
      selectedFile.extension === "diff" ||
      isPreviewableImagePath(selectedFile.fullPath)
    ) {
      return;
    }

    let cancelled = false;
    const filePath = selectedFile.fullPath;
    const isCurrent = () => !cancelled && store.getState().workspace.selectedFile === selectedFile;

    async function loadFileContent() {
      dispatch(setFileContentLoading(true));
      dispatch(setFileContentError(null));

      try {
        const result: ServiceResponse<FileContentResponse> =
          await appApi.fileExplorer.readFileText({
            filePath,
          });

        if (!isCurrent()) return;

        if (result.success) {
          dispatch(setSelectedFileContent(result.data));
        } else {
          dispatch(setFileContentError(result.error));
        }
      } catch (err) {
        if (!isCurrent()) return;
        dispatch(
          setFileContentError(
            err instanceof Error ? err.message : "Unknown error",
          ),
        );
      }
    }

    loadFileContent();

    return () => {
      cancelled = true;
    };
  }, [selectedFile, rootPath, dispatch, store]);
}
