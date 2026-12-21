import { useContext } from "react";
import { OpenWorkspaceReviewPaneContext } from "@/components/layout/split/context";
import { useAppDispatch } from "@/lib/redux/hooks";
import { openReviewTab } from "@/lib/redux/slices/workspaceSlice";

export function useOpenWorkspaceReview(workspaceId: string) {
  const dispatch = useAppDispatch();
  const openPane = useContext(OpenWorkspaceReviewPaneContext);
  return () => {
    if (openPane) openPane(workspaceId);
    else dispatch(openReviewTab());
  };
}
