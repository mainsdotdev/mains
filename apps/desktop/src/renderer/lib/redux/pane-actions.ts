import { createAction } from "@reduxjs/toolkit";

export const transferRightPaneContext = createAction<{
  fromKey: string;
  toKey: string;
  workspaceViewKey?: string;
}>("appSettings/transferRightPaneContext");
