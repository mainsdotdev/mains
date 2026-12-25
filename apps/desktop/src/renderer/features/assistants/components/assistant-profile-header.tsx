import { useContext, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { isAssistantRobotShape, type Assistant } from "@mains/contracts/assistants";
import { ClosePaneButton } from "@/components/layout/split/close-pane-button";
import { PaneChromeContext } from "@/components/layout/split/context";
import { Button } from "@/components/ui";
import { ChevronLeft } from "@/components/ui/icons";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { cn } from "@/lib/cn";
import { AssistantAvatar } from "./assistant-avatar";
import { ArchivedMateBadge } from "./assignment-status-badge";
import { avatarDescription, type AssistantAvatarState } from "../lib/assistant-avatar-activity";
import "./assistant-profile.css";

export const ASSISTANT_PROFILE_TRIGGER_ID = "assistant-profile-trigger";

const restoreProfileFocus = new WeakSet<HTMLElement>();

function isDetailsIdentityClipped(trigger: HTMLElement) {
  const details = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  const avatar = details?.querySelector("[data-mate-profile-avatar]");
  const name = details?.querySelector("[data-mate-profile-name]");
  if (!avatar || !name) return true;
  const viewport = avatar.closest('[role="tabpanel"]')?.getBoundingClientRect();
  return !!viewport && (avatar.getBoundingClientRect().top < viewport.top || name.getBoundingClientRect().bottom > viewport.bottom);
}

export function transitionAssistantDetails(triggerId: string, update: () => void, { restoreFocus = false } = {}) {
  const trigger = document.getElementById(triggerId);
  const scope = trigger?.closest("[data-shell-header]")?.parentElement as
    (HTMLElement & { startViewTransition?(options: StartViewTransitionOptions): ViewTransition }) | null | undefined;
  const commit = () => {
    if (trigger && restoreFocus) restoreProfileFocus.add(trigger);
    update();
  };
  if (!trigger || !scope?.startViewTransition || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    commit();
    return;
  }
  const expanded = trigger.getAttribute("aria-expanded");
  const transition = scope.startViewTransition({
    types: expanded === "true" && isDetailsIdentityClipped(trigger) ? ["mate-profile", "mate-profile-return"] : ["mate-profile"],
    update: () => {
      if (!trigger.isConnected || trigger.getAttribute("aria-expanded") !== expanded) return;
      flushSync(commit);
      if (trigger.getAttribute("aria-expanded") !== expanded) return;

      // HashRouter schedules its commit as a React transition. Wait for the
      // header and details to swap before the browser captures the new frame.
      return new Promise<void>(resolve => {
        const finish = () => {
          observer.disconnect();
          window.clearTimeout(timeout);
          resolve();
        };
        const observer = new MutationObserver(finish);
        observer.observe(trigger, { attributes: true, attributeFilter: ["aria-expanded"] });
        const timeout = window.setTimeout(() => {
          transition.skipTransition();
          finish();
        }, 150);
      });
    },
  });
  void transition.ready.catch(() => {});
}

interface ProfileProps {
  assistant: Assistant;
  isPanelOpen: boolean;
  working?: boolean;
  avatarState?: AssistantAvatarState;
  onOpenDetails(): void;
}

export function AssistantProfileButton({ assistant, isPanelOpen, working, avatarState, onOpenDetails, panelId, triggerId, appearance = "header" }: ProfileProps & {
  panelId: string;
  triggerId: string;
  appearance?: "header" | "welcome";
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (button && !isPanelOpen && restoreProfileFocus.delete(button)) button.focus({ preventScroll: true });
  }, [isPanelOpen]);
  const triggerProps = {
    id: triggerId,
    hidden: isPanelOpen,
    "aria-label": `${assistant.name} profile`,
    "aria-expanded": isPanelOpen,
    "aria-controls": panelId,
    onClick: () => transitionAssistantDetails(triggerId, onOpenDetails),
  };
  if (appearance === "welcome") return <Button ref={trigger} {...triggerProps} variant="bare"
    className="rounded-md px-2 hover:underline focus-visible:underline underline-offset-4">{assistant.name}</Button>;

  return <Button ref={trigger} {...triggerProps} data-assistant-profile="" variant="bare"
    aria-description={assistant.isArchived ? "Archived Mate" : avatarState && avatarDescription[avatarState]}
    className="group/profile absolute top-(--mate-profile-offset) left-1/2 z-10 flex max-w-[min(60%,18rem)] -translate-x-1/2 flex-col items-center rounded-xl px-2 text-primary-900 dark:text-primary-100"
    style={{ WebkitAppRegion: "no-drag" } as CSSProperties}>
    <span data-mate-profile-avatar="" className="flex h-(--shell-header-height) items-center justify-center">
      <AssistantAvatar avatar={assistant.avatar} working={working && !assistant.isArchived} robotState={avatarState}
        animated={!assistant.isArchived} animateRobotState={!assistant.isArchived} seed={assistant.id}
        className={cn(isAssistantRobotShape(assistant.avatar.shape) ? "size-14" : "size-11", assistant.isArchived && "grayscale")} />
    </span>
    <span className="relative mt-px flex h-7.5 max-w-full items-center justify-center px-2.5">
      <span aria-hidden="true" className={cn(
        "absolute inset-0 rounded-full inset-ring-1 group-hover/profile:-inset-x-1.5 group-focus-visible/profile:-inset-x-1.5",
        "motion-safe:transition-[inset,background-color] motion-safe:duration-200 motion-safe:ease-out",
        "bg-primary-950/4 inset-ring-primary-950/6 group-hover/profile:bg-primary-950/7",
        "dark:bg-primary/6 dark:inset-ring-primary/7 dark:group-hover/profile:bg-primary/10",
      )} />
      {/* Center the name over half the chevron's slot while the arrow is hidden. */}
      <span className="flex min-w-0 translate-x-1.5 items-center gap-1.5 group-hover/profile:translate-x-0 group-focus-visible/profile:translate-x-0 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out">
        <span data-mate-profile-name="" className="truncate text-sm font-semibold">{assistant.name}</span>
        {assistant.isArchived && <ArchivedMateBadge />}
      </span>
      <ChevronLeft aria-hidden="true" className={cn(
        "-mr-1 size-4 shrink-0 rotate-180 text-primary-500 opacity-0 group-hover/profile:opacity-100 group-focus-visible/profile:opacity-100",
        "motion-safe:-translate-x-1 motion-safe:transition-[translate,opacity] motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover/profile:translate-x-0 motion-safe:group-focus-visible/profile:translate-x-0",
      )} />
    </span>
  </Button>;
}

function CloseMate({ title }: { title: string }) {
  const closeMate = useContext(PaneChromeContext)?.closeMate;
  return closeMate ? <ClosePaneButton title={title} onClose={closeMate} /> : null;
}

export function AssistantProfileHeader({ assistant, isPanelOpen, working, avatarState, pending, hideProfile, onOpenDetails }:
  Omit<ProfileProps, "assistant"> & { assistant?: Assistant; pending?: boolean; hideProfile?: boolean }) {
  const split = !!useContext(PaneChromeContext);
  const header = useMemo(() => hideProfile ? null : assistant ? (
    <AssistantProfileButton key={assistant.id} assistant={assistant} triggerId={ASSISTANT_PROFILE_TRIGGER_ID} panelId="assistant-info-panel"
      isPanelOpen={isPanelOpen} working={working} avatarState={avatarState} onOpenDetails={onOpenDetails} />
  ) : split && <span className="ml-2 self-center text-s font-medium text-primary-900 dark:text-primary-100">Mates</span>,
  [hideProfile, assistant, isPanelOpen, working, avatarState, onOpenDetails, split]);
  const close = useMemo(() => assistant && <CloseMate title={assistant.name} />, [assistant]);
  useSetMainHeader(header, pending, close);
  return null;
}
