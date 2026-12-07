import { useEffect, useState } from "react";
import type { UploadedFile } from "@/components/ui";
import { GLASS_EFFECTS_OFF_CLASS } from "@/lib/app-themes";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import type { AssistantBrowserChatContext, BrowserChatUpload, WorkspaceBrowserChatContext } from "../../shared/browser-chat-window";

type MirroredFields = "dark" | "glassEffects" | "themeCss" | "rootStyle" | "uploads" | "uploadsVersion";
type ChatContent = Omit<AssistantBrowserChatContext, MirroredFields> | Omit<WorkspaceBrowserChatContext, MirroredFields>;
const EMPTY_FILES: UploadedFile[] = [];

/** Publish the selected chat to the Electron window above the live browser view. */
export function useBrowserChatPublisher(content: ChatContent | null, files: UploadedFile[]) {
  const ownerKey = content?.ownerKey;
  const source = files?.length ? files : EMPTY_FILES;
  const [snapshot, setSnapshot] = useState<{
    ownerKey: string; version: number; uploads: BrowserChatUpload[];
  } | null>(null);
  useEffect(() => {
    if (!ownerKey || !source.length) return;
    let active = true;
    void serializeAttachments(source).then(uploads => {
      if (active) setSnapshot(previous => ({ ownerKey, uploads, version: (previous?.version ?? 0) + 1 }));
    }).catch(() => { /* Keep the original files in the main composer. */ });
    return () => { active = false; };
  }, [ownerKey, source]);

  // Workspace submissions can finish inside a hidden child. Mate sends belong
  // to the parent, so discard its mirror when leaving that conversation.
  const assistantOwner = content?.assistant ? ownerKey : undefined;
  useEffect(() => {
    if (!assistantOwner) return;
    return () => { void window.api.browserChat.publishContext(null); };
  }, [assistantOwner]);

  useEffect(() => {
    if (!content) return;
    const uploads = source.length && snapshot?.ownerKey === content.ownerKey ? snapshot : null;
    const publish = () => {
      void window.api.browserChat.publishContext({
        ...content,
        uploads: uploads?.uploads ?? [],
        uploadsVersion: uploads?.version ?? 0,
        dark: document.documentElement.classList.contains("dark"),
        glassEffects: !document.documentElement.classList.contains(GLASS_EFFECTS_OFF_CLASS),
        themeCss: document.getElementById("mains-app-theme")?.textContent ?? "",
        rootStyle: document.documentElement.style.cssText,
      });
    };
    publish();
    const observer = new MutationObserver(publish);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [content, snapshot, source]);
}
