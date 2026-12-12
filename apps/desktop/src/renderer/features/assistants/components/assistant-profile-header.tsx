import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { isAssistantRobotShape, type Assistant } from "@mains/contracts/assistants";
import { Button } from "@/components/ui";
import { ChevronLeft } from "@/components/ui/icons";
import { TabBackground } from "@/features/workspace/components/base-tab";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { cn } from "@/lib/cn";
import { AssistantAvatar } from "./assistant-avatar";
import { ArchivedMateBadge } from "./assignment-status-badge";
import { avatarDescription, type AssistantAvatarState } from "../lib/assistant-avatar-activity";

const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties;

function AssistantHeaderTab({ children, chatColumnRef }: {
  children: ReactNode;
  chatColumnRef?: RefObject<HTMLDivElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const track = trackRef.current;
    const chatColumn = chatColumnRef?.current;
    if (!track || !chatColumn) return;
    const syncWidth = () => {
      const width = chatColumn.getBoundingClientRect().width;
      track.style.width = width > 0 ? `${width}px` : "";
    };
    // Track the laid-out column on every frame of the panel transition and drag.
    syncWidth();
    const observer = new ResizeObserver(syncWidth);
    observer.observe(chatColumn, { box: "border-box" });
    return () => {
      observer.disconnect();
      track.style.width = "";
    };
  }, [chatColumnRef]);
  return <div ref={trackRef} data-assistant-header-track="" className="pointer-events-none absolute inset-y-0 left-0 flex w-full min-w-0 items-end justify-center">
    <div className="relative flex h-full min-w-0 max-w-[50%]">
      <TabBackground isActive />
      {children}
    </div>
  </div>;
}

export function AssistantProfileHeader({ assistant, chatColumnRef, isPanelOpen, working = false, avatarState, pending = false, onOpenDetails }: {
  assistant?: Assistant; isPanelOpen: boolean; working?: boolean; avatarState?: AssistantAvatarState; pending?: boolean; onOpenDetails(): void;
  chatColumnRef: RefObject<HTMLDivElement | null>;
}) {
  const header = useMemo(() => assistant ? (
    <AssistantHeaderTab chatColumnRef={chatColumnRef}>
      {/* Balance the avatar's transparent left edge while keeping the tab width fixed. */}
      <Button id="assistant-profile-trigger" variant="bare" aria-label={`${assistant.name} profile`} aria-expanded={isPanelOpen} aria-controls="assistant-info-panel" onClick={onOpenDetails}
        aria-description={assistant.isArchived ? "Archived Mate" : avatarState && avatarDescription[avatarState]}
        onKeyDown={event => { if (event.key === "Escape" && isPanelOpen) { event.preventDefault(); onOpenDetails(); } }}
        className="group/profile pointer-events-auto relative flex h-full min-w-0 items-center rounded-t-2xl rectangular-tabs:rounded-xl py-2 pl-5.5 pr-6.5 text-primary-900 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent dark:text-primary-100"
        style={noDrag}>
        <span className="flex min-w-0 items-center gap-2 transition-transform duration-200 ease-out motion-safe:group-hover/profile:-translate-x-1.5 motion-safe:group-focus-visible/profile:-translate-x-1.5 motion-safe:group-aria-expanded/profile:-translate-x-1.5 motion-reduce:transition-none">
          <AssistantAvatar avatar={assistant.avatar} working={working && !assistant.isArchived} robotState={avatarState}
            animated={!assistant.isArchived} animateRobotState={!assistant.isArchived} seed={assistant.id}
            className={cn(isAssistantRobotShape(assistant.avatar.shape) ? "size-7" : "size-6", assistant.isArchived && "grayscale")} />
          <span className="truncate text-sm font-medium">{assistant.name}</span>
          {assistant.isArchived && <ArchivedMateBadge />}
        </span>
        <span aria-hidden="true" className="pointer-events-none absolute right-3 flex motion-safe:-translate-x-1 items-center opacity-0 transition-[translate,opacity] duration-200 ease-out motion-safe:group-hover/profile:translate-x-1 group-hover/profile:opacity-100 motion-safe:group-focus-visible/profile:translate-x-1 group-focus-visible/profile:opacity-100 motion-safe:group-aria-expanded/profile:translate-x-1 group-aria-expanded/profile:opacity-100 motion-reduce:transition-none"><ChevronLeft className="size-4 rotate-180 text-primary-500" /></span>
      </Button>
    </AssistantHeaderTab>
  ) : null, [assistant, chatColumnRef, isPanelOpen, working, avatarState, onOpenDetails]);
  useSetMainHeader(header, false, pending);
  return null;
}
