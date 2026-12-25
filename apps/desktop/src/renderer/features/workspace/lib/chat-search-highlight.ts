import { chatSearchWordMatcher } from "@mains/contracts/search";
import type { RunEvent } from "../types";

export function chatSearchArtifactId(event: RunEvent | undefined): number | undefined {
  if (event?.type !== "artifact" || !["user-prompt", "report", "result"].includes(String(event.metadata?.kind))) return;
  const id = event.voiceArtifactId ?? Number(/^artifact-(\d+)$/.exec(event.id)?.[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function registerHighlight(name: string, ranges: Range[]) {
  const registry = globalThis.CSS?.highlights;
  if (!registry || !ranges.length) return;
  const highlight = registry.get(name) ?? new Highlight();
  ranges.forEach(range => highlight.add(range));
  registry.set(name, highlight);
  return () => {
    ranges.forEach(range => highlight.delete(range));
    if (!highlight.size) registry.delete(name);
  };
}

/** Highlight rendered Markdown without replacing its nodes or changing selection. */
export function highlightChatMatch(message: HTMLElement, query: string, occurrence: number) {
  const words = chatSearchWordMatcher(query);
  const document = message.ownerDocument;
  const content = message.querySelector("[data-chat-search-text]") ?? message;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  let active: Range | undefined;
  let index = 0;
  scan: for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest('button, [aria-hidden="true"]')) continue;
    for (const { start, end } of words(node.textContent ?? "")) {
      const selected = index++ === occurrence;
      if (!selected && ranges.length >= 300) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      if (selected) active = range;
      else ranges.push(range);
      if (active && ranges.length >= 300) break scan;
    }
  }
  const clearMatches = registerHighlight("mains-chat-search", ranges);
  const clearActive = registerHighlight("mains-chat-search-active", active ? [active] : []);
  return {
    target: active?.getBoundingClientRect?.() ?? message.getBoundingClientRect(),
    clear: () => {
      clearMatches?.();
      clearActive?.();
    },
  };
}
