/** Final Markdown removes the temporary word spans. Preserve a selection
 * inside this message only if its text and position still match afterward. */
export function captureMarkdownSelection(host: HTMLElement | null) {
  const selection = host?.ownerDocument.getSelection();
  if (!host || !selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (!host.contains(range.commonAncestorContainer)) return null;

  const before = range.cloneRange();
  before.selectNodeContents(host);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length;
  const selected = range.toString();
  const to = from + selected.length;
  const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;

  return () => {
    if (!selected || !host.isConnected || host.textContent?.slice(from, to) !== selected) return;
    if (selection.rangeCount && selection.getRangeAt(0).toString() === selected) return;
    const walker = host.ownerDocument.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let start: { node: Node; offset: number } | undefined;
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const end = offset + (node.nodeValue?.length ?? 0);
      if (!start && end > from) start = { node, offset: from - offset };
      if (start && end >= to) {
        if (backward) selection.setBaseAndExtent(node, to - offset, start.node, start.offset);
        else selection.setBaseAndExtent(start.node, start.offset, node, to - offset);
        return;
      }
      offset = end;
    }
  };
}
