import assert from "node:assert/strict";
import test from "node:test";

import { codexForkTargets, transcriptActionState } from "../src/lib/transcript-actions.ts";

test("fork targets select each completed reply, including inherited history, and ignore unverified turns", () => {
  const item = (key, turnId) => ({ key, kind: "response", turnId, forkableReply: true });
  const targets = codexForkTargets([
    { ...item("inherited"), forkTurnId: "original" }, item("progress", 1), item("first", 1),
    item("second", 2), item("unverified", 3), item("active", 4),
  ], [1, 2, 3, 4].map((id) => ({ id, status: id === 4 ? "active" : "completed",
    metadata: id === 3 ? {} : { providerTurnId: `turn-${id}` } })));
  assert.deepEqual([...targets], [["inherited", "original"], ["first", "turn-1"], ["second", "turn-2"]]);
});

const settledTurn = [
  { kind: "prompt", key: "prompt-1" },
  { kind: "response", key: "response-1" },
];

test("keeps the previous response actions stable while a local continuation starts", () => {
  assert.deepEqual(
    transcriptActionState(settledTurn, {
      runIsLive: true,
      hasLocalContinuation: true,
    }),
    { liveResponseKey: null, forkKey: "response-1" },
  );
});

test("hides only the response currently streaming and preserves the prior fork point", () => {
  assert.deepEqual(
    transcriptActionState(
      [
        ...settledTurn,
        { kind: "prompt", key: "prompt-2" },
        { kind: "response", key: "response-2" },
      ],
      { runIsLive: true, hasLocalContinuation: false },
    ),
    { liveResponseKey: "response-2", forkKey: "response-1" },
  );
});

test("moves the fork point to the latest response only after the run settles", () => {
  assert.deepEqual(
    transcriptActionState(
      [
        ...settledTurn,
        { kind: "prompt", key: "prompt-2" },
        { kind: "response", key: "response-2" },
      ],
      { runIsLive: false, hasLocalContinuation: false },
    ),
    { liveResponseKey: null, forkKey: "response-2" },
  );
});
