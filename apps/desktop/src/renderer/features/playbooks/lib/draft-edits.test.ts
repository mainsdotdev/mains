import { describe, expect, it } from "vitest";
import { PLAYBOOK_EDIT_LIMIT, type PlaybookDraft } from "@mains/contracts/playbooks";
import { moveEdit, recordEdit, startEdits, undoFileIds } from "./draft-edits";

const initial: PlaybookDraft = { title: "Report", steps: [], annotations: [] };

describe("Playbook draft edits", () => {
  it("keeps one checkpoint per gesture and ignores duplicate measurements and cancelled changes", () => {
    const group = Symbol();
    const start = startEdits(initial);
    const first = recordEdit(start, { ...initial, title: "R" }, group);
    const second = recordEdit(first, { ...initial, title: "Results" }, group);
    expect(second.past).toEqual([initial]);
    expect(recordEdit(second, structuredClone(second.present))).toBe(second);
    expect(recordEdit(second, initial, group).past).toEqual([]);
    const undo = moveEdit(second, "undo");
    expect(moveEdit(undo, "undo")).toBe(undo);
    expect(moveEdit(undo, "redo").present).toEqual(second.present);
    expect(recordEdit(undo, { ...initial, title: "Another" }).future).toEqual([]);
  });

  it("bounds checkpoints and shares unchanged drawings across them", () => {
    const draft: PlaybookDraft = { ...initial, annotations: [{ id: "ink", kind: "drawing", brush: "pen", color: "blue",
      size: "medium", x: 1, y: 2, width: 100, height: 90, points: [[1, 2], [18, 29]] }] };
    let edits = startEdits(draft);
    for (let i = 0; i < PLAYBOOK_EDIT_LIMIT + 3; i++) {
      edits = recordEdit(edits, { ...structuredClone(draft), title: String(i) });
    }
    expect(edits.past).toHaveLength(PLAYBOOK_EDIT_LIMIT);
    expect(edits.past[0].title).toBe("2");
    expect(edits.past.every(item => item.annotations === draft.annotations)).toBe(true);
  });

  it("retains original files on both sides of the cursor and releases a discarded redo", () => {
    const withFile = (fileId: string): PlaybookDraft => ({ ...initial, steps: [
      { id: "doc", kind: "document", fileId, name: "file.txt", byteSize: 30, x: 0, y: 0, links: [] },
    ] });
    let edits = startEdits(withFile("a"));
    edits = recordEdit(edits, withFile("b"));
    edits = recordEdit(edits, withFile("c"));
    const undo = moveEdit(edits, "undo");
    expect(undoFileIds(undo)).toEqual(["a", "c"]);
    expect(undoFileIds(recordEdit(undo, initial))).toEqual(["a", "b"]);
  });
});
