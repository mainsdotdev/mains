export interface FileEditorPane {
  kind: "editor";
  id: string;
  title: string;
}

export type WorkspacePane = FileEditorPane | { kind: "review"; id: string; title: string };

export interface WorkspaceChatPane {
  kind: "chat";
  id: string;
  title: string;
  workspaceId: string;
  spaceId: string;
  runId?: string;
  sideChatParentId?: string;
}

export type Companion = { id: string; title: string } & (
  | { kind: "mate"; runId?: string }
  | { kind: "playbook" }
  | { kind: "page" }
  | WorkspaceChatPane
  | WorkspacePane
);
export interface TerminalPane {
  kind: "terminal";
  id: string;
  instanceId?: string;
  title: string;
}

export type Pane = TerminalPane | { kind: "main" } | { kind: "preview"; id: string } | Companion;
export type Entry = Pane & { key: string };

// Keep the visual order independent from recency. A narrow window temporarily
// parks older panes without changing the user's order or explicit minimizations.
export interface Layout {
  panes: Entry[];
  recent: string[];
  ratios?: number[];
}

export const initialLayout: Layout = { panes: [{ kind: "main", key: "main" }], recent: ["main"] };
export const MIN_WIDTH = 340;
export const GAP = 5;

// The workspace owns these panes. The split layout stores their placement.
export function layoutWithWorkspacePane(
  layout: Layout, kind: WorkspacePane["kind"], entry: WorkspacePane | undefined, minimized: boolean,
): Layout {
  if (!entry && !layout.panes.some(pane => pane.kind === kind)) return layout;
  const key = entry && kind + ":" + entry.id;
  const panes = layout.panes.filter(pane => pane.kind !== kind || pane.key === key);
  if (entry && key) {
    const index = panes.findIndex(pane => pane.key === key);
    if (index < 0) panes.push({ ...entry, key });
    else {
      const existing = panes[index];
      if ("title" in existing && existing.title !== entry.title) panes[index] = { ...entry, key };
    }
  }
  const recent = layout.recent.filter(id => (!minimized || id !== key) && panes.some(pane => pane.key === id));
  if (!recent.length) recent.push("main");
  if (key && !minimized && !recent.includes(key)) recent.splice(recent.length - 1, 0, key);
  return { ...layout, panes, recent };
}

// The backend owns the shells. Preserve order and visibility for known ones,
// and park rediscovered sessions until explicitly restored (e.g. after reload).
export function layoutWithTerminals(layout: Layout, terminals: readonly TerminalPane[]): Layout {
  if (!terminals.length && !layout.panes.some(pane => pane.kind === "terminal")) return layout;
  const remaining = new Map(terminals.map(pane => [pane.id, pane]));
  const panes: Entry[] = [];
  const removed = new Set<string>();
  for (const pane of layout.panes) {
    if (pane.kind !== "terminal") {
      panes.push(pane);
      continue;
    }
    const current = remaining.get(pane.id);
    if (!current || current.instanceId !== pane.instanceId) {
      removed.add(pane.key);
      continue;
    }
    panes.push({ ...current, key: pane.key });
    remaining.delete(pane.id);
  }
  for (const pane of remaining.values()) panes.push({ ...pane, key: "terminal:" + pane.id });
  const recent = layout.recent.filter(key => !removed.has(key));
  return { ...layout, panes, recent: recent.length ? recent : ["main"] };
}

export function paneCapacity(width: number) {
  return Math.max(1, Math.min(3, Math.floor((width + GAP) / (MIN_WIDTH + GAP))));
}

export function visiblePanes(layout: Layout, width: number) {
  const count = paneCapacity(width);
  const visible = layout.recent.slice(-count);
  return layout.panes.filter(pane => visible.includes(pane.key));
}

export function focusPane(layout: Layout, key: string): Layout {
  if (layout.recent.at(-1) === key || !layout.panes.some(pane => pane.key === key)) return layout;
  return { ...layout, recent: [...layout.recent.filter(id => id !== key), key] };
}

export type EditorKind = Exclude<Companion["kind"], WorkspacePane["kind"] | "chat">;

// Prefer a visible editor of the same kind, then a minimized one before the library.
export function nextEditorKey(layout: Layout, kind: EditorKind) {
  const keys = new Set(layout.panes.filter(pane => pane.kind === kind).map(pane => pane.key));
  return [...layout.recent].reverse().find(key => keys.has(key)) ?? keys.values().next().value;
}

// The route now renders this editor. Retain its position relative to browser
// panes and retire the old main slot, including its focus history.
export function promoteEditor(layout: Layout, kind: Exclude<EditorKind, "mate">, id: string | undefined): Layout {
  const editor = id && layout.panes.find(pane => pane.kind === kind && pane.id === id);
  if (!editor) return layout;
  return promotePane(layout, editor.key);
}

export function promotePane(layout: Layout, key: string): Layout {
  const panes = layout.panes.filter(pane => pane.kind !== "main")
    .map(pane => pane.key === key ? initialLayout.panes[0] : pane);
  const recent = layout.recent.filter(id => id !== "main" && id !== key);
  return { ...layout, panes, recent: [...recent, "main"] };
}

export function openPane(layout: Layout, pane: Exclude<Pane, { kind: "main" }>): Layout {
  const base = pane.kind + ":" + pane.id;
  let key = base;
  if (pane.kind === "mate") {
    // Resume a pending draft, but start a fresh chat after the first send.
    const draft = layout.panes.find(item => item.kind === "mate" && item.id === pane.id && !item.runId);
    if (draft) return focusPane(layout, draft.key);
    let suffix = 1;
    while (layout.panes.some(item => item.key === key)) key = base + ":" + suffix++;
  }
  const existing = layout.panes.find(entry => entry.key === key ||
    (pane.kind === "chat" && pane.runId && entry.kind === "chat" && entry.runId === pane.runId));
  if (existing) return focusPane(layout, existing.key);
  return { ...layout, panes: [...layout.panes, { ...pane, key }], recent: [...layout.recent, key] };
}

export function hidePane(layout: Layout, key: string, close = false): Layout {
  const panes = close && key !== "main" ? layout.panes.filter(pane => pane.key !== key) : layout.panes;
  const recent = layout.recent.filter(id => id !== key);
  // Closing the last visible pane restores the primary route, never a blank view.
  return { ...layout, panes, recent: recent.length ? recent : ["main"] };
}

export const previewKey = (id: string) => "preview:" + id;

// A preview pane follows its resource through focus, draft handoff and reorder.
// Older saved layouts have a single "preview" slot whose id was the chat owner.
export function layoutForPreview(
  layout: Layout, tabs: readonly { id: string }[], activeId: string | null, open: boolean,
): Layout {
  const ids = new Set(tabs.map(tab => tab.id));
  const panes: Entry[] = [];
  const legacy = layout.panes.some(pane => pane.key === "preview");
  const keyFor = (key: string) => key === "preview" && activeId ? previewKey(activeId) : key;
  for (const pane of layout.panes) {
    if (pane.kind !== "preview") {
      panes.push(pane);
      continue;
    }
    const id = pane.key === "preview" ? activeId : pane.id;
    if (id && ids.delete(id)) panes.push({ kind: "preview", id, key: previewKey(id) });
  }
  const hadPreviews = panes.some(pane => pane.kind === "preview");
  if (open || hadPreviews || legacy) {
    for (const id of ids) panes.push({ kind: "preview", id, key: previewKey(id) });
  }
  const recent = layout.recent.map(keyFor).filter(key =>
    panes.some(pane => pane.key === key && (open || pane.kind !== "preview")));
  if (!recent.length) recent.push("main");
  if (open && activeId && tabs.some(tab => tab.id === activeId) && !recent.includes(previewKey(activeId))) {
    recent.push(previewKey(activeId));
  }
  return { ...layout, panes, recent };
}

export function lastPreviewId(layout: Layout, candidates?: ReadonlySet<string>): string | undefined {
  for (let index = layout.recent.length - 1; index >= 0; index--) {
    const key = layout.recent[index];
    if (!key.startsWith("preview:")) continue;
    const id = key.slice("preview:".length);
    if (!candidates || candidates.has(id)) return id;
  }
  return undefined;
}

export function movePane(layout: Layout, from: string, to: string): Layout {
  const panes = layout.panes.slice();
  const start = panes.findIndex(pane => pane.key === from);
  const end = panes.findIndex(pane => pane.key === to);
  if (start === end || start < 0 || end < 0) return layout;
  panes.splice(end, 0, ...panes.splice(start, 1));
  return { ...layout, panes };
}

// Animate percentages plus fixed gutters so window and sidebar resizes stay
// synchronous. The divider and pointer hit targets use the same tracks in px.
export function paneTracks(width: number, count: number, ratios?: number[]) {
  const shares = ratios?.length === count ? ratios : Array<number>(count).fill(1 / count);
  const reserved = count * MIN_WIDTH + (count - 1) * GAP;
  const length = (base: number, share: number) => `calc(${100 * share}% + ${base - reserved * share}px)`;
  let before = 0;
  return shares.map((share, index) => {
    const left = length(index * (MIN_WIDTH + GAP), before);
    before += share;
    return {
      size: MIN_WIDTH + share * (width - reserved),
      style: { left, width: length(MIN_WIDTH, share) },
    };
  });
}
