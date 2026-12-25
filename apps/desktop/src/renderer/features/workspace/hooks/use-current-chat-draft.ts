import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { atlasPageMentionToken, type AtlasPageMention } from "@mains/contracts/atlas";
import type { UploadedFile } from "@/components/ui";
import type { ContextAtlasPageItem } from "../lib/composer-context";

export type ChatDraftAddition =
  | { kind: "page"; page: AtlasPageMention }
  | { kind: "link"; url: string }
  | { kind: "file"; file: File; type: UploadedFile["type"] };

interface CurrentChatDraft {
  accountId: string;
  liveAtlasPages: boolean;
  acceptsFiles: boolean;
  add(addition: ChatDraftAddition): void;
}

let current: CurrentChatDraft | null = null;
const listeners = new Set<() => void>();
const publish = (draft: CurrentChatDraft | null) => {
  current = draft;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const getCurrentChatDraft = () => current;

export function useCurrentChatDraft() {
  return useSyncExternalStore(subscribe, getCurrentChatDraft);
}

interface DraftProps {
  accountId?: string;
  ownerKey?: string;
  enabled: boolean;
  liveAtlasPages: boolean;
  goal: string;
  files: UploadedFile[];
  addContext(item: ContextAtlasPageItem): void;
  onGoalChange(goal: string): void;
  onFilesChange?(files: UploadedFile[]): void;
}

/** Register only the editable composer in the focused pane. The handle's
 * identity fences work that began before a chat or focus change. */
export function useRegisterCurrentChatDraft(props: DraftProps) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const { enabled, accountId, ownerKey, liveAtlasPages } = props;
  const acceptsFiles = !!props.onFilesChange;
  useLayoutEffect(() => {
    if (!enabled || !accountId || !ownerKey || ownerKey === "default") return;
    const draft: CurrentChatDraft = {
      accountId, liveAtlasPages, acceptsFiles,
      add(addition) {
        if (current !== draft) return;
        const input = latest.current;
        if (addition.kind === "file") {
          if (!input.onFilesChange) return;
          const { file, type } = addition;
          const files = [...input.files, { file, type, preview: type === "image" ? URL.createObjectURL(file) : undefined }];
          latest.current = { ...input, files };
          input.onFilesChange(files);
          return;
        }
        const token = addition.kind === "page" ? atlasPageMentionToken(addition.page.pageId) : addition.url;
        if (addition.kind === "page") input.addContext({ kind: "atlas-page", ...addition.page });
        if (input.goal.split(/\s+/).includes(token)) return;
        const separator = input.goal && !/\s$/.test(input.goal) ? " " : "";
        const goal = `${input.goal}${separator}${token} `;
        latest.current = { ...input, goal };
        input.onGoalChange(goal);
      },
    };
    publish(draft);
    return () => { if (current === draft) publish(null); };
  }, [enabled, accountId, ownerKey, liveAtlasPages, acceptsFiles]);
}
