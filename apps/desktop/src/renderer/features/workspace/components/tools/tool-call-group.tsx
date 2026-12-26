import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { McpProgressLine, TOOL_ROW_TEXT, toPresentTense } from "./_shared";
import { ArrowUp, BrowserCursor } from "@/components/ui/icons";
import { prepareToolCalls } from "../../lib/group-tool-calls";
import { resolveTool } from "../../lib/resolve-tool";
import { summarizeToolCalls } from "../../lib/tool-group-summary";
import {
  normalizeSlug,
  renderPluginIcon,
  usePluginLogoMap,
} from "../../hooks";
import { ToolCallItem } from "./tool-call-item";
import type { EventGroup } from "../../lib/group-events";
import { Button } from "@/components/ui";
import { useTranscriptValue } from "../../lib/transcript-view-state";
import { useVisibleToolCalls } from "../../lib/tool-activity-presence";

const TOOL_GROUP_LABEL_TEXT =
  "text-primary-600 dark:text-primary-600 group-hover:text-primary-600 group-hover:dark:text-primary-200";

function ToolCallGroupImpl({ group }: { group: EventGroup }) {
  const [isExpanded, setIsExpanded] = useTranscriptValue("group-expanded", false);
  const [showTopFade, setShowTopFade] = useState(false);
  const [showBottomFade, setShowBottomFade] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const pluginLogos = usePluginLogoMap();
  // Fade the content itself so every host surface shows through unchanged.
  const scrollMask = `linear-gradient(to bottom, ${
    showTopFade ? "transparent, black 3rem" : "black"
  }, ${showBottomFade ? "black calc(100% - 3rem), transparent" : "black"})`;

  const updateScrollFades = useCallback(() => {
    const element = scrollContainerRef.current;
    if (!element) return;

    setShowTopFade(element.scrollTop > 1);
    const hasMoreBelow =
      element.scrollHeight - element.scrollTop - element.clientHeight > 1;
    setShowBottomFade(hasMoreBelow);
  }, []);

  useEffect(() => {
    if (!isExpanded) return;

    const frame = requestAnimationFrame(updateScrollFades);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateScrollFades);

    if (scrollContainerRef.current) observer?.observe(scrollContainerRef.current);
    if (scrollContentRef.current) observer?.observe(scrollContentRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [isExpanded, updateScrollFades]);

  // Preparation keeps the plan filtering and cumulative edit snapshots, but
  // every remaining invocation renders as a peer inside the main tool group.
  const toolEvents = prepareToolCalls(group.events);
  const toolCount = toolEvents.length;
  // Cumulative edit rows can represent several call ids. Track the original
  // identities too, while excluding calls rendered only in the plan summary.
  const visibleToolIds = useMemo(() => toolCount > 0 && (toolCount === 1 || isExpanded)
    ? group.events.filter((event) => resolveTool(event.content).groupKey !== "task-plan").map((event) => event.id)
    : [], [group.events, toolCount, isExpanded]);
  useVisibleToolCalls(visibleToolIds);

  // Single tool call: skip the outer group wrapper entirely.
  if (toolCount === 1) {
    return (
      <div>
        <ToolCallItem event={toolEvents[0]} isCompact={false} browserActivityTitle={group.browserActivityTitle} />
      </div>
    );
  }

  const toolSummary = group.browserActivityTitle ?? summarizeToolCalls(toolEvents);
  const toolIcons = new Map<string, React.ReactNode>();

  for (const event of toolEvents) {
    const resolved = resolveTool(event.content);
    const iconKey = resolved.vendorId
      ? `vendor:${normalizeSlug(resolved.vendorId)}`
      : `tool:${resolved.groupKey}`;

    if (toolIcons.has(iconKey)) continue;

    const pluginIcon = resolved.vendorId
      ? renderPluginIcon(
          pluginLogos.get(normalizeSlug(resolved.vendorId)),
          "size-4",
        )
      : null;
    toolIcons.set(iconKey, pluginIcon ?? resolved.icon);
  }

  return (
    <div className="mb-2">
      <Button
        aria-label={group.browserActivityTitle ? `Computer use, ${group.browserActivityTitle}` : undefined}
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((expanded) => !expanded)}
        className="group w-full flex items-center gap-0.5 mb-1 text-s font-sans cursor-pointer"
      >
        {/* `min-w-0` so the sentence truncates inside the row instead of
            pushing the chevron past the edge — the header now carries a
            clause per kind of work, not three short tool names. */}
        <div className="flex min-w-0 items-center transition-all duration-200">
          {/* Collapsing on `grid-template-columns` rather than `max-width` —
              the same trick `ToolCollapse` uses vertically. A max-width
              animation has to guess a cap (it was 5rem), and every pixel
              between the cap and the strip's real width is dead time: the
              strip sat still, then clipped in the last moment. `1fr` resolves
              to the strip's own width, whether that is one icon or three, so
              the whole 200ms is the actual shrink. */}
          <span
            aria-hidden="true"
            className={`grid shrink-0 overflow-hidden transition-[grid-template-columns,opacity,margin] duration-200 ease-out ${ isExpanded ? "mr-0 grid-cols-[0fr] opacity-0" : "mr-1 grid-cols-[1fr] opacity-100" } ${TOOL_ROW_TEXT}`}
          >
            <span className="flex min-w-0 items-center gap-1 overflow-hidden">
              {group.browserActivityTitle ? <BrowserCursor className="size-4" /> : Array.from(toolIcons.entries()).slice(0, 3).map(([key, icon]) => (
                <span
                  key={key}
                  className="flex size-4 items-center justify-center [&>svg]:size-4"
                >
                  {icon}
                </span>
              ))}
            </span>
          </span>
          <span className={`truncate ${TOOL_GROUP_LABEL_TEXT}`} title={group.browserActivityTitle}>{toolSummary}</span>
        </div>
        <ArrowUp
          className={`size-3.5 shrink-0 translate-y-px opacity-100 transition-all duration-200 group-hover:opacity-100 ${isExpanded ? "rotate-180" : "rotate-90"} ${TOOL_GROUP_LABEL_TEXT}`}
        />
      </Button>

      {!isExpanded && toolEvents.map((event) => event.metadata?.mcpProgress
        ? <McpProgressLine key={event.id} event={event} label={toPresentTense(resolveTool(event.content).displayName)} />
        : null)}

      <div className={`grid transition-all duration-200 ease-out ${isExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
        <div className="min-h-0 overflow-hidden">
          <div className="relative">
            <div
              ref={scrollContainerRef}
              onScroll={updateScrollFades}
              // Let wheel/trackpad scrolling reach the transcript at either
              // boundary, even when this list fills the floating chat.
              className="noscrollbar max-h-80 overflow-y-auto"
              style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask }}
            >
              <div ref={scrollContentRef} className="space-y-0.5">
                {isExpanded && toolEvents.map((event) => (
                  <ToolCallItem key={event.id} event={event} isCompact={false} />
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Memoized so a streamed token re-renders only the live tool group, not every
 * historical one. Relies on `reconcileEventGroups` keeping `group` referentially
 * stable for unchanged groups (see `group-events.ts`).
 */
export const ToolCallGroup = memo(ToolCallGroupImpl);

// Re-export for backwards compatibility
export { InfoGroup } from "./info-group";
export {
  groupEvents,
  reconcileEventGroups,
  isPlanToolCallGroup,
  toolEventPlanName,
  type EventGroup,
} from "../../lib/group-events";
