import { expect, it } from "vitest";
import reducer, { closePlaybookTab, openPlaybookTab, updatePlaybookTab } from "./playbooksSlice";

it("keeps open canvas views and last selection scoped to their backend and account", () => {
  const ownerKey = JSON.stringify(["local", "me"]);
  const teammate = JSON.stringify(["local", "teammate"]);
  const remote = JSON.stringify(["remote", "me"]);
  const first = { ownerKey, id: "a", title: "Brief" };
  let state = reducer(undefined, openPlaybookTab(first));
  state = reducer(state, openPlaybookTab({ ...first, ownerKey: remote }));
  state = reducer(state, openPlaybookTab({ ...first, ownerKey: teammate }));
  state = reducer(state, updatePlaybookTab({ ...first, patch: { pan: true, showGrid: false, selectedIds: ["step", "note"] } }));
  state = reducer(state, openPlaybookTab({ ownerKey, id: "b", title: "Report" }));
  state = reducer(state, openPlaybookTab({ ...first, title: "Renamed", runId: "last" }));
  expect(state.byOwner[ownerKey].tabs).toEqual([
    { id: "a", title: "Renamed", pan: true, showGrid: false, selectedIds: ["step", "note"], runId: "last" },
    { id: "b", title: "Report" },
  ]);
  expect(state.byOwner[ownerKey].lastId).toBe("a");
  state = reducer(state, closePlaybookTab(first));
  state = reducer(state, updatePlaybookTab({ ...first, patch: { pan: false } }));
  expect(state.byOwner[ownerKey]).toEqual({ tabs: [{ id: "b", title: "Report" }], lastId: "b" });
  for (const owner of [teammate, remote]) {
    expect(state.byOwner[owner]).toEqual({ tabs: [{ id: "a", title: "Brief" }], lastId: "a" });
  }
});
