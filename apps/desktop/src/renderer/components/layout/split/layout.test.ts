import { describe, expect, it } from "vitest";
import { focusPane, hidePane, initialLayout, layoutForPreview, movePane, nextEditorKey, openPane, paneTracks, promoteEditor, visiblePanes, type Layout } from "./layout";

const notes = { kind: "page", id: "1", title: "Notes" } as const;
const book = { kind: "playbook", id: "1", title: "Weekly" } as const;
const two = openPane(initialLayout, notes);
const three = openPane(two, book);
const ids = (layout: Layout, width = 1250) => visiblePanes(layout, width).map(item => item.key);

describe("split layout", () => {
  it("keeps a promoted Atlas page on the same side of the browser", () => {
    const browser = openPane(initialLayout, { kind: "preview", id: "web" });
    const layout = openPane(browser, notes);
    expect(nextEditorKey(layout, "page")).toBe("page:1");
    const promoted = promoteEditor(layout, "page", notes.id);
    expect(ids(promoted)).toEqual(["preview:web", "main"]);
    expect(promoted.recent).toEqual(["preview:web", "main"]);
    expect(nextEditorKey(promoted, "page")).toBeUndefined();
    expect(promoteEditor(promoted, "page", undefined)).toBe(promoted);
  });

  it("promotes only the matching playbook and leaves the browser and same-id page in place", () => {
    const layout = openPane(openPane(two, { kind: "preview", id: "web" }), book);
    expect(nextEditorKey(layout, "playbook")).toBe("playbook:1");
    const promoted = promoteEditor(layout, "playbook", book.id);
    expect(ids(promoted)).toEqual(["page:1", "preview:web", "main"]);
    expect(nextEditorKey(promoted, "playbook")).toBeUndefined();
  });

  it("prefers a recent page and can restore a minimized one before returning to All", () => {
    const layout = openPane(two, { ...notes, id: "2" });
    expect(nextEditorKey(layout, "page")).toBe("page:2");
    expect(nextEditorKey(focusPane(layout, "page:1"), "page")).toBe("page:1");
    const parked = hidePane(two, "page:1");
    expect(nextEditorKey(parked, "page")).toBe("page:1");
    expect(promoteEditor(parked, "page", notes.id)).toEqual(initialLayout);
  });

  it("upgrades an old shared preview in position and parks the unselected tabs", () => {
    const saved: Layout = {
      panes: [{ key: "preview", kind: "preview", id: "chat" }, ...initialLayout.panes],
      recent: ["main", "preview"],
    };
    const tabs = [{ id: "file" }, { id: "link" }];
    const layout = layoutForPreview(saved, tabs, "link", true);
    expect(ids(layout)).toEqual(["preview:link", "main"]);
    expect(layout.panes.map(pane => pane.key)).toEqual(["preview:link", "main", "preview:file"]);
    expect(layoutForPreview(layout, tabs, "link", true)).toEqual(layout);
  });

  it("keeps the primary pane and appends each new editor once", () => {
    expect(ids(two)).toEqual(["main", "page:1"]);
    expect(ids(three)).toEqual(["main", "page:1", "playbook:1"]);
    const again = openPane(three, notes);
    expect(again.panes).toBe(three.panes);
    expect(again.recent.at(-1)).toBe("page:1");
  });

  it("resumes an unsent Mate draft and allows another chat after sending", () => {
    const mate = { kind: "mate", id: "mate", title: "Research" } as const;
    const draft = openPane(initialLayout, mate);
    expect(openPane(draft, mate)).toBe(draft);
    const sent = openPane(initialLayout, { ...mate, runId: "sent" });
    expect(ids(openPane(sent, mate))).toEqual(["main", "mate:mate", "mate:mate:1"]);
  });

  it("parks least recently used panes and restores the layout after a window resize", () => {
    const active = focusPane(three, "main");
    expect(ids(active, 684)).toEqual(["main"]);
    expect(ids(active, 685)).toEqual(["main", "playbook:1"]);
    expect(ids(active, 1030)).toEqual(ids(three));
    const four = openPane(active, { kind: "preview", id: "workspace" });
    expect(ids(four, 2500)).toEqual(["main", "playbook:1", "preview:workspace"]);
    expect(four.panes).toHaveLength(4);
    expect(ids(hidePane(four, "preview:workspace", true))).toEqual(ids(three));
  });

  it("reorders both directions, restores a minimized tab in place and never leaves an empty row", () => {
    const moved = movePane(three, "playbook:1", "main");
    expect(ids(moved)).toEqual(["playbook:1", "main", "page:1"]);
    expect(ids(movePane(moved, "playbook:1", "page:1"))).toEqual(ids(three));
    const minimized = hidePane(moved, "main");
    expect(ids(minimized)).toEqual(["playbook:1", "page:1"]);
    expect(ids(focusPane(minimized, "main"))).toEqual(ids(moved));
    expect(hidePane(hidePane(two, "main"), "page:1", true)).toEqual(initialLayout);
  });

  it("scales the space above minimum widths and reserves the gutters", () => {
    const halves = paneTracks(900, 2);
    expect(halves.map(t => t.size)).toEqual([447.5, 447.5]);
    expect(halves[1].style.left).toBe("calc(50% + 2.5px)");
    expect(paneTracks(1080, 3, [0, 0.6, 0.4]).map(t => t.size)).toEqual([340, 370, 360]);
    expect(paneTracks(685, 2, [0.7, 0.3]).map(t => t.size)).toEqual([340, 340]);
  });
});
