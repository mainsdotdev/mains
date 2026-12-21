import type { AppDispatch, RootState } from "@/lib/redux";
import { setContextItemsForKey } from "@/lib/redux/slices/workspaceSlice";
import { moveTransientUploadsToOwner } from "../hooks/use-transient-uploads";
import { withoutSubmittedContext } from "./composer-context";

/** Files follow an explicit provider choice. MCP sessions stay with their Space. */
export function moveDraftAttachments(from: string, to: string) {
  return (dispatch: AppDispatch, getState: () => RootState) => {
    const state = getState().workspace;
    if (from === to) return;
    // An asynchronous handoff can finish after the user has opened another Page.
    const source = state.composerContextKey === from ? state.contextItems : (state.contextItemsByKey[from] ?? []);
    const items = source.filter((item) => item.kind !== "mcp-app" && item.kind !== "appshot");
    if (items.length) {
      const destination = state.composerContextKey === to ? state.contextItems : (state.contextItemsByKey[to] ?? []);
      dispatch(setContextItemsForKey({ key: from, items: withoutSubmittedContext(source, items) }));
      dispatch(setContextItemsForKey({ key: to, items: [...destination, ...items] }));
    }
    moveTransientUploadsToOwner(from, to, { merge: true });
  };
}
