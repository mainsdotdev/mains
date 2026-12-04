// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Assistant } from "@mains/contracts/assistants";
import { AssistantSkillsFields } from "./assistant-skills-fields";

vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useAssistantSkillCatalogQuery: () => ({ currentData: { skills: [], pluginSkillIds: [] } }),
  useGenerateAssistantSkillMutation: () => [vi.fn(), { isLoading: false }],
  useSaveAssistantSkillMutation: () => [vi.fn(), { isLoading: false }],
  useUpdateAssistantProfileMutation: () => [vi.fn(), { isLoading: false }],
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (document as Partial<Document>).startViewTransition;
});

it("pairs the Skills card and dialog after the native browser is ready", async () => {
  let browserReady!: () => void;
  const suppression = new Promise<void>((resolve) => { browserReady = resolve; });
  const setSuppressed = vi.fn((_lease: string, suppressed: boolean) =>
    suppressed ? suppression : Promise.resolve(),
  );
  vi.stubGlobal("api", { browser: { onOverlayFrame: vi.fn(), setSuppressed } });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));

  const animationEnds: Array<() => void> = [];
  const startViewTransition = vi.fn((update: () => void) => {
    const animation = new Promise<void>((resolve) => { animationEnds.push(resolve); });
    return { finished: Promise.resolve().then(update).then(() => animation), skipTransition: vi.fn() };
  });
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: startViewTransition });

  const assistant = { id: "assistant", accountId: "account", name: "Bug fixer", providerId: "codex" } as Assistant;
  render(<AssistantSkillsFields assistant={assistant} selectedIds={[]} editingProfile={false}
    canManage disabled={false} onChange={vi.fn()} />);

  const card = screen.getByRole("region", { name: "Skills" });
  await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "Expand Skills" })); });
  expect(setSuppressed).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
  expect(startViewTransition).not.toHaveBeenCalled();
  expect(card.style.viewTransitionName).toBe("mate-skills");
  expect(screen.queryByRole("dialog", { name: "Skills" })).toBeNull();

  await act(async () => browserReady());
  expect(startViewTransition).toHaveBeenCalledTimes(1);
  const dialog = screen.getByRole("dialog", { name: "Skills" });
  expect(dialog.style.viewTransitionName).toBe("mate-skills");
  expect(card.style.viewTransitionName).toBe("");
  await act(async () => animationEnds[0]());

  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Minimize Skills" })); });
  expect(startViewTransition).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog", { name: "Skills" })).toBeNull();
  expect(card.style.viewTransitionName).toBe("mate-skills");
  expect(setSuppressed).toHaveBeenCalledTimes(1);

  await act(async () => animationEnds[1]());
  expect(setSuppressed).toHaveBeenLastCalledWith(setSuppressed.mock.calls[0][0], false);
});
