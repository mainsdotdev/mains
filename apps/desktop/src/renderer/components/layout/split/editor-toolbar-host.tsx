import { createContext, useMemo, useState } from "react";

// Each editor keeps its own actions and live title when several editors
// share the workspace. Only the destination in the shell header moves.
export const EditorToolbarHost = createContext<HTMLDivElement | null | undefined>(undefined);

export function useEditorToolbarHost(title: string) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const header = useMemo(() => (
    <div ref={setHost} data-title={title}
      className="flex min-w-0 flex-1 items-center self-center empty:text-primary-700 dark:empty:text-primary-100 empty:truncate empty:pl-3 empty:text-s empty:font-medium empty:before:content-[attr(data-title)]" />
  ), [title]);
  return { host, header };
}
