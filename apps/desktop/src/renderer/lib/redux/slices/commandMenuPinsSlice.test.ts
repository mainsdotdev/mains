import { describe, expect, it } from "vitest";
import reducer, { pinCommandMenuItem, unpinCommandMenuItem, type CommandMenuPin } from "./commandMenuPinsSlice";

describe("Search Mains pins", () => {
  const pin: CommandMenuPin = { id: "result:workspace:one", kind: "workspace", targetId: "one", title: "First workspace" };
  const pinFor = (owner: string, item: CommandMenuPin = pin) => pinCommandMenuItem({ owner, pin: item });

  it("keeps insertion order, deduplicates the same result and scopes removal to its owner", () => {
    let state = reducer(undefined, pinFor("backend-1"));
    const command = { id: "settings:appearance", kind: "command", title: "Appearance" } as const;
    state = reducer(state, pinFor("backend-1", command));
    state = reducer(state, pinFor("backend-1"));
    state = reducer(state, pinFor("backend-2"));
    expect(state.byOwner["backend-1"]).toEqual([pin, command]);
    state = reducer(state, unpinCommandMenuItem({ owner: "backend-1", id: pin.id }));
    expect(state.byOwner).toEqual({ "backend-1": [command], "backend-2": [pin] });
  });
});
