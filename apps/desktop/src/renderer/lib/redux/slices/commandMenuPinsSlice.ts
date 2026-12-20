import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { AtlasKind } from "@mains/contracts/atlas";

export type CommandMenuPin = {
  id: string;
  title: string;
  subtitle?: string | null;
} & (
  | { kind: "command" }
  | { kind: "workspace"; targetId: string }
  | { kind: "run"; targetId: string }
  | { kind: "document"; runId: string; artifactId: number }
  | { kind: "atlas"; atlasKind: AtlasKind; targetId: string }
  | { kind: "mate"; targetId: string }
  | { kind: "playbook"; targetId: string }
);

export interface CommandMenuPinsState {
  byOwner: Record<string, CommandMenuPin[]>;
}

const initialState: CommandMenuPinsState = { byOwner: {} };

const commandMenuPins = createSlice({
  name: "commandMenuPins",
  initialState,
  reducers: {
    pinCommandMenuItem(state, { payload }: PayloadAction<{ owner: string; pin: CommandMenuPin }>) {
      const { owner, pin } = payload;
      const pins = state.byOwner[owner] ??= [];
      if (!pins.some(item => item.id === pin.id)) pins.push(pin);
    },
    unpinCommandMenuItem(state, { payload }: PayloadAction<{ owner: string; id: string }>) {
      const { owner, id } = payload;
      const pins = state.byOwner[owner];
      if (pins) state.byOwner[owner] = pins.filter(item => item.id !== id);
    },
  },
});

export const { pinCommandMenuItem, unpinCommandMenuItem } = commandMenuPins.actions;
export default commandMenuPins.reducer;
