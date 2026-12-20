// @vitest-environment jsdom
import { link } from "@mains/contracts/playbooks";
import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { Playbook, PlaybookChange, PlaybookDraft, PlaybookRun, SavePlaybook, StartPlaybook } from "@mains/contracts/playbooks";
import { SplitWorkspace } from "@/components/layout/split/split-workspace";
import { useSplitLayout } from "@/components/layout/split/use-split-layout";
import { useAppSelector } from "@/lib/redux/hooks";
import { MainContent } from "@/components/layout/main/main-content";
import { Toaster, toastStore } from "@/components/ui";
import { usePlaybookEvents } from "@/features/playbooks/hooks/use-playbook-events";
import { PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import { columnSpacing, stepHeight, stepWidth } from "@/features/playbooks/lib/steps";
import { newPlaybook, playbookTemplates } from "@/features/playbooks/lib/templates";
import { MainHeaderProvider } from "@/hooks/use-main-header";
import * as platform from "@/lib/platform";
import { baseApi } from "@/lib/redux/api/baseApi";
import playbooksReducer from "@/lib/redux/slices/playbooksSlice";
import previewReducer, { EMPTY_PREVIEW_GROUP } from "@/lib/redux/slices/previewSlice";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { getTransport, resetTransport, setTransport, type Transport } from "@/lib/transport";
import PlaybooksPage from "./Playbooks";

const channels = CHANNELS.playbooks;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const ok = (data: unknown) => ({ success: true, data } as const);
const invoke = vi.fn<Transport["invoke"]>();
let book: Playbook;
let otherBooks: Playbook[];
let run: PlaybookRun | null;
let store: ReturnType<typeof makeStore>;

function makeStore() {
  return configureStore({
    reducer: {
      [baseApi.reducerPath]: baseApi.reducer, playbooks: playbooksReducer,
      preview: previewReducer, workspace: workspaceReducer, backends: () => ({ activeBackendId: "local" }),
    },
    middleware: defaults => defaults().concat(baseApi.middleware),
  });
}

function createBook(draft: PlaybookDraft): Playbook {
  return { ...draft, id: "weekly", revision: 1, nextRunAt: null, scheduleError: null, scheduledRevision: null, hasUnpublishedChanges: false,
    latest: null, history: [], stepCount: draft.steps.length, webhookEntryIds: [], liveWebhookEntryIds: [] };
}

const save = vi.fn(async (input: SavePlaybook): Promise<Awaited<ReturnType<Transport["invoke"]>>> => {
  const current = [book, ...otherBooks].find(item => item.id === input.id)!;
  const updated = { ...current, ...input, revision: input.revision + 1, stepCount: input.steps.length };
  if (current === book) book = updated;
  else otherBooks[otherBooks.indexOf(current)] = updated;
  return ok(updated);
});

const read: Transport["invoke"] = async (channel, args = []) => {
  if (channel === CHANNELS.account.get) return ok({ id: "local" });
  if (channel === CHANNELS.backend.describe) return ok({ capabilities: ["playbooks"] });
  if (channel === CHANNELS.assistants.overview) return ok({ assistants: [], welcomes: [] });
  if (channel === channels.getAll) return ok([book, ...otherBooks].map(item => ({
    id: item.id, title: item.title, revision: item.revision, stepCount: item.stepCount, nextRunAt: item.nextRunAt,
    scheduledRevision: item.scheduledRevision, scheduleError: item.scheduleError, latest: item.latest,
    ...((args[0] as { includePreview?: boolean })?.includePreview && {
      preview: item.steps.map(({ id, kind, x, y, links }) => ({ id, kind, x, y, links })),
    }),
  })));
  if (channel === channels.getById) return ok([book, ...otherBooks].find(item => item.id === args[0]) ?? null);
  if (channel === channels.getRun) return ok(run);
  if (channel === channels.create) {
    otherBooks.push(book);
    book = { ...createBook(args[0] as PlaybookDraft), id: "new-" + book.id };
    return ok(book);
  }
  if (channel === channels.update) return save(args[0] as SavePlaybook);
  if (channel === channels.runNow) {
    const { test, revision } = args[0] as StartPlaybook;
    if (!test) return { success: false, error: "Finish the playbook with an output" };
    const step = book.steps.find(item => item.id === test.stepId)!;
    const result = step.kind === "prompt" ? step.text.trim() : test.input;
    run = { id: "test-run", playbookId: book.id, source: "test", revision, status: "completed",
      startedAt: 1, finishedAt: 2, pageId: null, snapshot: { title: book.title, revision, steps: [{ ...step, links: link(null) }] },
      attempts: [{ id: "try", stepId: step.id, attempt: 1, status: "completed", input: test.input, result,
        evidence: [], error: null, assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 2 }] };
    return ok(run);
  }
  return ok([]);
};

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("DOMMatrixReadOnly", class { m22 = 1; });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  store = makeStore();
  book = createBook(newPlaybook());
  otherBooks = [];
  run = null;
  save.mockClear();
  invoke.mockReset().mockImplementation(read);
  setTransport({ kind: "test", invoke, status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {} });
});

afterEach(() => {
  cleanup();
  localStorage.removeItem("mains.playbooks.layout");
  toastStore.dismissAll();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  store.dispatch(baseApi.util.resetApiState());
  resetTransport();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function PlaybookNotifications() {
  usePlaybookEvents();
  return null;
}

function RouteLocation() {
  const { pathname, search } = useLocation();
  return <p>{pathname}{search}</p>;
}

function open(path = PLAYBOOKS_PATH, notifications = false) {
  return render(<Provider store={store}><MemoryRouter initialEntries={[path]}>
    <MainHeaderProvider>
      {notifications && <PlaybookNotifications />}
      <Toaster />
      <MainContent marginLeft="0" marginRight="0">
        <Routes>
          <Route path={PLAYBOOKS_PATH + "/:playbookId?"} element={<PlaybooksPage />} />
          <Route path="/assistants" element={<RouteLocation />} />
          <Route path={WORKSPACE_BASE_PATH + "/runs/chat"} element={<p>Work conversation</p>} />
          <Route path={WORKSPACE_BASE_PATH + "/project"} element={<p>Workspace conversation</p>} />
        </Routes>
      </MainContent>
    </MainHeaderProvider>
  </MemoryRouter></Provider>);
}
function openWithNotifications(path: string) {
  let notify: (event: PlaybookChange) => void;
  setTransport({ ...getTransport(), subscribe(channel, listener) {
    if (channel === channels.changed) notify = listener;
    return () => {};
  } });
  open(path, true);
  return (event: PlaybookChange) => act(() => notify(event));
}
const button = (name: string) => screen.getByRole("button", { name });
const editHistory = () => screen.queryByRole("toolbar", { name: "Undo and redo" });
function addFromMenu(name: RegExp) {
  fireEvent.click(button("All steps"));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}
function confirmParallel() {
  const dialog = within(screen.getByRole("dialog", { name: "Parallel branches" }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
}
function branchChoice(branch: number, name: "Mate" | "Run") {
  return within(screen.getByRole("radiogroup", { name: `Branch ${branch}` })).getByRole("radio", { name });
}
function menuItem(name: string) {
  fireEvent.click(button("Playbook actions"));
  return screen.getByRole("menuitem", { name });
}
const enter = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
function pick(field: HTMLElement, name: string | RegExp) {
  fireEvent.click(field);
  fireEvent.click(screen.getByRole("option", { name }));
}
const sessionTitles = () => store.getState().playbooks.byOwner['["local","local"]']?.tabs.map(tab => tab.title) ?? [];
const showLibrary = () => fireEvent.click(menuItem("All playbooks"));
async function expectPlaybookName(title: string) {
  await waitFor(() => expect((screen.getByLabelText("Playbook name") as HTMLInputElement).value).toBe(title));
}
async function choosePlaybook(title: string) {
  const saved = await screen.findByRole("region", { name: "Saved playbooks" });
  fireEvent.click(await within(saved).findByText(title));
  await expectPlaybookName(title);
}

it("uses one preview directory for the grid and keeps the search and chosen layout across switches", async () => {
  book = createBook(newPlaybook(playbookTemplates()[4]));
  otherBooks = [{ ...createBook(newPlaybook()), id: "empty" }];
  open();
  const saved = within(await screen.findByRole("region", { name: "Saved playbooks" }));
  const card = await saved.findByRole("button", { name: /^Release notes/ });
  expect(button("Grid view").getAttribute("aria-pressed")).toBe("true");
  expect(invoke).toHaveBeenCalledWith(channels.getAll, [{ includePreview: true }]);
  expect(card.querySelectorAll("rect")).toHaveLength(book.stepCount);
  expect(invoke).not.toHaveBeenCalledWith(channels.getById, expect.anything());
  enter("Search playbooks", "release");
  fireEvent.click(button("List view"));
  expect(saved.getAllByRole("listitem")).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith(channels.getAll, []);
  expect(saved.queryByText("Untitled playbook")).toBeNull();
  expect(button("List view").getAttribute("aria-pressed")).toBe("true");
  await choosePlaybook(book.title);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(button("List view").getAttribute("aria-pressed")).toBe("true");
});

it.each(["grid", "list"])("opens native actions for a saved playbook in %s view", async layout => {
  localStorage.setItem("mains.playbooks.layout", layout);
  vi.spyOn(platform, "useCapabilities").mockReturnValue({ ...platform.capabilities, macWindowChrome: true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const showDropdown = vi.fn().mockResolvedValue(ok(0));
  vi.stubGlobal("api", { app: { showDropdown } });
  book = { ...book, title: "Morning brief", latest: { id: "live-run", status: "running", source: "manual",
    playbookId: book.id, revision: 1, startedAt: 1, finishedAt: null } };
  open();
  const trigger = await screen.findByRole("button", { name: "Actions for Morning brief" });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(700, 120, 28, 28));
  fireEvent.click(trigger);
  const name = await screen.findByRole<HTMLInputElement>("textbox", { name: "Playbook name" });
  expect(name.value).toBe("Morning brief");
  expect(showDropdown).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ x: 728, y: 154, items: [
    expect.objectContaining({ label: "Rename", symbol: "pencil" }),
    expect.objectContaining({ label: "Duplicate", symbol: "plus.square.on.square" }),
    { separator: true },
    expect.objectContaining({ label: "Delete", symbol: "trash", disabled: true }),
  ] }));
});

it("renames a saved playbook without losing canvas data, its open tab or earlier undo history", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const ids = draft.steps.slice(0, 2).map(step => step.id);
  book = createBook({ ...draft, title: "Brief", groups: [{ id: "team", name: "Team", itemIds: ids }], lockedIds: ids });
  open(PLAYBOOKS_PATH + "/" + book.id);
  await expectPlaybookName("Brief");
  enter("Playbook name", "First edit");
  showLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "Actions for First edit" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
  enter("Playbook name", "  ");
  expect(button("Rename").hasAttribute("disabled")).toBe(true);
  enter("Playbook name", " Daily brief ");
  fireEvent.click(button("Rename"));
  await screen.findByRole("button", { name: "Actions for Daily brief" });
  expect(book).toMatchObject({ title: "Daily brief", steps: draft.steps, lockedIds: ids, groups: [{ itemIds: ids }] });
  await choosePlaybook("Daily brief");
  await expectPlaybookName("Daily brief");
  fireEvent.click(button("Undo"));
  await expectPlaybookName("First edit");
  fireEvent.click(button("Undo"));
  await expectPlaybookName("Brief");
});

it("duplicates the draft from the list context menu without copying its enabled triggers or opening the editor", async () => {
  const source = { ...createBook(newPlaybook(playbookTemplates()[4])), title: "My release", scheduledRevision: 1 };
  book = source;
  open();
  fireEvent.click(await screen.findByRole("button", { name: "List view" }));
  fireEvent.contextMenu(screen.getByText(source.title));
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  await screen.findByText("My release (copy)");
  expect(book.steps[0].id).not.toBe(source.steps[0].id);
  expect(book.steps[0].links[0].to).toBe(book.steps[1].id);
  expect(book.annotations?.[0].id).not.toBe(source.annotations?.[0].id);
  expect(book.scheduledRevision).toBeNull();
  expect(otherBooks).toEqual([source]);
  expect(screen.queryByLabelText("Playbook name")).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
});

it("protects active runs, confirms deletion and closes only the deleted background tab", async () => {
  book = { ...book, title: "Live", latest: { id: "live-run", status: "running", source: "manual", playbookId: book.id,
    revision: 1, startedAt: 1, finishedAt: null } };
  otherBooks = [{ ...createBook(newPlaybook()), id: "old", title: "Old", revision: 4 }];
  invoke.mockImplementation(async (channel, args) => {
    if (channel !== channels.delete) return read(channel, args);
    otherBooks = [];
    return ok(undefined);
  });
  open(PLAYBOOKS_PATH + "/old");
  await expectPlaybookName("Old");
  showLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "Actions for Live" }));
  expect(screen.getByRole("menuitem", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  const confirm = () => {
    fireEvent.click(button("Actions for Old"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    return within(screen.getByRole("alertdialog", { name: "Delete playbook?" }));
  };
  fireEvent.click(confirm().getByRole("button", { name: /Cancel/ }));
  expect(invoke).not.toHaveBeenCalledWith(channels.delete, expect.anything());
  fireEvent.click(confirm().getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(sessionTitles()).toEqual([]));
  expect(invoke).toHaveBeenCalledWith(channels.delete, [{ id: "old", revision: 4 }]);
  expect(screen.queryByText("Old")).toBeNull();
  expect(screen.getByText("Live")).toBeTruthy();
});

it("switches between independent canvases via the library without creating extra copies", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  otherBooks = [{ ...createBook(newPlaybook(playbookTemplates()[1])), id: "report" }];
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("button", { name: "New playbook tab" })).toBeNull();
  enter("Instructions", "Gather local headlines");
  fireEvent.click(button("Expand Mate step"));
  fireEvent.click(button("Test step"));
  enter("Sample input", "Preview for the design team");
  fireEvent.click(button("Close step settings"));
  enter("Playbook name", "Local brief");
  expect(button("Close Local brief")).toBeTruthy();
  fireEvent.click(button("Playbook actions"));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Show grid" }));
  fireEvent.click(button("Pan"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(screen.queryByRole("tablist")).toBeNull();
  await choosePlaybook("Weekly report");
  expect(sessionTitles()).toEqual(["Local brief", "Weekly report"]);
  expect(button("Close Weekly report")).toBeTruthy();
  expect(screen.queryByDisplayValue("Gather local headlines")).toBeNull();
  expect(screen.queryByLabelText("Sample input")).toBeNull();
  expect(button("Pan").getAttribute("aria-pressed")).toBe("false");
  expect(document.querySelector(".react-flow__background")).toBeTruthy();
  showLibrary();
  await choosePlaybook("Local brief");
  await screen.findByDisplayValue("Gather local headlines");
  expect(button("Pan").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".react-flow__background")).toBeNull();
  fireEvent.click(button("Select"));
  fireEvent.click(button("Expand Mate step"));
  expect(screen.getByDisplayValue("Preview for the design team")).toBeTruthy();
  fireEvent.click(button("Close step settings"));
  showLibrary();
  await choosePlaybook("Weekly report");
  expect(sessionTitles()).toEqual(["Local brief", "Weekly report"]);
  expect(invoke).not.toHaveBeenCalledWith(channels.create, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("keeps the existing canvas when picking a template and closes tabs without removing playbooks", async () => {
  book = createBook({ ...newPlaybook(), title: "First" });
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByLabelText("Playbook name");
  showLibrary();
  const templates = within(await screen.findByRole("region", { name: "Playbook templates" }));
  fireEvent.click(templates.getByRole("button", { name: "Meeting recap" }));
  await expectPlaybookName("Meeting recap");
  expect(sessionTitles()).toEqual(["First", "Meeting recap"]);
  fireEvent.click(menuItem("Duplicate"));
  await screen.findByDisplayValue("Meeting recap (copy)");
  expect(sessionTitles()).toEqual(["First", "Meeting recap", "Meeting recap (copy)"]);
  fireEvent.click(button("Close Meeting recap (copy)"));
  await screen.findByText("Your playbooks");
  expect(sessionTitles()).toEqual(["First", "Meeting recap"]);
  await choosePlaybook("Meeting recap");
  fireEvent.click(button("Close Meeting recap"));
  await screen.findByText("Your playbooks");
  await choosePlaybook("First");
  fireEvent.click(button("Close First"));
  const saved = within(await screen.findByRole("region", { name: "Saved playbooks" }));
  expect(sessionTitles()).toEqual([]);
  expect(await saved.findAllByRole("listitem")).toHaveLength(3);
  expect(invoke).not.toHaveBeenCalledWith(channels.delete, expect.anything());
});

it("blocks switching, closing and opening the picker when saving fails", async () => {
  book = createBook({ title: "One", steps: [] });
  otherBooks = [{ ...createBook({ title: "Two", steps: [] }), id: "two" }];
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByLabelText("Playbook name");
  showLibrary();
  await choosePlaybook("Two");
  enter("Playbook name", "Changed");
  for (const action of [() => button("Close Changed"), () => menuItem("All playbooks"), () => menuItem("New playbook")]) {
    const error = "Save conflict " + save.mock.calls.length;
    save.mockResolvedValueOnce({ success: false, error });
    fireEvent.click(action());
    await screen.findByText(error);
    expect(sessionTitles()).toEqual(["One", "Changed"]);
    expect(screen.getByDisplayValue("Changed")).toBeTruthy();
  }
  fireEvent.click(button("Discard local changes"));
  expect(sessionTitles()).toEqual(["One", "Two"]);
  fireEvent.click(button("Close Two"));
  await screen.findByText("Your playbooks");
  expect(sessionTitles()).toEqual(["One"]);
});

function SplitBooks() {
  const ownerKey = "playbooks";
  const group = useAppSelector(state => state.preview.byOwner[ownerKey] ?? EMPTY_PREVIEW_GROUP);
  const split = useSplitLayout(true, {
    ownerKey, group, activeTab: null, isOpen: false, canOpen: true, canExpand: false, isExpanded: false,
    workspaceScoped: false, reveal: vi.fn(), toggleExpanded: vi.fn(), hide: vi.fn(), select: vi.fn(),
  });
  return <>
    <button onClick={() => split.open?.({ kind: "playbook", id: "second", title: "Second" })}>Open second</button>
    <SplitWorkspace controller={split} mainTitle="First" left="0" right="0" sidebarCollapsed={false} previewPanel={null}>
      <MainContent><Routes>
        <Route path="/playbooks/:playbookId?" element={<PlaybooksPage />} />
      </Routes></MainContent>
    </SplitWorkspace>
  </>;
}

async function openPair() {
  book = createBook({ title: "First", steps: [] });
  otherBooks = [{ ...createBook({ title: "Second", steps: [] }), id: "second" }];
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("split-stage") ? new DOMRect(0, 0, 1200, 750) : bounds.call(this);
  });
  render(<Provider store={store}><MemoryRouter initialEntries={["/playbooks/weekly"]}>
    <MainHeaderProvider><SplitBooks /></MainHeaderProvider>
  </MemoryRouter></Provider>);
  await screen.findByDisplayValue("First");
  fireEvent.click(button("Open second"));
  await screen.findByDisplayValue("Second");
}

it("keeps the second editor's changes and undo stack when closing the first, then returns to the library", async () => {
  await openPair();
  fireEvent.click(button("Open second"));
  expect(screen.getAllByRole("region", { name: "Playbook canvas" })).toHaveLength(2);
  expect(screen.getAllByLabelText("Minimize pane")).toHaveLength(2);
  for (const title of ["First", "Second"]) {
    const pane = screen.getByDisplayValue(title).closest<HTMLElement>("[data-split-pane]")!;
    const controls = within(pane).getByRole("group", { name: "Run controls" });
    expect(controls.closest("[data-shell-header]")).toBeNull();
    expect(within(controls).getByRole("button", { name: "Run" })).toBeTruthy();
    const minimize = within(pane).getByRole("button", { name: "Minimize pane" });
    const close = within(pane).getByRole("button", { name: "Close " + title });
    const headerActions = close.closest<HTMLElement>("[data-shell-header-actions]")!;
    expect(within(headerActions).getAllByRole("button")).toEqual([minimize, close]);
    expect(controls.contains(close)).toBe(false);
  }
  fireEvent.change(screen.getByDisplayValue("Second"), { target: { value: "Revised" } });
  expect(button("Close Revised")).toBeTruthy();
  fireEvent.click(button("Close First"));
  await waitFor(() => expect(screen.queryByDisplayValue("First")).toBeNull());
  await expectPlaybookName("Revised");
  expect(otherBooks[0].title).toBe("Revised");
  fireEvent.click(button("Undo"));
  await expectPlaybookName("Second");
  fireEvent.click(button("Close Second"));
  await screen.findByText("Your playbooks");
  expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(channels.delete, expect.anything());
});

it("sends canvas keyboard shortcuts only to the focused playbook", async () => {
  await openPair();
  fireEvent.change(screen.getByDisplayValue("First"), { target: { value: "Left" } });
  fireEvent.change(screen.getByDisplayValue("Second"), { target: { value: "Right" } });
  const [first, second] = screen.getAllByRole("region", { name: "Playbook canvas" });
  fireEvent.pointerDown(first);
  fireEvent.keyDown(document.body, { metaKey: true, key: "z" });
  expect(screen.getByDisplayValue("First")).toBeTruthy();
  expect(screen.getByDisplayValue("Right")).toBeTruthy();
  fireEvent.pointerDown(second);
  fireEvent.keyDown(document.body, { metaKey: true, key: "z" });
  expect(screen.getByDisplayValue("Second")).toBeTruthy();
});

it("keeps both editors open if the companion cannot save before promotion", async () => {
  await openPair();
  save.mockResolvedValueOnce({ success: false, error: "Could not save second" });
  fireEvent.change(screen.getByDisplayValue("Second"), { target: { value: "Revised" } });
  fireEvent.click(button("Close First"));
  await screen.findByText("Could not save second");
  expect(screen.getByDisplayValue("First")).toBeTruthy();
  expect(screen.getByDisplayValue("Revised")).toBeTruthy();
  fireEvent.click(button("Close Revised"));
  await waitFor(() => expect(screen.queryByDisplayValue("Revised")).toBeNull());
  await expectPlaybookName("First");
});

it("does not reopen a companion closed while the current editor was saving", async () => {
  await openPair();
  let release!: () => void;
  save.mockImplementationOnce(input => new Promise(resolve => {
    release = () => {
      book = { ...book, ...input, revision: input.revision + 1 };
      resolve(ok(book));
    };
  }));
  fireEvent.change(screen.getByDisplayValue("First"), { target: { value: "Revised" } });
  fireEvent.click(button("Close Revised"));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  fireEvent.click(button("Close Second"));
  await waitFor(() => expect(screen.queryByDisplayValue("Second")).toBeNull());
  await act(async () => release());
  await screen.findByText("Your playbooks");
  expect(sessionTitles()).toEqual([]);
});

it("restores a history link in its own tab across route remounts without opening two editors", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const latest = { id: "review", playbookId: book.id, source: "manual" as const,
    revision: 1, status: "completed" as const, startedAt: 1, finishedAt: 2 };
  book = { ...book, title: "Current name", latest, history: [latest] };
  run = { ...latest, pageId: null, attempts: [], snapshot: { ...draft, revision: 1 } };
  otherBooks = [{ ...createBook(newPlaybook()), id: "another", title: "Another" }];
  const first = open(PLAYBOOKS_PATH + "/" + book.id + "?history=review");
  await screen.findByRole("region", { name: "Run history" });
  expect(button("Close Current name")).toBeTruthy();
  showLibrary();
  await choosePlaybook("Another");
  first.unmount();
  open(PLAYBOOKS_PATH + "/" + book.id + "?history=review");
  await screen.findByRole("region", { name: "Run history" });
  expect(screen.getByRole("heading", { name: draft.title })).toBeTruthy();
  expect(sessionTitles()).toEqual(["Current name", "Another"]);
  fireEvent.click(button("Edit playbook"));
  await screen.findByDisplayValue("Current name");
  showLibrary();
  await choosePlaybook("Another");
  await screen.findByDisplayValue("Another");
  showLibrary();
  await choosePlaybook("Current name");
  await screen.findByDisplayValue("Current name");
  expect(screen.queryByRole("region", { name: "Run history" })).toBeNull();
  expect(screen.getAllByRole("region", { name: "Playbook canvas" })).toHaveLength(1);
});

it("does not call Playbook channels on older backends", async () => {
  invoke.mockImplementation((channel, args) => channel === CHANNELS.backend.describe
    ? Promise.resolve(ok({ capabilities: [] })) : read(channel, args));
  open(PLAYBOOKS_PATH + "/missing");
  expect(await screen.findByText("Update this backend to use Playbooks.")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.getById, expect.anything());
  expect(button("Go to Home")).toBeTruthy();
});

it("returns from a deleted playbook to the library", async () => {
  open(PLAYBOOKS_PATH + "/missing");
  expect(await screen.findByText("Playbook not found")).toBeTruthy();
  expect(button("Close Untitled playbook").closest("[data-shell-header-actions]")).toBeTruthy();
  fireEvent.click(button("All playbooks"));
  expect(await screen.findByText("Start with a template")).toBeTruthy();
});

it.each([
  { title: "Weekly report", first: "entry", review: true, schedule: "weekly", destination: "atlas" },
  { title: "Daily priorities", first: "entry", review: false, schedule: "weekdays", destination: "notification" },
])("opens $title as a draft without enabling a schedule or assigning a Mate", async ({ title, first, review, schedule, destination }) => {
  open();
  const templates = within(await screen.findByRole("region", { name: "Playbook templates" }));
  fireEvent.click(templates.getByRole("button", { name: title }));
  const mate = await screen.findByRole("group", { name: /^Mate ·/ });
  expect(within(mate).getByLabelText("Assigned Mate")).toBeTruthy();
  fireEvent.click(mate);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Work in")).toBeNull();
  expect(book.title).toBe(title);
  expect(book.steps.map(item => item.kind)).toEqual([first, "mate", ...(review ? ["approval"] : []), "output"]);
  if (first === "entry") expect(book.steps[0]).toMatchObject({ timing: schedule ? { frequency: schedule } : null });
  expect(book.steps[1]).toMatchObject({ assistantId: null });
  expect(book.steps.at(-1)).toMatchObject({ destination });
  expect(!!screen.queryByRole("button", { name: "Enable schedule" })).toBe(!!schedule);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it.each([
  { title: "Meeting recap", kinds: ["prompt", "run", "approval", "output"] },
  { title: "Release notes", kinds: ["entry", "run", "approval", "output", "output"] },
  { title: "Launch review", kinds: ["prompt", "run", "parallel", "run", "run", "merge", "output"] },
  { title: "Feedback triage", kinds: ["prompt", "run", "condition", "output", "approval", "output"] },
  { title: "Webhook alerts", kinds: ["entry", "condition", "output"] },
  { title: "Vendor comparison", kinds: ["prompt", "run", "parallel", "run", "run", "run", "merge", "run", "approval", "output", "output", "output"] },
  { title: "GitHub PR review", kinds: ["entry", "condition", "prompt", "run", "output", "condition", "output", "output", "output"] },
  { title: "Side B poster", kinds: ["prompt", "run", "parallel", "run", "run", "merge", "approval", "output", "output"] },
])("opens $title without a Mate, a default model or a live trigger", async ({ title, kinds }) => {
  open();
  const templates = within(await screen.findByRole("region", { name: "Playbook templates" }));
  fireEvent.click(templates.getByRole("button", { name: title }));
  await expectPlaybookName(title);
  expect(book.steps.map(step => step.kind)).toEqual(kinds);
  const runs = book.steps.filter(step => step.kind === "run");
  expect(screen.queryAllByLabelText("Run provider")).toHaveLength(runs.length);
  for (const step of runs) expect(step).toMatchObject({ providerId: null, model: null, workspaceId: null });
  if (title === "Launch review") expect(screen.getByText("Independent reviews")).toBeTruthy();
  if (title === "Release notes") {
    expect(book.steps[2].links).toEqual([...link(book.steps[3].id), ...link(book.steps[4].id)]);
    expect(book.steps.slice(3)).toMatchObject([{ destination: "atlas" }, { destination: "notification" }]);
  }
  if (title === "Feedback triage") {
    expect(screen.getByText("Agent decision")).toBeTruthy();
    fireEvent.click(button("Expand Condition step"));
    const decision = within(await screen.findByRole("radiogroup", { name: "Decision" }));
    expect(decision.getByRole("radio", { name: "Rule", checked: false })).toBeTruthy();
    expect(decision.getByRole("radio", { name: "Agent", checked: true })).toBeTruthy();
  }
  if (title === "Webhook alerts" || title === "GitHub PR review") expect(button("Enable webhook")).toBeTruthy();
  if (title === "Vendor comparison") expect(screen.getByDisplayValue(/@Run.result/)).toBeTruthy();
  if (title === "Side B poster") {
    expect(screen.getByRole("group", { name: "Text · SIDE B" })).toBeTruthy();
    expect(screen.getAllByRole("group", { name: /^Sticky Note ·/ })).toHaveLength(3);
    expect(screen.getAllByRole("group", { name: "Pen drawing" })).toHaveLength(4);
    expect(screen.getByRole("group", { name: "Highlighter drawing" })).toBeTruthy();
  }
  expect(invoke).not.toHaveBeenCalledWith(channels.configureWebhook, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("opens Incident review with five unassigned Mates and five unconfigured Runs", async () => {
  open();
  const templates = within(await screen.findByRole("region", { name: "Playbook templates" }));
  const incident = templates.getByRole("button", { name: "Incident review" });
  expect(incident.textContent).toContain("5 Mates · 5 Runs");
  fireEvent.click(incident);
  await expectPlaybookName("Incident review");
  expect(book.steps).toHaveLength(20);
  expect(screen.getAllByLabelText("Assigned Mate")).toHaveLength(5);
  expect(screen.getAllByLabelText("Run provider")).toHaveLength(5);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("offers both Team handoff entries for a manual run before enabling the schedule", async () => {
  open();
  const templates = within(await screen.findByRole("region", { name: "Playbook templates" }));
  const handoff = templates.getByRole("button", { name: "Team handoff" });
  expect(handoff.textContent).toContain("2 schedules");
  fireEvent.click(handoff);
  await expectPlaybookName("Team handoff");
  expect(screen.getAllByLabelText("Assigned Mate")).toHaveLength(2);
  expect(button("Enable schedule")).toBeTruthy();
  fireEvent.click(button("Run"));
  const menu = within(screen.getByRole("menu", { name: "Run from" }));
  expect(menu.getByRole("menuitem", { name: /^Entry 1 · .*morning handoff/ })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: /^Entry 2 · .*evening handoff/ })).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("only creates a File brief after attaching the selected images and documents to its Run", async () => {
  invoke.mockImplementation(async (channel, args = []) => {
    if (channel === channels.uploadFile) {
      const { name } = args[0] as { name: string };
      const image = name.endsWith(".png");
      return ok({ name, kind: image ? "image" : "document", fileId: image ? "img" : "doc", byteSize: 3 });
    }
    if (channel === channels.readFile) return { success: false, error: "Preview unavailable" };
    return read(channel, args);
  });
  open();
  const templates = await screen.findByRole("region", { name: "Playbook templates" });
  const card = within(templates).getByRole("button", { name: "File brief" });
  const input = templates.querySelector<HTMLInputElement>("input[type=file]")!;
  const pickFiles = vi.spyOn(input, "click");
  fireEvent.click(card);
  expect(pickFiles).toHaveBeenCalledOnce();
  fireEvent.change(input, { target: { files: [] } });
  fireEvent.change(input, { target: { files: [new File(["doc"], "draft.txt"), new File(["bad"], "bad.exe")] } });
  await screen.findByText(/Choose an image or a PDF/);
  expect(invoke).not.toHaveBeenCalledWith(channels.uploadFile, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.create, expect.anything());
  fireEvent.change(input, { target: { files: [new File(["img"], "diagram.png"), new File(["doc"], "notes.txt")] } });
  await expectPlaybookName("File brief");
  const [target, approval, output, image, document] = book.steps;
  expect(target).toMatchObject({ kind: "run", links: link(approval.id) });
  expect(approval).toMatchObject({ kind: "approval", links: link(output.id) });
  expect(output).toMatchObject({ kind: "output", destination: "atlas" });
  expect(image).toMatchObject({ kind: "image", links: link(target.id), fileId: "img" });
  expect(document).toMatchObject({ kind: "document", links: link(target.id), fileId: "doc" });
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("uses left inputs and right outputs and only writes after an edit", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = createBook(draft);
  open(PLAYBOOKS_PATH + "/" + book.id);
  const entry = await screen.findByRole("group", { name: /^Entry ·/ });
  const mate = screen.getByRole("group", { name: /^Mate ·/ });
  const output = screen.getByRole("group", { name: /^Output ·/ });
  const handles = (node: HTMLElement) => Array.from(node.querySelectorAll("[data-handlepos]"),
    handle => [handle.classList.contains("source") ? "source" : "target", handle.getAttribute("data-handlepos")]);
  expect(handles(entry)).toEqual([["source", "right"]]);
  expect(handles(mate)).toEqual([["target", "left"], ["source", "right"]]);
  expect(handles(output)).toEqual([["target", "left"]]);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(save).not.toHaveBeenCalled();
  await choosePlaybook(draft.title);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  fireEvent.click(button("Add Approval"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps.map(item => [item.x, item.y])).toEqual([
    [0, 0], [columnSpacing, 0], [3 * columnSpacing, 0], [2 * columnSpacing, 0],
  ]);
});

function measureCanvasNodes() {
  // React Flow needs non-zero measurements for connections and box hit testing in jsdom.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(296);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(148);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: (entries: { target: Element }[]) => void) {}
    observe(target: Element) {
      if (target.matches(".react-flow__node")) requestAnimationFrame(() => this.notify([{ target }]));
    }
    disconnect() {}
    unobserve() {}
  });
}

it("disconnects only the chosen Output on the canvas and hides disconnect controls in pan mode", async ({ onTestFinished }) => {
  measureCanvasNodes();
  onTestFinished(() => { vi.restoreAllMocks(); });
  const draft = newPlaybook(playbookTemplates()[0]);
  const [entry, mate, notify] = draft.steps;
  const atlas = { ...notify, id: "atlas", kind: "output", destination: "atlas", title: "", y: 200 } as const;
  book = createBook({ ...draft, steps: [entry, { ...mate, links: [...mate.links, ...link(atlas.id)] }, notify, atlas] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const disconnect = { name: /^Disconnect Mate .*Create an Atlas page/ };
  await screen.findByRole("button", disconnect);
  fireEvent.click(button("Pan"));
  expect(screen.queryByRole("button", { name: /^Disconnect / })).toBeNull();
  fireEvent.click(button("Select"));
  fireEvent.click(await screen.findByRole("button", disconnect));
  expect(document.querySelector(".react-flow__node.selected")).toBeNull();
  await waitFor(() => expect(book.steps).toEqual([entry, mate, notify, atlas]), { timeout: 2000 });
  fireEvent.click(button("Undo"));
  expect(await screen.findByRole("button", disconnect)).toBeTruthy();
  fireEvent.click(button("Redo"));
  expect(screen.queryByRole("button", disconnect)).toBeNull();
});

it("preserves a hand-placed path until Arrange steps is requested", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = createBook({ ...draft, steps: draft.steps.map((step, i) => ({ ...step, x: 45 + 25 * i, y: 180 * i })) });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const arrange = await screen.findByRole("button", { name: "Arrange steps" });
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(arrange);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps).toEqual(draft.steps);
});

it("arranges a group and its artwork in one undoable edit without republishing the schedule", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const steps = draft.steps.map((step, i) => ({ ...step, x: 280 + i * 400, y: 140 + i * 70 }));
  const group = { id: "review", name: "Review", color: "blue" as const, itemIds: [steps[0].id, steps[1].id, "note", "pen"] };
  book = { ...createBook({ ...draft, steps, groups: [group], annotations: [
    { id: "note", kind: "sticky", x: 320, y: -100, width: 200, height: 200, text: "Review", color: "yellow",
      size: "medium", bold: false, strike: false },
    { id: "pen", kind: "drawing", x: 580, y: 30, width: 50, height: 40, color: "blue",
      brush: "pen", size: "medium", points: [[8, 10], [23, 18]] },
  ] }), scheduledRevision: 1, nextRunAt: 123456 };
  const original = book;
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Select group Review" }));
  fireEvent.click(button("Arrange steps"));
  fireEvent.click(button("Arrange steps"));
  expect(button("Ungroup selection")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  fireEvent.click(button("Undo"));
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Redo"));
  showLibrary();
  await screen.findByText("Your playbooks");
  const dx = book.steps[0].x - steps[0].x;
  const dy = book.steps[0].y - steps[0].y;
  expect(dx).not.toBe(0);
  expect(dy).not.toBe(0);
  expect(book.steps[1]).toEqual({ ...steps[1], x: steps[1].x + dx, y: steps[1].y + dy });
  expect(book.annotations).toEqual(original.annotations!.map(a => ({ ...a, x: a.x + dx, y: a.y + dy })));
  expect(book.groups).toEqual([group]);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
});

it("keeps a schedule published while moving and arranging cards, including after saving and reopening", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = { ...createBook(draft), scheduledRevision: 1, nextRunAt: 123456 };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const mate = await screen.findByRole("group", { name: /^Mate ·/ });
  const expectPublished = () => {
    expect(screen.getByText("Scheduled")).toBeTruthy();
    expect(screen.queryByText(/The published playbook is still active/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  };
  fireEvent.click(mate);
  fireEvent.keyDown(mate, { key: "ArrowRight" });
  expectPublished();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[1].x).toBeGreaterThan(draft.steps[1].x);
  expect(book.revision).toBeGreaterThan(book.scheduledRevision!);
  await choosePlaybook(draft.title);
  fireEvent.click(await screen.findByRole("button", { name: "Arrange steps" }));
  expectPublished();
  await waitFor(() => expect(book.steps).toEqual(draft.steps), { timeout: 2000 });
  expectPublished();
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  enter("Instructions", "New instructions");
  expect(button("Update schedule")).toBeTruthy();
  expect(screen.getByText(/The published playbook is still active/)).toBeTruthy();
});

it("undoes an entire Parallel insertion, redoes it and clears redo on a new edit", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const nodes = () => Array.from(canvas.querySelectorAll(".react-flow__node"), node => node.getAttribute("data-id"));
  const view = screen.getByRole("toolbar", { name: "Canvas view" });
  expect(editHistory()).toBeNull();
  fireEvent.click(button("Add Parallel"));
  confirmParallel();
  expect(view.nextElementSibling).toBe(screen.getByRole("toolbar", { name: "Undo and redo" }));
  expect(button("Redo").hasAttribute("disabled")).toBe(true);
  const ids = nodes();
  expect(ids).toHaveLength(4);
  fireEvent.keyDown(document.body, { metaKey: true, key: "z" });
  expect(nodes()).toHaveLength(0);
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  expect(button("Redo").hasAttribute("disabled")).toBe(false);
  fireEvent.keyDown(canvas, { metaKey: true, shiftKey: true, key: "Z" });
  expect(nodes()).toEqual(ids);
  fireEvent.click(button("Undo"));
  fireEvent.keyDown(canvas, { ctrlKey: true, key: "y" });
  expect(nodes()).toEqual(ids);
  fireEvent.keyDown(canvas, { ctrlKey: true, key: "z" });
  fireEvent.click(button("Add Mate"));
  expect(button("Redo").hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(canvas, { ctrlKey: true, shiftKey: true, key: "z" });
  expect(nodes()).toHaveLength(1);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps.map(step => step.kind)).toEqual(["mate"]);
});

it("groups typing, respects native text undo and keeps edit history per open tab", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  const other = { ...createBook(newPlaybook(playbookTemplates()[1])), id: "second" };
  otherBooks = [other];
  open(PLAYBOOKS_PATH + "/" + book.id);
  const input = await screen.findByLabelText("Instructions") as HTMLTextAreaElement;
  const original = input.value;
  enter("Instructions", "New");
  enter("Instructions", "New instructions");
  expect(fireEvent.keyDown(input, { key: "z", metaKey: true })).toBe(true);
  expect(input.value).toBe("New instructions");
  fireEvent.blur(input);
  showLibrary();
  await choosePlaybook(other.title);
  expect(editHistory()).toBeNull();
  fireEvent.click(button("Add Approval"));
  showLibrary();
  await choosePlaybook(book.title);
  fireEvent.keyDown(button("Playbook actions"), { key: "z", ctrlKey: true });
  expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe(original);
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  showLibrary();
  await choosePlaybook(other.title);
  expect(button("Redo").hasAttribute("disabled")).toBe(true);
  showLibrary();
  await choosePlaybook(book.title);
  fireEvent.click(button("Redo"));
  expect((screen.getByLabelText("Instructions") as HTMLTextAreaElement).value).toBe("New instructions");
});

it("serializes undo behind a pending save and ignores an undo inside a dialog", async () => {
  let release!: () => void;
  save.mockImplementationOnce(input => new Promise(resolve => {
    release = () => {
      book = { ...book, ...input, revision: input.revision + 1 };
      resolve(ok(book));
    };
  }));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Mate" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  fireEvent.click(button("Expand Mate step"));
  await screen.findByRole("dialog");
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(button("Close step settings"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.keyDown(button("Expand Mate step"), { key: "z", metaKey: true });
  expect(screen.getByText("Choose your first step")).toBeTruthy();
  await act(async () => release());
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 2, steps: [] }));
  expect(book.steps).toEqual([]);
  expect(button("Redo").hasAttribute("disabled")).toBe(false);
});

it("drops the local edit stack on a newer external revision", async () => {
  const notify = openWithNotifications(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Mate" }));
  await waitFor(() => expect(book.revision).toBe(2));
  expect(button("Undo").hasAttribute("disabled")).toBe(false);
  book = { ...book, revision: 3, title: "Updated elsewhere" };
  notify({ playbookId: book.id });
  await expectPlaybookName("Updated elsewhere");
  expect(editHistory()).toBeNull();
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  expect(screen.getByDisplayValue("Updated elsewhere")).toBeTruthy();
});

it("targets the right-clicked card and pastes the copied contents at the pointer without changing links", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  const original = book.steps;
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const pane = canvas.querySelector(".react-flow__pane")!;
  const mate = screen.getByRole("group", { name: /^Mate ·/ });
  const action = (name: string) => screen.getByRole("menuitem", { name });
  fireEvent.contextMenu(pane);
  expect(action("Paste").hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(action("Fit to view"), { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(screen.getByRole("group", { name: /^Entry ·/ }));
  const idle = within(mate).getByLabelText("Instructions");
  expect(fireEvent.mouseDown(idle, { button: 2 })).toBe(false);
  fireEvent.contextMenu(idle);
  expect(mate.classList.contains("selected")).toBe(true);
  fireEvent.click(action("Copy"));
  expect(editHistory()).toBeNull();
  enter("Instructions", "A different task");
  // React Flow fits the graph even in jsdom, so the canvas can be panned and zoomed.
  const transform = canvas.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const [tx, ty, zoom] = transform.match(/-?[\d.]+/g)!.map(Number);
  fireEvent.contextMenu(pane, { clientX: 680, clientY: 408 });
  fireEvent.click(action("Paste"));
  expect(screen.queryByRole("menu")).toBeNull();
  const copied = canvas.querySelector<HTMLElement>(".react-flow__node.selected")!;
  expect(copied.dataset.id).not.toBe(original[1].id);
  expect(within(copied).getByLabelText("Instructions")).toBeTruthy();
  fireEvent.contextMenu(copied);
  fireEvent.click(action("Remove"));
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(1);
  fireEvent.click(button("Undo"));
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(2);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[1]).toEqual({ ...original[1], instructions: "A different task" });
  expect(book.steps[3]).toEqual({ ...original[1], id: copied.dataset.id, links: [],
    x: Math.round((680 - tx) / zoom - stepWidth / 2), y: Math.round((408 - ty) / zoom - stepHeight / 2) });
});

it("toggles cards and annotations, acts on the right-clicked selection and undoes the whole operation", async () => {
  const original = newPlaybook(playbookTemplates()[0]);
  book = createBook({ ...original, annotations: [{ id: "ink", kind: "drawing", brush: "pen", color: "blue",
    size: "medium", x: 15, y: 25, width: 30, height: 40, points: [[8, 10, 0.5], [23, 18, 0.8]] }] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const entry = within(canvas).getByRole("group", { name: /^Entry ·/ });
  const instructions = within(canvas).getByLabelText("Instructions");
  const stroke = canvas.querySelector('[data-drawing-id="ink"]')!;
  const selection = () => canvas.querySelectorAll(".react-flow__node.selected");
  fireEvent.click(entry);
  fireEvent.click(instructions, { shiftKey: true });
  fireEvent.click(stroke, { shiftKey: true });
  expect(selection()).toHaveLength(3);
  expect(screen.queryByLabelText("Delete drawing")).toBeNull();
  fireEvent.click(entry, { shiftKey: true });
  expect(selection()).toHaveLength(2);
  expect(entry.classList.contains("selected")).toBe(false);
  fireEvent.keyDown(entry, { key: "Enter", shiftKey: true });
  expect(selection()).toHaveLength(3);
  expect(editHistory()).toBeNull();
  fireEvent.contextMenu(stroke);
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(selection()).toHaveLength(3);
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(2);
  expect(canvas.querySelectorAll("[data-drawing-id]")).toHaveLength(2);
  fireEvent.click(button("Remove selection"));
  expect(selection()).toHaveLength(0);
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(4);
  fireEvent.click(button("Undo"));
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(7);
  fireEvent.click(button("Undo"));
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(4);
  fireEvent.keyDown(document.body, { key: "a", metaKey: true });
  expect(selection()).toHaveLength(4);
  fireEvent.contextMenu(entry);
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(0);
  fireEvent.click(button("Undo"));
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(4);
});

it("groups mixed items, renames the frame and selects its members together without changing connections", async () => {
  const source = newPlaybook(playbookTemplates()[0]);
  book = createBook({ ...source, annotations: [{ id: "note", kind: "sticky", text: "Review", color: "yellow",
    x: 15, y: 185, width: 200, height: 200, size: "medium", bold: false, strike: false }] });
  const view = open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const entry = within(canvas).getByRole("group", { name: /^Entry ·/ });
  const note = within(canvas).getByText("Review");
  const selection = () => canvas.querySelectorAll(".react-flow__node.selected");
  fireEvent.click(entry);
  fireEvent.click(note, { shiftKey: true });
  fireEvent.click(button("Group selection"));
  fireEvent.doubleClick(button("Select group Group 1"));
  const input = screen.getByLabelText("Group name");
  fireEvent.change(input, { target: { value: "Morning review" } });
  fireEvent.keyDown(input, { key: "g", metaKey: true, shiftKey: true });
  fireEvent.blur(input);
  expect(button("Select group Morning review")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(note);
  expect(selection()).toHaveLength(2);
  fireEvent.click(entry, { shiftKey: true });
  expect(selection()).toHaveLength(0);
  fireEvent.contextMenu(entry);
  fireEvent.click(screen.getByRole("menuitem", { name: "Ungroup" }));
  expect(canvas.querySelector(".react-flow__node-frame")).toBeNull();
  fireEvent.click(button("Undo"));
  expect(button("Select group Morning review")).toBeTruthy();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.groups).toEqual([{ id: expect.any(String), name: "Morning review", itemIds: [source.steps[0].id, "note"] }]);
  expect(book.steps).toEqual(source.steps);
  view.unmount();
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Select group Morning review" }));
  expect(button("Ungroup selection")).toBeTruthy();
});

it("changes only the selected group's color, supports undo and saves it across canvas visits", async () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const group = { id: "news", name: "News", itemIds: source.steps.slice(0, 2).map(step => step.id) };
  book = createBook({ ...source, groups: [group] });
  const view = open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByRole("button", { name: "Select group News" });
  const frame = () => screen.getByRole("button", { name: "Select group News" }).closest(".playbook-group-frame");
  const color = () => frame()?.getAttribute("data-color");
  expect(color()).toBe("default");
  fireEvent.click(button("Select group News"));
  expect(screen.queryByRole("button", { name: "Align & distribute" })).toBeNull();
  fireEvent.click(button("Group color"));
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(7);
  expect(screen.getByRole("menuitemradio", { name: /default/i, checked: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /purple/i }));
  expect(color()).toBe("purple");
  fireEvent.click(button("Undo"));
  expect(color()).toBe("default");
  fireEvent.click(button("Redo"));
  expect(color()).toBe("purple");
  fireEvent.keyDown(document.body, { key: "a", metaKey: true });
  expect(screen.queryByRole("button", { name: "Group color" })).toBeNull();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(color()).toBe("purple");
  expect(frame()?.getAttribute("data-active")).toBe("false");
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.groups).toEqual([{ ...group, color: "purple" }]);
  expect(book.steps).toEqual(source.steps);
  view.unmount();
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Select group News" }));
  fireEvent.click(button("Group color"));
  expect(screen.getByRole("menuitemradio", { name: /purple/i, checked: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /default/i }));
  expect(color()).toBe("default");
});

it("groups with the keyboard, dissolves a group on single member removal and undoes it together", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const entry = within(canvas).getByRole("group", { name: /^Entry ·/ });
  fireEvent.click(entry);
  fireEvent.click(within(canvas).getByLabelText("Instructions"), { shiftKey: true });
  fireEvent.keyDown(document.body, { key: "g", ctrlKey: true });
  expect(button("Ungroup selection")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "G", ctrlKey: true, shiftKey: true });
  expect(button("Group selection")).toBeTruthy();
  fireEvent.click(button("Undo"));
  fireEvent.doubleClick(entry);
  expect(canvas.querySelectorAll(".react-flow__node.selected")).toHaveLength(1);
  fireEvent.keyDown(entry, { key: "Delete" });
  expect(canvas.querySelector(".react-flow__node-frame")).toBeNull();
  expect(canvas.querySelectorAll(".react-flow__node-playbook")).toHaveLength(2);
  fireEvent.click(button("Undo"));
  expect(button("Select group Group 1")).toBeTruthy();
  expect(canvas.querySelectorAll(".react-flow__node-playbook")).toHaveLength(3);
});

it("locks a selection in one undoable edit and keeps the lock when reopening the draft", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = { ...createBook(draft), scheduledRevision: 1, nextRunAt: 123456 };
  const view = open(PLAYBOOKS_PATH + "/" + book.id);
  const entry = await screen.findByRole("group", { name: /^Entry ·/ });
  const mate = screen.getByRole("group", { name: /^Mate ·/ });
  fireEvent.click(entry);
  fireEvent.click(mate, { shiftKey: true });
  fireEvent.click(button("Lock selection"));
  expect(entry.classList.contains("draggable")).toBe(false);
  expect(mate.classList.contains("draggable")).toBe(false);
  expect(button("Remove selection").hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: "Align & distribute" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  fireEvent.keyDown(entry, { key: "ArrowRight" });
  fireEvent.keyDown(entry, { key: "Backspace" });
  fireEvent.click(button("Undo"));
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  expect(button("Lock selection")).toBeTruthy();
  fireEvent.click(button("Redo"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.lockedIds).toEqual(draft.steps.slice(0, 2).map(step => step.id));
  expect(book.steps).toEqual(draft.steps);
  view.unmount();
  open(PLAYBOOKS_PATH + "/" + book.id);
  const lockedEntry = await screen.findByRole("group", { name: /^Entry ·/ });
  fireEvent.click(button("Expand Entry step"));
  expect(button("Remove step").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Close step settings"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.contextMenu(lockedEntry);
  expect(screen.getByRole("menuitem", { name: "Remove" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("menuitem", { name: "Unlock" }));
  expect(lockedEntry.classList.contains("draggable")).toBe(true);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.lockedIds).toEqual([draft.steps[1].id]);
});

it("locks the entire group, skips it in mixed deletions and unlocks it from the frame", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const group = { id: "frame", name: "Review", itemIds: [draft.steps[0].id, "note"] };
  book = createBook({ ...draft, groups: [group], annotations: [
    { id: "note", kind: "sticky", text: "Check", x: 0, y: 300, width: 200, height: 200,
      color: "yellow", size: "medium", bold: false, strike: false },
  ] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const frame = await screen.findByRole("button", { name: "Select group Review" });
  fireEvent.contextMenu(frame);
  fireEvent.click(screen.getByRole("menuitem", { name: "Lock" }));
  const note = screen.getByRole("group", { name: /Sticky Note · Check/ });
  expect(note.classList.contains("draggable")).toBe(false);
  expect(screen.queryByRole("button", { name: "Ungroup selection" })).toBeNull();
  fireEvent.click(screen.getByRole("group", { name: /^Output ·/ }), { shiftKey: true });
  fireEvent.click(button("Remove selection"));
  expect(screen.queryByRole("group", { name: /^Output ·/ })).toBeNull();
  expect(screen.getByRole("group", { name: /^Entry ·/ })).toBeTruthy();
  fireEvent.doubleClick(note.querySelector(".playbook-annotation")!);
  expect(screen.queryByRole("textbox", { name: "Sticky Note" })).toBeNull();
  expect(note.querySelector(".react-flow__resize-control")).toBeNull();
  fireEvent.click(frame);
  fireEvent.click(button("Unlock selection"));
  expect(button("Ungroup selection")).toBeTruthy();
  expect(note.classList.contains("draggable")).toBe(true);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.lockedIds).toEqual([]);
  expect(book.groups).toEqual([group]);
  expect(book.annotations?.[0]).toMatchObject({ kind: "sticky", text: "Check" });
});

it("aligns and distributes the selection from both menus as separate layout edits", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const steps = draft.steps.map((step, i) => ({ ...step, x: [0, 358, 870][i], y: [0, 100, 36][i] }));
  book = { ...createBook({ ...draft, steps }), scheduledRevision: 1, nextRunAt: 123456 };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const entry = await screen.findByRole("group", { name: /^Entry ·/ });
  const action = (name: string) => screen.getByRole("menuitem", { name });
  fireEvent.click(entry);
  fireEvent.click(screen.getByRole("group", { name: /^Mate ·/ }), { shiftKey: true });
  fireEvent.click(button("Align & distribute"));
  expect(action("Distribute horizontally").hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(action("Align left"), { key: "Escape" });
  fireEvent.click(screen.getByRole("group", { name: /^Output ·/ }), { shiftKey: true });
  fireEvent.click(button("Align & distribute"));
  fireEvent.click(action("Align vertical centers"));
  fireEvent.contextMenu(entry);
  fireEvent.click(action("Align & distribute"));
  fireEvent.click(action("Distribute horizontally"));
  expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  fireEvent.click(button("Undo"));
  expect(button("Undo").hasAttribute("disabled")).toBe(false);
  fireEvent.click(button("Undo"));
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Redo"));
  fireEvent.click(button("Redo"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps).toEqual(steps.map((step, i) => ({ ...step, x: i * 435, y: 55 })));
});

it("moves a mixed box selection as a single edit and leaves the other cards alone", async ({ onTestFinished }) => {
  measureCanvasNodes();
  onTestFinished(() => { vi.restoreAllMocks(); });
  const original = newPlaybook(playbookTemplates()[0]);
  book = createBook({ ...original, annotations: [{ id: "line", kind: "drawing", brush: "pen", color: "blue",
    size: "medium", x: 15, y: 185, width: 30, height: 40, points: [[8, 10, 0.5], [23, 18, 0.8]] }] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const pane = canvas.querySelector(".react-flow__pane")!;
  await within(canvas).findByRole("button", { name: /^Disconnect Mate/ });
  const transform = canvas.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
  const [tx, ty, zoom] = transform.match(/-?[\d.]+/g)!.map(Number);
  const pointer = (x: number, y: number) => ({
    pointerId: 1, button: 0, isPrimary: true, clientX: tx + x * zoom, clientY: ty + y * zoom,
  });
  // An empty jsdom client rect would trigger auto-pan on the first pointer move.
  vi.spyOn(canvas.querySelector(".react-flow")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1024, 768));
  fireEvent.pointerDown(pane, pointer(-40, -40));
  fireEvent.pointerMove(pane, pointer(330, 240));
  fireEvent.pointerUp(pane, pointer(330, 240));
  expect(canvas.querySelectorAll(".react-flow__node.selected")).toHaveLength(2);
  expect(editHistory()).toBeNull();
  const entry = within(canvas).getByRole("group", { name: /^Entry ·/ });
  fireEvent.keyDown(entry, { key: "ArrowRight" });
  fireEvent.click(button("Undo"));
  expect(button("Undo").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Redo"));
  showLibrary();
  await screen.findByText("Your playbooks");
  const dx = book.steps[0].x - original.steps[0].x;
  expect(dx).toBeGreaterThan(0);
  expect(book.annotations![0].x).toBe(15 + dx);
  expect(book.steps.slice(1)).toEqual(original.steps.slice(1));
});

it("shows brief copy feedback only for the copied selection and restarts it on repeat", async ({ onTestFinished }) => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.click(within(canvas).getByRole("group", { name: /^Entry ·/ }));
  fireEvent.click(within(canvas).getByLabelText("Instructions"), { shiftKey: true });
  const toolbar = within(screen.getByRole("toolbar", { name: "Selection actions" }));
  const copy = toolbar.getByRole("button", { name: "Copy selection" });
  const feedback = () => toolbar.queryByText(/Copied/);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });

  expect(feedback()).toBeNull();
  fireEvent.click(copy);
  expect(feedback()).toBeTruthy();
  act(() => vi.advanceTimersByTime(1000));
  fireEvent.click(copy);
  act(() => vi.advanceTimersByTime(1000));
  expect(feedback()).toBeTruthy();
  act(() => vi.advanceTimersByTime(500));
  expect(feedback()).toBeNull();
  fireEvent.keyDown(document.body, { key: "c", metaKey: true });
  expect(feedback()).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "v", metaKey: true });
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(5);
  expect(feedback()).toBeNull();
});

it("shares a canvas copy across tabs and keeps Duplicate independent of the clipboard", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  const other = { ...createBook({ title: "Second", steps: [] }), id: "second" };
  otherBooks = [other];
  open(PLAYBOOKS_PATH + "/" + book.id);
  const mate = await screen.findByRole("group", { name: /^Mate ·/ });
  fireEvent.click(mate);
  expect(fireEvent.keyDown(mate, { key: "c", metaKey: true })).toBe(false);
  const input = screen.getByLabelText("Instructions");
  act(() => input.focus());
  for (const key of ["a", "c", "v", "d"]) expect(fireEvent.keyDown(input, { key, metaKey: true })).toBe(true);
  expect(fireEvent.contextMenu(input)).toBe(true);
  expect(fireEvent.paste(input)).toBe(true);
  expect(editHistory()).toBeNull();
  const output = screen.getByRole("group", { name: /^Output ·/ });
  fireEvent.click(output);
  fireEvent.keyDown(output, { key: "d", ctrlKey: true });
  expect(screen.getAllByRole("group", { name: /^Output ·/ })).toHaveLength(2);
  showLibrary();
  await choosePlaybook(other.title);
  fireEvent.keyDown(button("Playbook actions"), { key: "v", ctrlKey: true });
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(1);
  fireEvent.keyDown(document.body, { key: "d", metaKey: true });
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(2);
  fireEvent.keyDown(document.body, { key: "Backspace" });
  expect(screen.getAllByLabelText("Instructions")).toHaveLength(1);
  showLibrary();
  await choosePlaybook(book.title);
  expect(otherBooks[0].steps).toHaveLength(1);
  expect(otherBooks[0].steps[0]).toMatchObject({ kind: "mate", links: [] });
});

it("copies and duplicates pen strokes with one undo per action and closes the menu on an outside press", async () => {
  book = createBook({ ...newPlaybook(), annotations: [{ id: "ink", kind: "drawing", brush: "pen", color: "blue",
    size: "medium", x: 15, y: 25, width: 30, height: 40, points: [[8, 10, 0.5], [23, 18, 0.8]] }] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const pen = await screen.findByRole("group", { name: "Pen drawing" });
  const stroke = pen.querySelector("path")!;
  const count = () => screen.getAllByRole("group", { name: "Pen drawing" }).length;
  fireEvent.contextMenu(stroke);
  fireEvent.pointerDown(document.querySelector(".react-flow__pane")!);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.contextMenu(stroke);
  fireEvent.click(screen.getByRole("menuitem", { name: "Duplicate" }));
  expect(count()).toBe(2);
  fireEvent.click(button("Undo"));
  expect(count()).toBe(1);
  fireEvent.click(pen);
  expect(fireEvent.copy(pen)).toBe(false);
  expect(fireEvent.paste(pen)).toBe(false);
  expect(count()).toBe(2);
  fireEvent.click(button("Undo"));
  expect(count()).toBe(1);
  fireEvent.click(button("Redo"));
  expect(count()).toBe(2);
  expect(screen.getAllByRole("group", { name: "Pen drawing" })[1].querySelector("path")?.getAttribute("d")).toBe(stroke.getAttribute("d"));
});

it("undoes note formatting, typing and placement as separate edits without saving a no-op", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.click(button("Add Sticky Note"));
  fireEvent.click(canvas.querySelector(".react-flow__pane")!, { clientX: 200, clientY: 130 });
  enter("Sticky Note", "Re");
  enter("Sticky Note", "Review");
  fireEvent.keyDown(screen.getByLabelText("Sticky Note"), { key: "Escape" });
  fireEvent.click(button("Bold"));
  const bold = () => canvas.querySelector(".playbook-annotation")?.getAttribute("data-bold");
  expect(bold()).toBe("true");
  fireEvent.click(button("Undo"));
  expect(bold()).toBe("false");
  expect(screen.getByText("Review")).toBeTruthy();
  fireEvent.click(button("Undo"));
  expect(screen.getByText("Type anything")).toBeTruthy();
  fireEvent.click(button("Undo"));
  expect(canvas.querySelector(".playbook-annotation")).toBeNull();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(save).not.toHaveBeenCalled();
  await choosePlaybook(book.title);
  fireEvent.click(await screen.findByRole("button", { name: "Redo" }));
  fireEvent.click(button("Redo"));
  expect(screen.getByText("Review")).toBeTruthy();
});

it("adds blank cards without selecting or linking them and lets users connect them later", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByRole("toolbar", { name: "Playbook tools" });
  for (const name of ["Approval", "Output", "Entry", "Entry"]) fireEvent.click(button("Add " + name));
  addFromMenu(/^Prompt/);
  fireEvent.click(button("Add Mate"));
  expect(screen.getByRole("group", { name: /^Entry 1 · Run manually/ })).toBeTruthy();
  expect(screen.getByRole("group", { name: /^Entry 2 · Run manually/ })).toBeTruthy();
  const promptCard = screen.getByRole("group", { name: /^Prompt ·/ });
  expect(promptCard.querySelectorAll("[data-handlepos]")).toHaveLength(1);
  expect(promptCard.querySelector('.source[data-handlepos="right"]')).toBeTruthy();
  fireEvent.click(button("Expand Entry 2 step"));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByLabelText("Next step").textContent).toContain("No connection");
  fireEvent.click(dialog.getByLabelText("Next step"));
  expect(screen.queryByRole("option", { name: /^Prompt/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /^Mate/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Close step settings" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(button("Add Output"));
  showLibrary();
  await screen.findByText("Your playbooks");
  const [approval, output, first, second, prompt, mate, extra] = book.steps;
  expect(approval).toMatchObject({ kind: "approval", question: "", links: link(null) });
  expect(first).toMatchObject({ kind: "entry", timing: null, links: link(null) });
  expect(second).toMatchObject({ kind: "entry", timing: null, links: link(mate.id) });
  expect(prompt).toMatchObject({ kind: "prompt", text: "", links: link(null) });
  expect(mate).toMatchObject({ kind: "mate", instructions: "", assistantId: null, links: link(null) });
  for (const step of [output, extra]) expect(step).toMatchObject({ kind: "output", title: "", links: link(null) });
});

it("allows 64 cards before disabling the add tools", async () => {
  book = createBook({ title: "Large playbook", steps: Array.from({ length: 63 }, (_, index) => ({
    id: `output-${index}`, kind: "output", destination: "notification", title: "", x: index * columnSpacing, y: 0, links: [],
  })) });
  open(PLAYBOOKS_PATH + "/" + book.id);

  const addOutput = await screen.findByRole("button", { name: "Add Output" });
  expect(addOutput.hasAttribute("disabled")).toBe(false);
  expect(button("Add Parallel").hasAttribute("disabled")).toBe(true);
  fireEvent.click(addOutput);
  await waitFor(() => expect(book.steps).toHaveLength(64));
  expect(button("Add Output").hasAttribute("disabled")).toBe(true);
  expect(button("All steps").hasAttribute("disabled")).toBe(true);
});

it("clears the insertion point on a blank canvas click and preserves the original chain", async () => {
  const original = newPlaybook(playbookTemplates()[0]);
  book = createBook(original);
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  const canvas = screen.getByRole("region", { name: "Playbook canvas" });
  // With box selection enabled the pane distinguishes clicks from drags on pointer up.
  const pane = canvas.querySelector(".react-flow__pane")!;
  fireEvent.pointerDown(pane, { pointerId: 1, button: 0, isPrimary: true });
  fireEvent.pointerUp(pane, { pointerId: 1, button: 0, isPrimary: true });
  expect(canvas.querySelector(".react-flow__node.selected")).toBeNull();
  addFromMenu(/^Prompt/);
  fireEvent.click(button("Add Mate"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps.slice(0, 3)).toEqual(original.steps);
  expect(book.steps.slice(3)).toMatchObject([
    { kind: "prompt", text: "", links: link(null) },
    { kind: "mate", instructions: "", assistantId: null, links: link(null) },
  ]);
});

it("runs the only Entry directly even with multiple Prompts feeding the same Mate", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Entry ·/ }));
  addFromMenu(/^Prompt/);
  enter("Prompt text", "Check last week");
  addFromMenu(/^Prompt/);
  fireEvent.change(screen.getAllByLabelText("Prompt text")[1], { target: { value: "Cite sources" } });
  fireEvent.click(button("Run"));
  expect(screen.queryByRole("menu", { name: "Run from" })).toBeNull();
  await screen.findByRole("alert");
  const [entry, mate, , prompt, other] = book.steps;
  expect(entry.links[0]?.to).toBe(mate.id);
  expect(prompt.links[0]?.to).toBe(mate.id);
  expect(other.links[0]?.to).toBe(mate.id);
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ entryId: entry.id })]);
});

it("offers a starting Mate alongside an Entry without offering prompts or downstream Mates", async () => {
  const draft = newPlaybook(playbookTemplates()[2]);
  const first = draft.steps[1];
  if (first.kind !== "mate") throw new Error("Expected a Mate");
  first.instructions = "";
  const extra = newPlaybook(playbookTemplates()[0]);
  book = createBook({ ...draft, steps: [...draft.steps, ...extra.steps] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Run" }));
  const menu = within(screen.getByRole("menu", { name: "Run from" }));
  expect(menu.getAllByRole("menuitem")).toHaveLength(2);
  expect(menu.getByRole("menuitem", { name: /^Entry ·/ })).toBeTruthy();
  expect(menu.queryByRole("menuitem", { name: /^Prompt ·/ })).toBeNull();
  fireEvent.click(menu.getByRole("menuitem", { name: /^Mate · Compare three approaches/ }));
  await screen.findByRole("alert");
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ entryId: draft.steps[1].id })]);
});

it("runs a single Parallel directly without an Entry and shows validation errors as toasts", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Parallel" }));
  confirmParallel();
  fireEvent.click(button("Run"));
  expect(screen.queryByRole("menu", { name: "Run from" })).toBeNull();
  const alert = await screen.findByRole("alert");
  expect(alert.dataset.toastType).toBe("error");
  expect(alert.textContent).toContain("Finish the playbook with an output");
  expect(book.steps[0].kind).toBe("parallel");
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ entryId: book.steps[0].id })]);
});

it("offers independent Parallel starts without listing the Mates in their branches", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Parallel" }));
  confirmParallel();
  fireEvent.click(button("Add Parallel"));
  confirmParallel();
  fireEvent.click(button("Run"));
  const menu = within(screen.getByRole("menu", { name: "Run from" }));
  expect(menu.getAllByRole("menuitem")).toHaveLength(3);
  expect(menu.getByRole("menuitem", { name: /^Entry ·/ })).toBeTruthy();
  expect(menu.getByRole("menuitem", { name: /^Parallel 1 ·/ })).toBeTruthy();
  fireEvent.click(menu.getByRole("menuitem", { name: /^Parallel 2 ·/ }));
  await screen.findByRole("alert");
  const second = book.steps.filter(step => step.kind === "parallel")[1];
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ entryId: second.id })]);
});

it("explains missing and disconnected starts on Run without sending a run request", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const runButton = await screen.findByRole("button", { name: "Run" });
  fireEvent.mouseEnter(runButton);
  const hint = (await screen.findByRole("tooltip")).textContent;
  expect(hint).toContain("Add an Entry, Run, Mate, or Parallel card");
  fireEvent.click(runButton);
  expect(screen.getByRole("alert").textContent).toBe(hint);
  fireEvent.click(button("Add Mate"));
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("Run"));
  expect(screen.getByRole("alert").textContent).toContain("Connect Entry, Run, Mate, or Parallel to the next step");
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("shows one missing Mate toast for a template and clears it when leaving the editor", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  invoke.mockImplementation((channel, args) => channel === channels.runNow
    ? Promise.resolve({ success: false, error: "Choose a Mate for each task" })
    : read(channel, args));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const runButton = await screen.findByRole("button", { name: "Run" });
  for (let i = 0; i < 2; i++) {
    fireEvent.click(runButton);
    const alert = await screen.findByRole("alert");
    expect(alert.dataset.toastType).toBe("error");
    expect(alert.textContent).toBe("Choose a Mate for each task");
    expect(document.querySelector(".playbook-notice")).toBeNull();
  }
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps a Prompt-only draft idle and limits its target picker to Mate cards", async () => {
  const draft = newPlaybook(playbookTemplates()[3]);
  book = createBook({ ...draft, steps: [{ ...draft.steps[0], links: link(null) }, ...draft.steps.slice(2)] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const runButton = await screen.findByRole("button", { name: "Run" });
  expect(runButton.hasAttribute("disabled")).toBe(false);
  fireEvent.click(runButton);
  expect(screen.getByRole("alert").textContent).toContain("Add an Entry, Run, Mate, or Parallel card");
  fireEvent.click(button("Add Mate"));
  fireEvent.click(button("Expand Prompt step"));
  fireEvent.click(screen.getByLabelText("Target Mate or Run"));
  expect(screen.getByRole("option", { name: /^Mate/ })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /Approval|Output/ })).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("offers a choice of Entries before running and sends the chosen id with the saved revision", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Entry ·/ }));
  fireEvent.click(button("Add Entry"));
  fireEvent.click(button("Run"));
  const menu = within(screen.getByRole("menu", { name: "Run from" }));
  expect(menu.getAllByRole("menuitem")).toHaveLength(2);
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
  fireEvent.click(menu.getByRole("menuitem", { name: /^Entry 2 · Run manually/ }));
  await screen.findByRole("alert");
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({
    id: book.id, revision: 2, entryId: book.steps.at(-1)!.id,
  })]);
  expect(book.steps[0].links[0]?.to).toEqual(book.steps.at(-1)!.links[0]?.to);
  expect(screen.queryByRole("menu")).toBeNull();
});

it("adds selected files to a Mate, replaces one in place and rejects unsupported drops", async () => {
  const files = new Map<string, string>();
  invoke.mockImplementation(async (channel, args = []) => {
    if (channel === channels.uploadFile) {
      const { name, data } = args[0] as { name: string; data: string };
      files.set(name, data);
      return ok({ fileId: String(files.size), name, kind: name.endsWith(".png") ? "image" : "document", byteSize: atob(data).length });
    }
    if (channel === channels.readFile) return ok({ mimeType: "text/plain", data: [...files.values()][Number(args[0]) - 1] });
    return read(channel, args);
  });
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const mate = await screen.findByRole("group", { name: /^Mate ·/ });
  const target = book.steps.find(s => s.kind === "mate")!;
  fireEvent.click(mate);
  const toolbar = screen.getByRole("toolbar", { name: "Playbook tools" });
  const inputs = toolbar.querySelectorAll("input[type=file]");
  expect(inputs[0].getAttribute("accept")).toBe("image/*");
  expect(inputs[1].getAttribute("accept")).toBe(".pdf,.doc,.docx,.txt");
  const count = book.steps.length;
  fireEvent.click(button("Add Image"));
  fireEvent.change(inputs[0], { target: { files: [] } });
  expect(book.steps).toHaveLength(count);
  fireEvent.click(button("Add Document"));
  fireEvent.change(inputs[1], { target: { files: [new File(["original"], "notes.txt")] } });
  await waitFor(() => expect(book.steps).toHaveLength(count + 1));
  await waitFor(() => expect(button("Add Document").hasAttribute("disabled")).toBe(false));
  const card = book.steps.at(-1)!;
  expect(card).toMatchObject({ kind: "document", links: link(target.id), fileId: "1", name: "notes.txt" });
  expect(JSON.stringify(book)).not.toContain(btoa("original"));
  fireEvent.click(button("Expand Document step"));
  const settings = await screen.findByRole("dialog");
  expect(within(settings).queryByText("Test step")).toBeNull();
  fireEvent.change(settings.querySelector("input[type=file]")!, { target: { files: [new File(["new"], "new.txt")] } });
  await waitFor(() => expect(book.steps.at(-1)).toMatchObject({ id: card.id, links: card.links, fileId: "2", name: "new.txt" }));
  await waitFor(() => expect(settings.querySelector("[inert]")).toBeNull());
  fireEvent.click(button("Done"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const canvas = screen.getByRole("region", { name: "Playbook canvas" });
  fireEvent.drop(canvas, { dataTransfer: { files: [new File(["bad"], "bad.exe")] } });
  await screen.findByText(/Choose an image or a PDF/);
  expect(files.size).toBe(2);
  fireEvent.drop(mate, { dataTransfer: { files: [new File(["png"], "sample.png"), new File(["doc"], "sample.doc")] } });
  await waitFor(() => expect(book.steps).toHaveLength(count + 3));
  expect(book.steps.slice(-2)).toMatchObject([{ kind: "image", links: link(target.id) }, { kind: "document", links: link(target.id) }]);
});

it("restores a saved Document and its link, then releases undo files when the tab closes", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const doc = { id: "doc", kind: "document", name: "notes.txt", fileId: "text", byteSize: 5,
    x: 0, y: 180, links: link(draft.steps[1].id) } as const;
  book = createBook({ ...draft, steps: [...draft.steps, doc] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const card = (await screen.findByText("notes.txt")).closest(".react-flow__node")!;
  fireEvent.click(card);
  fireEvent.keyDown(card, { key: "Delete" });
  await waitFor(() => expect(book.steps).toEqual(draft.steps));
  expect(invoke).toHaveBeenCalledWith(channels.update, [expect.objectContaining({ steps: draft.steps }), ["text"]]);
  fireEvent.click(button("Undo"));
  expect(await screen.findByText("notes.txt")).toBeTruthy();
  await waitFor(() => expect(book.steps.at(-1)).toEqual(doc));
  expect(invoke).not.toHaveBeenCalledWith(channels.uploadFile, expect.anything());
  fireEvent.click(button("Redo"));
  fireEvent.click(button("Close " + book.title));
  await screen.findByText("Your playbooks");
  expect(invoke).toHaveBeenCalledWith(channels.releaseUndoFiles, [{ id: book.id, revision: book.revision }]);
  await choosePlaybook(book.title);
  expect(editHistory()).toBeNull();
});

it("places, formats and persists canvas notes without changing the published steps", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = { ...createBook(draft), scheduledRevision: 1, nextRunAt: 123456 };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const pane = canvas.querySelector(".react-flow__pane")!;
  fireEvent.click(button("Add Text"));
  expect(button("Add Text").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(pane, { clientX: 132, clientY: 170 });
  const text = await screen.findByRole("textbox", { name: "Text" });
  expect(document.activeElement).toBe(text);
  fireEvent.change(text, { target: { value: "Morning review" } });
  fireEvent.keyDown(text, { key: "n" });
  expect(button("Add Sticky Note").getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(button("Bold"));
  fireEvent.keyDown(text, { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "n" });
  fireEvent.click(pane, { clientX: 405, clientY: 260 });
  enter("Sticky Note", "Review the sources");
  fireEvent.click(button("Note color"));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /blue/i }));
  expect(canvas.querySelectorAll(".react-flow__node-annotation [data-handlepos]")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps).toEqual(draft.steps);
  expect(book.annotations).toMatchObject([
    { kind: "text", text: "Morning review", bold: true },
    { kind: "sticky", text: "Review the sources", color: "blue" },
  ]);
  await choosePlaybook(draft.title);
  fireEvent.doubleClick(await screen.findByText("Review the sources"));
  enter("Sticky Note", "Done");
  fireEvent.click(button("Delete Sticky Note"));
  await waitFor(() => expect(book.annotations).toHaveLength(1));
  expect(book.steps).toEqual(draft.steps);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
});

it("draws with independent brushes, cancels unfinished strokes and saves drawings separately from steps", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  book = { ...createBook(draft), scheduledRevision: 1, nextRunAt: 123456 };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.keyDown(canvas, { key: "p" });
  expect(button("Draw").getAttribute("aria-pressed")).toBe("true");
  expect(button("Select").getAttribute("aria-pressed")).toBe("false");
  const stroke = (cancel = false) => {
    const layer = canvas.querySelector<HTMLElement>(".playbook-drawing-layer")!;
    layer.setPointerCapture = vi.fn();
    fireEvent.pointerDown(layer, { pointerId: 1, clientX: 50, clientY: 90, button: 0 });
    fireEvent.pointerMove(layer, { pointerId: 1, clientX: 110, clientY: 135 });
    fireEvent.pointerUp(layer, { pointerId: 2, clientX: 220, clientY: 220 });
    if (cancel) fireEvent.pointerCancel(layer, { pointerId: 1 });
    fireEvent.pointerUp(layer, { pointerId: 1, clientX: 150, clientY: 90 });
  };
  stroke(true);
  expect(canvas.querySelector(".react-flow__node-drawing")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(button("blue ink"));
  fireEvent.click(button("thick stroke"));
  stroke();
  fireEvent.click(button("Highlighter"));
  expect(button("yellow ink").getAttribute("aria-pressed")).toBe("true");
  stroke();
  fireEvent.keyDown(canvas, { key: "z", metaKey: true });
  expect(canvas.querySelectorAll(".react-flow__node-drawing")).toHaveLength(1);
  expect(button("Highlighter").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(canvas, { key: "z", shiftKey: true, metaKey: true });
  expect(canvas.querySelectorAll(".react-flow__node-drawing")).toHaveLength(2);
  fireEvent.click(button("Pen"));
  expect(button("thick stroke").getAttribute("aria-pressed")).toBe("true");
  expect(button("blue ink").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(canvas, { key: "Escape" });
  expect(screen.queryByRole("toolbar", { name: "Drawing tools" })).toBeNull();
  expect(canvas.querySelectorAll(".react-flow__node-drawing [data-handlepos]")).toHaveLength(0);
  expect(screen.queryByRole("button", { name: "Update schedule" })).toBeNull();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps).toEqual(draft.steps);
  expect(book.annotations).toMatchObject([
    { kind: "drawing", brush: "pen", size: "thick", color: "blue" },
    { kind: "drawing", brush: "highlighter", size: "medium", color: "yellow" },
  ]);
  const pen = book.annotations?.[0];
  if (pen?.kind !== "drawing") throw new Error("Expected a drawing");
  expect(pen.points).toHaveLength(3);
  const [start, middle, end] = pen.points;
  expect(start[1]).toBe(end[1]);
  expect(middle[1]).toBeGreaterThan(start[1]);
  expect((middle[0] - start[0]) / (end[0] - start[0])).toBeCloseTo(0.6, 2);
  await choosePlaybook(draft.title);
  const drawing = await screen.findByRole("group", { name: "Pen drawing" });
  fireEvent.click(drawing);
  fireEvent.click(button("Delete drawing"));
  await waitFor(() => expect(book.annotations).toHaveLength(1));
  expect(book.annotations?.[0]).toMatchObject({ brush: "highlighter" });
});

it("erases a crossed stroke between pointer samples and leaves other annotations alone", async ({ onTestFinished }) => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const stroke = { kind: "drawing", brush: "pen", color: "default", size: "thin", x: 18, y: 0, width: 12, height: 42 } as const;
  book = createBook({ ...draft, lockedIds: ["locked"], annotations: [
    { ...stroke, id: "crossed", points: [[2, 2], [2, 40]] },
    { ...stroke, id: "locked", points: [[2, 2], [2, 40]] },
    { ...stroke, id: "untouched", x: 100, points: [[2, 2], [2, 40]] },
    { id: "note", kind: "sticky", color: "yellow", text: "Reminder", size: "medium", bold: false, strike: false,
      x: 0, y: 0, width: 180, height: 180 },
  ] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.click(button("Draw"));
  fireEvent.click(button("Eraser"));
  const layer = canvas.querySelector<HTMLElement>(".playbook-drawing-layer")!;
  layer.setPointerCapture = vi.fn();
  const original = document.elementsFromPoint;
  document.elementsFromPoint = x => Math.abs(x - 20) < 3
    ? [layer, ...canvas.querySelectorAll('[data-drawing-id="crossed"], [data-drawing-id="locked"]')] : [layer];
  onTestFinished(() => {
    if (original) document.elementsFromPoint = original;
    else Reflect.deleteProperty(document, "elementsFromPoint");
  });
  fireEvent.pointerDown(layer, { pointerId: 1, button: 0, clientX: 0, clientY: 10 });
  fireEvent.pointerMove(layer, { pointerId: 1, clientX: 40, clientY: 10 });
  fireEvent.pointerUp(layer, { pointerId: 1, clientX: 40, clientY: 10 });
  await waitFor(() => expect(book.annotations?.map(item => item.id)).toEqual(["locked", "untouched", "note"]));
  expect(book.steps).toEqual(draft.steps);
});

it("cancels annotation placement and keeps annotations independent of the step toolbar", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.click(button("Add Sticky Note"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(canvas.querySelector(".react-flow__pane")!);
  expect(button("Select").getAttribute("aria-pressed")).toBe("true");
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(document.body, { key: "t" });
  fireEvent.click(button("Add Mate"));
  expect(button("Add Text").getAttribute("aria-pressed")).toBe("false");
  expect(canvas.querySelector(".react-flow__node-annotation")).toBeNull();
  expect(screen.getByLabelText("Assigned Mate")).toBeTruthy();
});

it("places a second annotation by keyboard without overwriting the focused one", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.keyDown(canvas, { key: "t" });
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  enter("Text", "Keep me");
  fireEvent.keyDown(screen.getByLabelText("Text"), { key: "Escape" });
  fireEvent.keyDown(document.activeElement!, { key: "n" });
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  enter("Sticky Note", "New note");
  expect(screen.getByText("Keep me")).toBeTruthy();
  expect(button("Arrange steps").hasAttribute("disabled")).toBe(true);
  expect(button("Fit to view").hasAttribute("disabled")).toBe(false);
  fireEvent.keyDown(screen.getByLabelText("Sticky Note"), { key: "Escape" });
  fireEvent.keyDown(document.activeElement!, { key: "Backspace" });
  expect(canvas.querySelectorAll(".react-flow__node-annotation")).toHaveLength(1);
  expect(screen.getByText("Keep me")).toBeTruthy();
});

it("opens All steps from the keyboard and adds a card from the menu at the selected step", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const tools = await screen.findByRole("toolbar", { name: "Playbook tools" });
  const all = within(tools).getByRole("button", { name: "All steps" });
  fireEvent.click(button("Add Mate"));
  fireEvent.click(screen.getByRole("group", { name: /^Mate ·/ }));
  fireEvent.keyDown(button("Select"), { key: "End" });
  expect(document.activeElement).toBe(all);
  fireEvent.keyDown(all, { key: "ArrowUp" });
  const menu = screen.getByRole("menu", { name: "All steps" });
  expect(within(menu).getAllByRole("menuitem")).toHaveLength(10);
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(all.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(all);
  fireEvent.click(screen.getByRole("menuitem", { name: /^Approval/ }));
  expect(screen.queryByRole("menu", { name: "All steps" })).toBeNull();
  await waitFor(() => expect(book.steps).toHaveLength(2));
  expect(book.steps[1].kind).toBe("approval");
  expect(book.steps[0].links).toEqual(link(book.steps[1].id));
});

it("highlights just the cards added from All steps without setting a new insertion point", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  addFromMenu(/^Parallel/);
  confirmParallel();
  expect(canvas.querySelectorAll(".playbook-added")).toHaveLength(4);
  addFromMenu(/^Approval/);
  expect(canvas.querySelectorAll(".playbook-added")).toHaveLength(1);
  expect(canvas.querySelector(".playbook-added")?.contains(button("Expand Approval step"))).toBe(true);
  expect(canvas.querySelector(".react-flow__node.selected")).toBeNull();
});

it("dismisses All steps on a blank canvas press even when the pane consumes the event", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const pane = canvas.querySelector(".react-flow__pane")!;
  const all = button("All steps");
  fireEvent.click(all);
  pane.addEventListener("mousedown", event => event.stopPropagation(), { once: true });
  fireEvent.mouseDown(pane);
  expect(screen.queryByRole("menu", { name: "All steps" })).toBeNull();
  expect(all.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(all);
  fireEvent.mouseDown(all.querySelector("svg")!);
  expect(all.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(all);
  expect(all.getAttribute("aria-expanded")).toBe("false");
  expect(save).not.toHaveBeenCalled();
});

it("shares both file pickers between the toolbar and All steps", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const tools = await screen.findByRole("toolbar", { name: "Playbook tools" });
  const inputs = tools.querySelectorAll<HTMLInputElement>("input[type=file]");
  const image = vi.spyOn(inputs[0], "click");
  const doc = vi.spyOn(inputs[1], "click");
  for (const name of [/^Image/, /^Document/]) {
    fireEvent.click(button("All steps"));
    fireEvent.click(screen.getByRole("menuitem", { name }));
    expect(screen.queryByRole("menu", { name: "All steps" })).toBeNull();
  }
  expect(image).toHaveBeenCalledOnce();
  expect(doc).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it("adds steps from the bottom toolbar and keeps the selection as the insertion point", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const tools = within(await screen.findByRole("toolbar", { name: "Playbook tools" }));
  const add = (name: string) => tools.getByRole("button", { name: "Add " + name });
  expect(add("Output").hasAttribute("disabled")).toBe(false);
  expect(add("Approval").hasAttribute("disabled")).toBe(false);
  expect(tools.queryByRole("button", { name: "Add Prompt" })).toBeNull();
  addFromMenu(/^Prompt/);
  enter("Prompt text", "Check our latest release");
  fireEvent.click(screen.getByRole("group", { name: /^Prompt ·/ }));
  fireEvent.click(add("Mate"));
  expect(add("Output").hasAttribute("disabled")).toBe(false);
  fireEvent.click(add("Output"));
  expect(screen.getByLabelText("Assigned Mate")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Next step")).toBeNull();
  expect(screen.getByRole("toolbar", { name: "Canvas view" })).toBeTruthy();
  showLibrary();
  await screen.findByText("Your playbooks");
  const [prompt, mate, output] = book.steps;
  expect(prompt).toMatchObject({ kind: "prompt", text: "Check our latest release", links: link(mate.id) });
  expect(mate).toMatchObject({ kind: "mate", links: link(output.id) });
  expect(output).toMatchObject({ kind: "output", links: link(null) });
  expect([prompt, mate, output].map(step => [step.x, step.y])).toEqual([[0, 0], [columnSpacing, 0], [2 * columnSpacing, 0]]);
});

it("adds a Run before Mate on the toolbar and saves the chosen model, effort and workspace without a Mate", async () => {
  invoke.mockImplementation(async (channel, args) => {
    if (channel === CHANNELS.providers.getAll) return ok([
      { id: "codex", isEnabled: true, kind: "agent_runtime" },
      { id: "cursor", isEnabled: true, kind: "agent_runtime" },
      { id: "claude_code", isEnabled: false, kind: "agent_runtime" },
    ]);
    if (channel === CHANNELS.providers.getModels) return ok([
      { id: "test-model", displayName: "Test model", supportedEffortLevels: ["low", "high"] },
      { id: "gpt-6.2-sol", displayName: "gpt-6.2-sol", supportedEffortLevels: ["medium", "xhigh", "ultra"] },
      { id: "simple", displayName: "Simple model" },
    ]);
    if (channel === CHANNELS.projects.list) return ok([{ id: "site", name: "website", accountId: "local" }]);
    if (channel === CHANNELS.workspace.list) return ok([{ id: "main", accountId: "local", projectId: "site", name: "website", rootPath: "/site" }]);
    if (channel === CHANNELS.workspace.listGitStates) return ok([{ workspaceId: "main", branch: "main" }]);
    return read(channel, args);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const add = await screen.findByRole("button", { name: "Add Run" });
  const tools = within(screen.getByRole("toolbar", { name: "Playbook tools" })).getAllByRole("button");
  expect(tools[tools.indexOf(add) + 1]).toBe(button("Add Mate"));
  fireEvent.click(add);
  enter("Instructions", "Review the changes");
  fireEvent.click(screen.getByLabelText("Run provider"));
  const codex = await screen.findByRole("option", { name: "Codex" });
  const icon = codex.querySelector("svg")?.outerHTML;
  expect(icon).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Cursor" })).toBeNull();
  expect(screen.queryByRole("option", { name: "Claude" })).toBeNull();
  fireEvent.click(codex);
  expect(screen.getByLabelText("Run provider").querySelector("svg")?.outerHTML).toBe(icon);
  const model = screen.getByLabelText("Run model");
  await waitFor(() => expect(model.hasAttribute("disabled")).toBe(false));
  fireEvent.click(model);
  const sol = await screen.findByRole("menuitemradio", { name: "GPT 6.2 Sol" });
  expect(sol.querySelector("svg")).toBeTruthy();
  fireEvent.mouseEnter(sol);
  const effortMenu = within(screen.getByRole("menu", { name: "GPT 6.2 Sol effort level" }));
  expect(effortMenu.getAllByRole("menuitemradio").map(item => item.textContent)).toEqual(["Medium", "Extra High", "Ultra"]);
  expect(screen.queryByText("Provider default")).toBeNull();
  const extraHigh = effortMenu.getByRole("menuitemradio", { name: "Extra High" });
  fireEvent.mouseDown(extraHigh);
  fireEvent.click(extraHigh);
  expect(screen.queryByRole("menu", { name: "Model selection" })).toBeNull();
  expect(model.textContent).toContain("GPT 6.2 Sol");
  expect(model.textContent).toContain("Extra High");
  await waitFor(() => expect(book.steps[0]).toMatchObject({ model: "gpt-6.2-sol", effortLevel: "xhigh" }));
  fireEvent.click(button("Expand Run step"));
  const dialog = within(await screen.findByRole("dialog", { name: "Run" }));
  expect(dialog.queryByLabelText("Assigned Mate")).toBeNull();
  expect(dialog.getByLabelText("Run provider").querySelector("svg")?.outerHTML).toBe(icon);
  expect(dialog.getByLabelText("Run model").textContent).toContain("Extra High");
  expect(dialog.queryByLabelText("Reasoning effort")).toBeNull();
  fireEvent.click(dialog.getByLabelText("Run model"));
  const simple = await screen.findByRole("menuitemradio", { name: "Simple model" });
  fireEvent.mouseEnter(simple);
  expect(screen.queryByRole("menu", { name: /effort level/ })).toBeNull();
  fireEvent.click(simple);
  expect(dialog.getByLabelText("Run model").textContent).toBe("Simple model");
  await waitFor(() => expect(book.steps[0]).toMatchObject({ model: "simple", effortLevel: null }));
  expect(dialog.getByLabelText("Work in").textContent).toBe("Work (no workspace)");
  fireEvent.click(dialog.getByLabelText("Work in"));
  fireEvent.click(await screen.findByRole("option", { name: "website main" }));
  pick(dialog.getByLabelText("Run provider"), "Cursor");
  expect(dialog.getByLabelText("Run model").textContent).toBe("Choose a model");
  await waitFor(() => expect(dialog.getByLabelText("Run model").hasAttribute("disabled")).toBe(false));
  fireEvent.click(dialog.getByLabelText("Run model"));
  const testModel = await screen.findByRole("menuitemradio", { name: "Test model" });
  fireEvent.mouseDown(testModel);
  fireEvent.mouseEnter(testModel);
  fireEvent.click(testModel);
  const levels = within(screen.getByRole("menu", { name: "Test model effort level" }));
  expect(levels.getAllByRole("menuitemradio").map(item => item.textContent)).toEqual(["Low", "High"]);
  fireEvent.click(levels.getByRole("menuitemradio", { name: "High" }));
  expect(dialog.getByLabelText("Run model").textContent).toContain("High");
  fireEvent.click(button("Close step settings"));
  expect(screen.getByLabelText("Run model").textContent).toContain("High");
  await waitFor(() => expect(book.steps[0]).toMatchObject({ kind: "run", providerId: "cursor", model: "test-model",
    workspaceId: "main", effortLevel: "high", instructions: "Review the changes" }));
});

it("shows project branches in Work in and saves the chosen workspace", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  invoke.mockImplementation(async (channel, args) => {
    if (channel === CHANNELS.projects.list) return ok([{ id: "site", name: "website", accountId: "local" }]);
    if (channel === CHANNELS.workspace.list) return ok([
      { id: "main", accountId: "local", projectId: "site", name: "website", rootPath: "/site" },
      { id: "preview", accountId: "local", projectId: "site", name: "website", rootPath: "/worktrees/preview" },
      { id: "outside", accountId: "other", name: "Other account" },
    ]);
    if (channel === CHANNELS.workspace.listGitStates) return ok([
      { workspaceId: "main", branch: "main" }, { workspaceId: "preview", branch: "feat/preview" },
    ]);
    return read(channel, args);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Mate step" }));
  const field = await screen.findByLabelText("Work in");
  expect(field.textContent).toBe("Work (no workspace)");
  fireEvent.click(field);
  const preview = await screen.findByRole("option", { name: "website feat/preview" });
  expect(screen.getByRole("option", { name: "website main" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Other account" })).toBeNull();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(preview.textContent).not.toContain("/worktrees/preview");
  fireEvent.click(preview);
  expect(field.textContent).toBe("website feat/preview");
  fireEvent.click(button("Close step settings"));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[1]).toMatchObject({ workspaceId: "preview" });
});

it.each(["card", "settings"])("saves the draft and opens Create Mate from the empty %s picker", async surface => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Mate" }));
  if (surface === "settings") fireEvent.click(button("Expand Mate step"));
  const scope = surface === "settings" ? within(await screen.findByRole("dialog", { name: "Mate" })) : screen;
  fireEvent.change(scope.getByLabelText("Instructions"), { target: { value: "Review the draft" } });
  fireEvent.click(scope.getByLabelText("Assigned Mate"));
  const create = await screen.findByRole("option", { name: "Create Mate" });
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(create);
  expect(await screen.findByText("/assistants?new=1")).toBeTruthy();
  expect(book.steps).toMatchObject([{ kind: "mate", assistantId: null, instructions: "Review the draft" }]);
});

it("offers creation when all Mates are archived or still in setup and stays on the card if saving fails", async () => {
  invoke.mockImplementation((channel, args) => channel === CHANNELS.assistants.overview
    ? Promise.resolve(ok({
      assistants: [{ id: "old", name: "Archived", isArchived: true }, { id: "new", name: "Pending" }],
      welcomes: [{ assistantId: "new", question: { profileSetup: { saved: false } } }],
    })) : read(channel, args));
  save.mockResolvedValueOnce({ success: false, error: "Could not save the draft" });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Mate" }));
  fireEvent.click(screen.getByLabelText("Assigned Mate"));
  const create = await screen.findByRole("option", { name: "Create Mate" });
  expect(screen.getAllByRole("option")).toEqual([create]);
  fireEvent.click(create);
  expect(await screen.findByText("Could not save the draft")).toBeTruthy();
  expect(screen.getByLabelText("Assigned Mate").textContent).toBe("Choose a Mate");
});

it("shows searchable catalogue model names next to Mates on the canvas and in the expanded picker", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  invoke.mockImplementation(async (channel, args) => {
    if (channel === CHANNELS.assistants.overview) return ok({ assistants: [
      { id: "researcher", name: "Researcher", providerId: "claude_code", model: "sonnet" },
      { id: "news", name: "News", providerId: "codex", model: "gpt-6.1-terra" },
    ], welcomes: [] });
    if (channel === CHANNELS.providers.getModels) return ok(args?.[0] === "claude_code"
      ? [{ id: "sonnet", displayName: "Claude Sonnet", description: "Claude Sonnet 5 · Best for everyday work" }]
      : [{ id: "gpt-6.1-terra", displayName: "gpt-6.1-terra" }]);
    return read(channel, args);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  const picker = await screen.findByLabelText("Assigned Mate");
  fireEvent.click(picker);
  const researcher = "Researcher (Claude Sonnet 5)";
  const news = "News (GPT 6.1 Terra)";
  expect(screen.queryByRole("option", { name: "Create Mate" })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: researcher }));
  expect(picker.textContent).toBe(researcher);

  fireEvent.click(button("Expand Mate step"));
  const dialog = within(await screen.findByRole("dialog", { name: "Mate" }));
  const expanded = dialog.getByLabelText("Assigned Mate");
  expect(expanded.textContent).toBe(researcher);
  expect(dialog.queryByText("sonnet")).toBeNull();
  fireEvent.click(expanded);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "missing" } });
  expect(screen.getByText("No matching Mates")).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Create Mate" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "6.1 terra" } });
  expect(screen.queryByRole("option", { name: researcher })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: news }));
  expect(expanded.textContent).toBe(news);
  fireEvent.click(dialog.getByLabelText("Close step settings"));
  expect(picker.textContent).toBe(news);
});

it("shows an Entry summary, edits its calendar on expand and keeps other cards editable inline", async () => {
  const draft = newPlaybook(playbookTemplates()[1]);
  book = createBook(draft);
  invoke.mockImplementation((channel, args) => channel === CHANNELS.assistants.overview
    ? Promise.resolve(ok({ assistants: [
      { id: "news", name: "News", model: "Writer" }, { id: "old", name: "Archived", isArchived: true },
    ], welcomes: [] })) : read(channel, args));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const entry = within(await screen.findByRole("group", { name: /^Entry ·/ }));
  const mate = within(screen.getByRole("group", { name: /^Mate ·/ }));
  const approval = within(screen.getByRole("group", { name: /^Approval ·/ }));
  const output = within(screen.getByRole("group", { name: /^Output ·/ }));
  expect(entry.queryByRole("switch")).toBeNull();
  expect(entry.queryByLabelText("Time")).toBeNull();
  expect(entry.getByText("Fri 5:00 PM")).toBeTruthy();
  expect(entry.getByText("Draft schedule")).toBeTruthy();
  fireEvent.click(entry.getByLabelText("Expand Entry step"));
  const dialog = within(await screen.findByRole("dialog", { name: "Entry" }));
  expect(dialog.getByRole("radio", { name: "Scheduled" }).getAttribute("aria-checked")).toBe("true");
  enter("Start date", "21.12.2032");
  pick(dialog.getByLabelText("Repeat interval"), "2");
  fireEvent.click(dialog.getByRole("button", { name: "Tuesday" }));
  pick(dialog.getByLabelText("Time"), "9:15 AM");
  fireEvent.click(dialog.getByLabelText("Close step settings"));
  expect(entry.getByText("Every 2 weeks on Tue, Fri at 9:15 AM")).toBeTruthy();
  expect(entry.getByText(/From 21.12.2032/)).toBeTruthy();
  fireEvent.click(mate.getByLabelText("Assigned Mate"));
  expect(screen.queryByRole("option", { name: /Archived/ })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /News/ }));
  fireEvent.change(mate.getByLabelText("Instructions"), { target: { value: "Summarize the news" } });
  fireEvent.change(approval.getByLabelText("Approval question"), { target: { value: "Send to me?" } });
  pick(output.getByLabelText("Destination"), "In-app notification");
  fireEvent.change(output.getByLabelText("Output title"), { target: { value: "My weekly brief" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Work in")).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith(CHANNELS.workspace.list, expect.anything());
  showLibrary();
  await screen.findByText("Your playbooks");
  const first = draft.steps[0];
  if (first.kind !== "entry") throw new Error("Expected a schedule");
  expect(book.steps).toEqual([
    { ...first, timing: { ...first.timing, dayOfWeek: 5, hour: 9, minute: 15,
      schedule: { startDate: "2032-12-21", interval: 2, daysOfWeek: [5, 2] } } },
    { ...draft.steps[1], assistantId: "news", instructions: "Summarize the news" },
    { ...draft.steps[2], question: "Send to me?" },
    { ...draft.steps[3], destination: "notification", title: "My weekly brief" },
  ]);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it("expands only the chosen card and keeps inline and detailed changes in the same draft", async () => {
  const draft = newPlaybook(playbookTemplates()[2]);
  book = createBook(draft);
  open(PLAYBOOKS_PATH + "/" + book.id);
  const prompt = await screen.findByRole("group", { name: /^Prompt ·/ });
  const [researcher, reviewer] = screen.getAllByRole("group", { name: /^Mate ·/ });
  fireEvent.click(prompt);
  expect(screen.queryByRole("dialog")).toBeNull();
  const inline = within(reviewer).getByLabelText("Instructions");
  fireEvent.change(inline, { target: { value: "Check all citations" } });
  const opener = within(reviewer).getByRole("button", { name: "Expand Mate step" });
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Mate" });
  expect(dialog.closest(".playbook-board")).toBeNull();
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(inline.closest("[inert]")).toBeTruthy();
  const fields = within(dialog);
  expect(fields.getByLabelText("Work in")).toBeTruthy();
  expect(fields.getByLabelText("Next step").textContent).toContain("Output");
  const detail = fields.getByDisplayValue("Check all citations");
  fireEvent.change(detail, { target: { value: "Check all citations and links" } });
  fireEvent.keyDown(detail, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(inline.closest("[inert]")).toBeNull();
  expect(within(reviewer).getByDisplayValue("Check all citations and links")).toBe(inline);
  expect(within(researcher).queryByDisplayValue("Check all citations and links")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opener));
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[1]).toEqual(draft.steps[1]);
  expect(book.steps[2]).toEqual({ ...draft.steps[2], instructions: "Check all citations and links" });
});

it.each([false, true])("pairs expansion and collapse with the selected card, reduced motion %s", async reduced => {
  vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const transition = vi.fn((update: () => void) => ({ finished: Promise.resolve().then(update), skipTransition: vi.fn() }));
  const original = Object.getOwnPropertyDescriptor(document, "startViewTransition");
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: transition });
  try {
    book = createBook(newPlaybook(playbookTemplates()[3]));
    open(PLAYBOOKS_PATH + "/" + book.id);
    const card = await screen.findByRole("group", { name: /^Approval ·/ });
    const expand = within(card).getByRole("button", { name: "Expand Approval step" });
    await act(async () => { fireEvent.click(expand); });
    const dialog = screen.getByRole("dialog", { name: "Approval" });
    expect(dialog.style.viewTransitionName).toBe("playbook-step");
    expect(card.classList.contains("selected")).toBe(true);
    expect(transition).toHaveBeenCalledTimes(reduced ? 0 : 1);
    await act(async () => { fireEvent.click(within(dialog).getByLabelText("Close step settings")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(transition).toHaveBeenCalledTimes(reduced ? 0 : 2);
    expect(card.classList.contains("selected")).toBe(true);
    expect(save).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(document, "startViewTransition", original);
    else Reflect.deleteProperty(document, "startViewTransition");
  }
});

it("switches between Manual and Scheduled in the Entry without publishing the draft", async () => {
  book = createBook(newPlaybook(playbookTemplates()[4]));
  const original = book.steps[0];
  open(PLAYBOOKS_PATH + "/" + book.id);
  const entry = within(await screen.findByRole("group", { name: /^Entry ·/ }));
  expect(entry.queryByRole("switch")).toBeNull();
  expect(entry.queryByLabelText("Time")).toBeNull();
  fireEvent.click(button("Expand Entry step"));
  const dialog = within(await screen.findByRole("dialog", { name: "Entry" }));
  expect(dialog.getByRole("radio", { name: "Manual", checked: true })).toBeTruthy();
  expect(dialog.queryByLabelText("Start date")).toBeNull();
  expect(dialog.queryByRole("switch")).toBeNull();
  fireEvent.click(dialog.getByRole("radio", { name: "Scheduled" }));
  expect(dialog.getByLabelText("Start date")).toBeTruthy();
  expect(dialog.queryByText(/^Time zone/)).toBeNull();
  expect(dialog.queryByRole("button", { name: /^(Set|Clear) schedule$/ })).toBeNull();
  pick(dialog.getByLabelText("Repeat unit"), "month");
  enter("Start date", "31.01.2033");
  enter("Start date", "30.02.2033");
  expect(dialog.getByRole("alert").textContent).toContain("start date");
  fireEvent.click(dialog.getByLabelText("Close step settings"));
  expect(entry.getByText("Monthly on day 31 at 8:00 AM")).toBeTruthy();
  expect(button("Enable schedule")).toBeTruthy();
  fireEvent.click(button("Expand Entry step"));
  expect(await screen.findByDisplayValue("31.01.2033")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "Manual" }));
  expect(screen.queryByLabelText("Start date")).toBeNull();
  fireEvent.click(button("Close step settings"));
  expect(entry.getByText("Run manually")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Enable schedule" })).toBeNull();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[0]).toEqual(original);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
});

it("keeps the published schedule active until paused and still lets the manual Entry run", async () => {
  book = { ...createBook(newPlaybook(playbookTemplates()[0])), scheduledRevision: 1 };
  invoke.mockImplementation(async (channel, args) => {
    if (channel !== channels.setSchedule) return read(channel, args);
    book = { ...book, revision: book.revision + 1, scheduledRevision: null };
    return ok(book);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Entry step" }));
  fireEvent.click(screen.getByRole("radio", { name: "Manual" }));
  expect(screen.getByText(/The published version stays active/)).toBeTruthy();
  fireEvent.click(button("Close step settings"));
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  fireEvent.click(button("Pause schedule"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Pause schedule" })).toBeNull());
  expect(invoke).toHaveBeenCalledWith(channels.setSchedule, [{ id: book.id, revision: 2, enabled: false }]);
  expect(book.steps[0]).toMatchObject({ kind: "entry", timing: null });
  expect(screen.queryByRole("button", { name: "Enable schedule" })).toBeNull();
  fireEvent.click(button("Run"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ id: book.id, revision: 3 })]));
});

it("keeps webhook credentials off the canvas and out of drafts and only tests via the relay", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  const target = { playbookId: book.id, entryId: book.steps[0].id };
  const webhook = { registered: true, url: "https://hooks.example.test/hooks/pulse/demo", secret: "test-only-secret" };
  let registered = false;
  invoke.mockImplementation(async (channel, args) => {
    if (channel === channels.configureWebhook || channel === channels.webhookSettings) {
      expect(book.steps[0]).toMatchObject({ webhook: true });
      if (channel === channels.configureWebhook) registered = !!args?.[1];
      return ok({ available: true, webhook: registered ? webhook : null, lastDelivery: null, canSendTest: registered });
    }
    if (channel === channels.sendWebhookTest) return ok({ deliveryId: "delivery" });
    return read(channel, args);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Entry step" }));
  fireEvent.click(screen.getByRole("radio", { name: "Webhook" }));
  expect(screen.queryByLabelText("Start date")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Add webhook" }, { timeout: 2500 }));
  expect(await screen.findByDisplayValue(webhook.url)).toBeTruthy();
  expect(screen.getByLabelText("Webhook secret").getAttribute("type")).toBe("password");
  expect(invoke).toHaveBeenCalledWith(channels.configureWebhook, [target, true]);
  fireEvent.click(button("Send test event"));
  await screen.findByText("Test event accepted by the relay.");
  expect(invoke).toHaveBeenCalledWith(channels.sendWebhookTest, [target]);
  fireEvent.click(button("Done"));
  expect(screen.queryByLabelText("Webhook URL")).toBeNull();
  expect(screen.queryByLabelText("Webhook secret")).toBeNull();
  expect(screen.getByRole("group", { name: "Entry · Webhook" })).toBeTruthy();
  expect(button("Enable webhook")).toBeTruthy();
  expect(book.steps[0]).not.toHaveProperty("timing");
  expect(JSON.stringify(store.getState())).not.toContain(webhook.secret);
  expect(JSON.stringify(save.mock.calls)).not.toContain(webhook.secret);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
});

it.each(["Manual", "Scheduled"])("confirms replacing a live webhook with %s and keeps the published version separate", async mode => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const { id, links, x, y } = draft.steps[0];
  draft.steps[0] = { id, links, x, y, kind: "entry", webhook: true };
  book = { ...createBook(draft), scheduledRevision: 1, webhookEntryIds: [id], liveWebhookEntryIds: [id] };
  invoke.mockImplementation(async (channel, args) => channel === channels.webhookSettings
    ? ok({ available: true, webhook: { registered: true, url: "https://hooks.example.test/demo", secret: "secret" } })
    : read(channel, args));
  open(PLAYBOOKS_PATH + "/" + book.id);
  expect(await screen.findByText("Listening for events")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.webhookSettings, expect.anything());
  fireEvent.click(button("Expand Entry step"));
  expect(await screen.findByLabelText("Webhook URL")).toBeTruthy();
  expect(screen.queryByLabelText("Remove webhook")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: mode }));
  expect(screen.getByText(/The current URL stays active/)).toBeTruthy();
  fireEvent.click(button("Cancel"));
  expect(await screen.findByLabelText("Webhook URL")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "Webhook", checked: true })).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: mode }));
  fireEvent.click(button("Replace webhook"));
  expect(screen.getByRole("radio", { name: mode, checked: true })).toBeTruthy();
  expect(!!screen.queryByLabelText("Start date")).toBe(mode === "Scheduled");
  fireEvent.click(button("Close step settings"));
  expect(!!screen.queryByRole("button", { name: "Update schedule" })).toBe(mode === "Scheduled");
  expect(button("Pause triggers")).toBeTruthy();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps[0]).toMatchObject({ id, links, x, y, timing: mode === "Scheduled" ? { frequency: "daily" } : null });
  expect(book.steps[0]).not.toHaveProperty("webhook");
  expect(invoke).not.toHaveBeenCalledWith(channels.configureWebhook, expect.anything());
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
});

it("tests a Prompt in one click without asking for a previous result", async () => {
  book = createBook(newPlaybook(playbookTemplates()[3]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Prompt step" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Prompt" }));
  fireEvent.change(dialog.getByLabelText("Prompt text"), { target: { value: "New notes" } });
  fireEvent.click(button("Test step"));
  const log = within(await screen.findByRole("region", { name: "Run history" }));
  expect(log.getByText("New notes")).toBeTruthy();
  expect(log.queryByText("Input")).toBeNull();
  expect(log.getByRole("status").textContent).toBe("Completed");
  expect(log.queryByText(/Version \d+/)).toBeNull();
  fireEvent.click(log.getByLabelText("Choose run"));
  const option = screen.getByRole("option", { name: /Step test/ });
  expect(option.textContent).toContain("Completed");
  expect(option.textContent).not.toContain("Version");
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({
    revision: 2, test: { stepId: book.steps[0].id, input: "" },
  })]);
});

it("shows a failed pre-test save in the dialog and retries the same draft", async () => {
  book = createBook(newPlaybook(playbookTemplates()[3]));
  save.mockResolvedValueOnce({ success: false, error: "Could not save this change" });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Prompt step" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Prompt" }));
  fireEvent.change(dialog.getByLabelText("Prompt text"), { target: { value: "Keep this text" } });
  fireEvent.click(dialog.getByText("Test step"));
  expect(dialog.queryByLabelText("Sample input")).toBeNull();
  expect((await dialog.findByRole("alert")).textContent).toContain("Could not save this change");
  expect(toastStore.getSnapshot()).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
  fireEvent.click(dialog.getByText("Retry save"));
  await waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
  expect(book.steps[0]).toMatchObject({ text: "Keep this text" });
  fireEvent.click(dialog.getByLabelText("Close step settings"));
  expect(screen.getByDisplayValue("Keep this text")).toBeTruthy();
});

it("removes an expanded step and reconnects the adjacent cards", async () => {
  book = createBook(newPlaybook(playbookTemplates()[1]));
  const [entry, mate, , output] = book.steps;
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Approval step" }));
  fireEvent.click(button("Remove step"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Approval question")).toBeNull();
  fireEvent.click(screen.getByRole("group", { name: /^Mate ·/ }));
  expect(screen.queryByRole("dialog")).toBeNull();
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(book.steps).toEqual([entry, { ...mate, links: link(output.id) }, output]);
});

it("switches between select and pan without intercepting text edits", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  const mate = screen.getByRole("group", { name: /^Mate ·/ });
  fireEvent.keyDown(canvas, { key: "h" });
  expect(button("Pan").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(mate);
  expect(screen.getByLabelText("Instructions").closest("[inert]")).toBeTruthy();
  fireEvent.keyDown(canvas, { key: "v" });
  expect(button("Select").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(mate);
  const input = screen.getByLabelText("Instructions");
  expect(input.closest("[inert]")).toBeNull();
  expect(input.closest(".nodrag.nopan.nowheel")).toBeTruthy();
  fireEvent.keyDown(input, { key: "h" });
  fireEvent.keyDown(input, { key: "Backspace" });
  fireEvent.keyDown(input, { key: "Delete" });
  fireEvent.keyDown(input, { key: "ArrowRight" });
  expect(button("Pan").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByLabelText("Instructions")).toBe(input);
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(mate);
  expect(screen.getByLabelText("Instructions")).toBe(input);
  expect(save).not.toHaveBeenCalled();
});

it("keeps the title and close button in the header and floats run controls over the canvas", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const latest = { id: "last", playbookId: "weekly", revision: 1, source: "manual" as const,
    status: "completed" as const, startedAt: 1, finishedAt: 2 };
  book = { ...createBook(draft), latest, history: [latest] };
  run = { ...latest, pageId: null, attempts: [], snapshot: { ...draft, revision: 1 } };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const name = await screen.findByLabelText("Playbook name");
  const header = name.closest<HTMLElement>("[data-shell-header]")!;
  expect(header.contains(button("Playbook actions"))).toBe(true);
  expect(header.contains(button("Close " + draft.title))).toBe(true);
  const canvasControls = () => within(screen.getByRole("region", { name: "Playbook canvas" }))
    .getByRole("group", { name: "Run controls" });
  const controls = canvasControls();
  expect(controls.closest(".react-flow__viewport")).toBeNull();
  expect(controls.closest("[data-main-content-surface]")).toBeTruthy();
  expect(header.contains(controls)).toBe(false);
  for (const action of ["Enable schedule", "History", "Run"]) {
    expect(controls.contains(button(action))).toBe(true);
  }
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(screen.queryByRole("button", { name: "All playbooks" })).toBeNull();
  expect(document.querySelector("[data-assistant-header-track]")).toBeNull();
  expect(screen.queryByText("Saved")).toBeNull();
  expect(screen.queryByText(/Last (test|run)/)).toBeNull();
  fireEvent.click(button("History"));
  await screen.findByRole("region", { name: "Run history" });
  expect(within(header).getByRole("heading", { name: draft.title })).toBeTruthy();
  expect(header.contains(button("Close " + draft.title))).toBe(true);
  expect(canvasControls().contains(button("Edit playbook"))).toBe(true);
  expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  expect(screen.queryByLabelText("Playbook name")).toBeNull();
  fireEvent.click(button("Edit playbook"));
  await expectPlaybookName(draft.title);
  expect(screen.getAllByRole("region", { name: "Playbook canvas" })).toHaveLength(1);
  showLibrary();
  await screen.findByText("Your playbooks");
  expect(screen.queryByRole("button", { name: "Back to canvas" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Playbook actions" })).toBeNull();
});

it("renames inline and lets Escape cancel the name without dismissing the selected card", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  fireEvent.click(menuItem("Rename"));
  const title = screen.getByLabelText("Playbook name") as HTMLInputElement;
  expect(document.activeElement).toBe(title);
  expect([title.selectionStart, title.selectionEnd]).toEqual([0, book.title.length]);
  enter("Playbook name", "Cancel this");
  fireEvent.keyDown(title, { key: "Escape" });
  expect(title.value).toBe(book.title);
  expect(screen.getByLabelText("Instructions")).toBeTruthy();
  fireEvent.click(menuItem("Rename"));
  enter("Playbook name", "New brief");
  fireEvent.keyDown(title, { key: "Enter" });
  fireEvent.click(menuItem("All playbooks"));
  const saved = await screen.findByRole("region", { name: "Saved playbooks" });
  expect(await within(saved).findByText("New brief")).toBeTruthy();
});

it("duplicates the latest edit as a new draft without publishing its schedule", async () => {
  book = { ...createBook(newPlaybook(playbookTemplates()[0])), scheduledRevision: 1, nextRunAt: 123456 };
  const original = book;
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  enter("Instructions", "Latest draft");
  fireEvent.click(menuItem("Duplicate"));
  await screen.findByDisplayValue("Morning brief (copy)");
  expect(save).toHaveBeenCalledTimes(1);
  expect(book.id).not.toBe(original.id);
  const [entry, mate, output] = book.steps;
  expect(entry).toMatchObject({ links: link(mate.id), timing: { frequency: "daily" } });
  expect(mate).toMatchObject({ instructions: "Latest draft", links: link(output.id) });
  expect(invoke).toHaveBeenCalledWith(channels.create, [{ title: book.title, steps: book.steps }]);
  expect(invoke).not.toHaveBeenCalledWith(channels.setSchedule, expect.anything());
  expect(button("Enable schedule")).toBeTruthy();
});

it("keeps the draft open when saving before Duplicate fails", async () => {
  save.mockResolvedValueOnce({ success: false, error: "Changed in another window" });
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByLabelText("Playbook name");
  enter("Playbook name", "Keep this edit");
  fireEvent.click(menuItem("Duplicate"));
  await screen.findByText("Changed in another window");
  expect(screen.getByDisplayValue("Keep this edit")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.create, expect.anything());
  fireEvent.click(button("Discard local changes"));
});

it("toggles the grid locally and starts a blank playbook from the menu", async () => {
  book = createBook(newPlaybook(playbookTemplates()[1]));
  open(PLAYBOOKS_PATH + "/" + book.id);
  const trigger = await screen.findByRole("button", { name: "Playbook actions" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const grid = screen.getByRole("menuitemcheckbox", { name: "Show grid" });
  expect(grid.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(grid);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector(".react-flow__background")).toBeNull();
  fireEvent.click(menuItem("New playbook"));
  await screen.findByDisplayValue("Untitled playbook");
  expect(book.steps).toHaveLength(0);
  expect(save).not.toHaveBeenCalled();
});

it("asks before removing a playbook and preserves it on cancel", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByLabelText("Playbook name");
  fireEvent.click(menuItem("Remove"));
  const dialog = within(await screen.findByRole("dialog", {
    name: "Remove playbook?",
    description: `This removes “${book.title}”, its triggers and run history. Chats and Atlas pages will stay available.`,
  }));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(invoke).not.toHaveBeenCalledWith(channels.delete, expect.anything());
  fireEvent.click(menuItem("Remove"));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await screen.findByText("Your playbooks");
  expect(sessionTitles()).toEqual([]);
  expect(invoke).toHaveBeenCalledWith(channels.delete, [{ id: "weekly", revision: 1 }]);
});

it("disables removal during a run and copies a historical version independently of the live draft", async () => {
  const original = newPlaybook(playbookTemplates()[1]);
  const latest = { id: "in-progress", playbookId: book.id, revision: 1, source: "manual" as const,
    status: "running" as const, startedAt: 1, finishedAt: null };
  book = { ...book, revision: 2, title: "Updated draft", latest, history: [latest] };
  run = { ...latest, snapshot: { ...original, revision: 1 }, attempts: [], pageId: null };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const trigger = await screen.findByRole("button", { name: "Playbook actions" });
  const remove = menuItem("Remove");
  expect(remove.hasAttribute("disabled")).toBe(true);
  fireEvent.click(remove);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(button("History"));
  await screen.findByRole("region", { name: "Run history" });
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Redo" })).toBeNull();
  const historyCard = document.querySelector(".react-flow__node")!;
  expect(fireEvent.contextMenu(historyCard)).toBe(true);
  expect(screen.queryByRole("menu", { name: "Item actions" })).toBeNull();
  expect(fireEvent.keyDown(historyCard, { key: "d", metaKey: true })).toBe(true);
  const duplicate = menuItem("Duplicate version");
  expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
  fireEvent.click(duplicate);
  await screen.findByDisplayValue("Weekly report (copy)");
  expect(book.steps.map(step => step.kind)).toEqual(original.steps.map(step => step.kind));
  expect(book.history).toEqual([]);
  expect(invoke).not.toHaveBeenCalledWith(channels.delete, expect.anything());
});

it("saves a just-edited step before running and keeps the draft visible on validation errors", async () => {
  open();
  fireEvent.click(await screen.findByText("New playbook"));
  await screen.findByRole("button", { name: "All steps" });
  addFromMenu(/^Prompt/);
  enter("Prompt text", "Updated prompt");
  fireEvent.click(screen.getByRole("group", { name: /^Prompt ·/ }));
  fireEvent.click(button("Add Mate"));
  fireEvent.click(button("Add Approval"));
  enter("Playbook name", "Release summary");
  fireEvent.click(button("Run"));
  expect((await screen.findByRole("alert")).textContent).toContain("Finish the playbook");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    revision: 1, title: "Release summary", steps: [expect.objectContaining({ text: "Updated prompt" }),
      expect.objectContaining({ kind: "mate" }), expect.objectContaining({ kind: "approval" })],
  }));
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ revision: 2, id: book.id })]);
  expect(screen.getByDisplayValue("Updated prompt")).toBeTruthy();
});

it("serializes saves during editing and flushes the last change before leaving", async () => {
  let release!: () => void;
  save.mockImplementationOnce(input => new Promise(resolve => {
    release = () => {
      book = { ...book, ...input, revision: input.revision + 1 };
      resolve(ok(book));
    };
  }));
  open(PLAYBOOKS_PATH + "/" + book.id);
  await screen.findByLabelText("Playbook name");
  enter("Playbook name", "First edit");
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  enter("Playbook name", "Final edit");
  showLibrary();
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(await screen.findByText("Your playbooks")).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Final edit", revision: 2 }));
  expect(await within(screen.getByRole("region", { name: "Saved playbooks" })).findByText("Final edit")).toBeTruthy();
});

it("keeps failed saves recoverable and never executes the old version", async () => {
  book = createBook(newPlaybook(playbookTemplates()[0]));
  save.mockResolvedValueOnce({ success: false, error: "Changed in another window" });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Mate ·/ }));
  await screen.findByLabelText("Instructions");
  enter("Instructions", "Unsaved instructions");
  fireEvent.click(button("Run"));
  expect(await screen.findByText("Changed in another window")).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
  expect(screen.getByDisplayValue("Unsaved instructions")).toBeTruthy();
  fireEvent.click(button("Discard local changes"));
  expect(screen.queryByDisplayValue("Unsaved instructions")).toBeNull();
});

it.each(["library", "earlier step", "sources"])("opens the notified run's output from the %s", async from => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const summary = { id: "morning", playbookId: book.id, source: "manual" as const, revision: 1,
    status: "completed" as const, startedAt: 1, finishedAt: 4 };
  const latest = { ...summary, id: "another-run", startedAt: 5, finishedAt: 8 };
  book = { ...createBook(draft), latest, history: [latest, summary] };
  const completed = { attempt: 1, status: "completed" as const, result: "The full report", error: null,
    assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 4 };
  run = { ...summary, pageId: null, snapshot: { ...draft, revision: 1 }, attempts: [
    { ...completed, id: "mate", stepId: draft.steps[1].id, input: "", evidence: ["Source"] },
    { ...completed, id: "output", stepId: draft.steps[2].id, input: completed.result, evidence: [] },
  ] };
  const notify = openWithNotifications(from === "library" ? PLAYBOOKS_PATH : PLAYBOOKS_PATH + "/" + book.id + "?history=morning");
  if (from === "library") await screen.findByRole("region", { name: "Saved playbooks" });
  else {
    const history = within(await screen.findByRole("region", { name: "Run history" }));
    if (from === "earlier step") fireEvent.click(history.getByRole("button", { name: "Mate · Completed" }));
    else fireEvent.click(history.getByRole("tab", { name: "Sources (1)" }));
  }
  notify({ playbookId: book.id, runId: summary.id, notice: { kind: "result", title: "Morning brief" } });
  const action = button("View result");
  expect(action.closest('[role="status"]')?.textContent).toBe("Morning briefView result");
  fireEvent.click(action);
  const history = within(await screen.findByRole("region", { name: "Run history" }));
  expect(invoke).toHaveBeenCalledWith(channels.getRun, [summary.id]);
  expect(history.getByRole("button", { name: "Output · Completed", pressed: true })).toBeTruthy();
  expect(history.getByRole("tab", { name: "Result", selected: true })).toBeTruthy();
  expect(history.getByText("The full report")).toBeTruthy();
});

it("keeps the question and run action for approval notices", async () => {
  const notify = openWithNotifications(PLAYBOOKS_PATH);
  await screen.findByRole("region", { name: "Saved playbooks" });
  notify({ playbookId: book.id, runId: "pending", notice: { kind: "run", title: "Morning brief", body: "Publish this?" } });
  expect(screen.getByText("Morning brief · Publish this?")).toBeTruthy();
  expect(button("View run")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "View result" })).toBeNull();
});

it("badges completed and rejected steps on the canvas and leaves unrun steps unmarked", async () => {
  const draft = newPlaybook(playbookTemplates()[1]);
  const latest = { id: "rejected-run", playbookId: book.id, source: "manual" as const,
    revision: 1, status: "rejected" as const, startedAt: 1, finishedAt: 6 };
  const completed = { attempt: 1, status: "completed" as const, input: "", result: "Weekly report", evidence: [],
    error: null, assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 2 };
  run = { ...latest, pageId: null, snapshot: { ...draft, revision: 1 }, attempts: [
    { ...completed, id: "entry", stepId: draft.steps[0].id },
    { ...completed, id: "work", stepId: draft.steps[1].id },
    { ...completed, id: "decision", stepId: draft.steps[2].id, status: "rejected", input: completed.result, result: null },
  ] };
  book = { ...createBook(draft), latest, history: [latest] };
  open(PLAYBOOKS_PATH + "/" + book.id);
  const decision = within(await screen.findByRole("group", { name: /^Approval ·/ }));
  expect((await decision.findByText("Rejected")).dataset.statusTone).toBe("danger");
  const mate = within(screen.getByRole("group", { name: /^Mate ·/ }));
  expect(mate.getByText("Completed").dataset.statusTone).toBe("success");
  expect(screen.getByRole("group", { name: /^Output ·/ }).querySelector("[data-status-tone]")).toBeNull();
});

it.each([null, "project"])("opens the chat from Run history with workspace %s", async workspaceId => {
  const step = { id: "direct", kind: "run" as const, model: "test-model", providerId: "codex", workspaceId,
    instructions: "Review", x: 0, y: 0, links: [] };
  const latest = { id: "history", playbookId: book.id, source: "test" as const,
    revision: 1, status: "completed" as const, startedAt: 1, finishedAt: 2 };
  run = { ...latest, pageId: null, snapshot: { title: book.title, steps: [step], revision: 1 }, attempts: [{
    id: "chat", stepId: step.id, attempt: 1, status: "completed", input: "", result: "Ready", evidence: [],
    error: null, assignmentId: null, workerRunId: "chat", startedAt: 1, finishedAt: 2,
  }] };
  book = { ...book, latest, history: [latest] };
  open(PLAYBOOKS_PATH + "/" + book.id + "?history=" + latest.id);
  fireEvent.click(await screen.findByRole("button", { name: "Open run" }));
  expect(await screen.findByText(workspaceId ? "Workspace conversation" : "Work conversation")).toBeTruthy();
  expect(store.getState().workspace.pendingRunId).toBe("chat");
});

it("shows the final report first and lets history follow the selected step without editing the draft", async () => {
  const draft = newPlaybook(playbookTemplates()[1]);
  const [entry, mate, approval, output] = draft.steps;
  draft.steps.push({ id: "info", links: link(mate.id), kind: "prompt", text: "Use primary sources", x: 0, y: 250 });
  const report = "1. **Release** [Notes](https://example.com/releases/weekly)";
  const latest = { id: "weekly-run", playbookId: book.id, source: "webhook" as const,
    revision: 1, status: "completed" as const, startedAt: 1, finishedAt: 72001 };
  const completed = { attempt: 1, status: "completed" as const, input: report, result: report, evidence: [],
    error: null, assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 2 };
  run = { ...latest, pageId: "notes", snapshot: { ...draft, revision: 1 }, attempts: [
    { ...completed, id: "event", stepId: entry.id, input: "Weekly changes", result: "Weekly changes" },
    { ...completed, id: "work", stepId: mate.id, input: "Weekly changes", evidence: ["https://example.com/releases"] },
    { ...completed, id: "approved", stepId: approval.id },
    { ...completed, id: "delivered", stepId: output.id },
  ] };
  book = { ...book, latest, history: [latest] };
  open(PLAYBOOKS_PATH + "/" + book.id + "?history=" + latest.id);
  const history = await screen.findByRole("region", { name: "Run history" });
  const log = within(history);
  expect(within(screen.getByRole("group", { name: /^Approval ·/ })).getByText("Approved").dataset.statusTone).toBe("success");
  expect(history.querySelector("details, summary")).toBeNull();
  expect(log.getByText("1m 12s")).toBeTruthy();
  expect(log.getByRole("button", { name: "Output · Completed", pressed: true })).toBeTruthy();
  expect(log.getByRole("link", { name: "Notes" }).getAttribute("href")).toBe("https://example.com/releases/weekly");
  expect(log.getByRole("tabpanel").querySelector("ol strong")?.textContent).toBe("Release");
  expect(log.queryByRole("tab", { name: "Input" })).toBeNull();
  fireEvent.click(log.getByRole("tab", { name: "Sources (1)" }));
  expect(log.getByRole("link").getAttribute("href")).toBe("https://example.com/releases");
  fireEvent.click(log.getByRole("button", { name: "Mate · Completed" }));
  expect(screen.getByRole("group", { name: /^Mate ·/ }).classList.contains("selected")).toBe(true);
  expect(log.getByRole("tab", { name: "Result", selected: true })).toBeTruthy();
  fireEvent.click(log.getByRole("tab", { name: "Input" }));
  expect(log.getByText("Weekly changes")).toBeTruthy();
  fireEvent.click(log.getByRole("tab", { name: "Prompts" }));
  expect(log.getByText("Use primary sources")).toBeTruthy();
  fireEvent.click(screen.getByRole("group", { name: /^Approval ·/ }));
  expect(log.getByRole("button", { name: "Approval · Approved", pressed: true })).toBeTruthy();
  expect(log.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(log.getByRole("button", { name: "Open Atlas page" })).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});

it("only offers a canvas retry for an unsuccessful delivery and sends its specific attempt", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const task = draft.steps[1];
  task.links = [...task.links, ...link("page")];
  draft.steps.push({ id: "page", kind: "output", title: "Atlas copy", destination: "atlas", links: [], x: 750, y: 220 });
  const latest = { id: "partial", playbookId: book.id, source: "manual" as const,
    revision: 1, status: "partial" as const, startedAt: 1, finishedAt: 5 };
  const values = { input: "Report", attempt: 1, evidence: [], assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 5 };
  run = { ...latest, pageId: null, snapshot: { ...draft, revision: 1 }, attempts: [
    { ...values, stepId: draft.steps[2].id, id: "sent", status: "completed", result: "Report", error: null },
    { ...values, stepId: "page", id: "retry-page", status: "failed", result: null, error: "Could not save" },
  ] };
  book = { ...book, latest, history: [latest] };
  open(PLAYBOOKS_PATH + "/" + book.id + "?history=partial");
  const canvas = within(await screen.findByRole("region", { name: "Playbook canvas" }));
  fireEvent.click(await canvas.findByRole("button", { name: "Retry Atlas copy" }));
  expect(canvas.queryByRole("button", { name: "Retry Morning brief" })).toBeNull();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith(channels.retry, [{ runId: "partial", attemptId: "retry-page" }]));
});

it("can inspect an earlier failure but retries only the latest attempt", async () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const latest = { id: "retry-run", playbookId: book.id, source: "manual" as const,
    revision: 1, status: "failed" as const, startedAt: 1, finishedAt: 5 };
  const failed = { stepId: draft.steps[1].id, status: "failed" as const, input: "", result: null, evidence: [],
    assignmentId: null, workerRunId: null, startedAt: 1, finishedAt: 2 };
  run = { ...latest, pageId: null, snapshot: { ...draft, revision: 1 }, attempts: [
    { ...failed, id: "first", attempt: 1, error: "First attempt failed" },
    { ...failed, id: "second", attempt: 2, error: "Second attempt failed", startedAt: 3, finishedAt: 5 },
  ] };
  book = { ...book, latest, history: [latest] };
  open(PLAYBOOKS_PATH + "/" + book.id + "?history=" + latest.id);
  const log = within(await screen.findByRole("region", { name: "Run history" }));
  expect(log.getByText("Second attempt failed")).toBeTruthy();
  fireEvent.click(log.getByRole("button", { name: "Mate · Failed" }));
  expect(log.getByText("First attempt failed")).toBeTruthy();
  fireEvent.click(button("Retry failed step"));
  expect(invoke).toHaveBeenCalledWith(channels.retry, [{ runId: latest.id, attemptId: "second" }]);
  expect(log.getByRole("button", { name: "Mate · Try 2 · Failed", pressed: true })).toBeTruthy();
  await act(async () => {});
});

it.each(["Approve", "Reject"])("opens the original approval snapshot and sends %s for the matching attempt", async action => {
  const draft = newPlaybook(playbookTemplates()[1]);
  draft.steps.push({ id: "info", links: link(draft.steps[1].id), kind: "prompt", text: "Summarize results", x: 0, y: 250 });
  const question = draft.steps[2];
  const attempt = { id: "decision-1", stepId: question.id, attempt: 1, status: "waiting" as const,
    input: "Original weekly report", result: null, evidence: [], error: null, assignmentId: null, workerRunId: null,
    startedAt: 5, finishedAt: null };
  const latest = { id: "pending-run", playbookId: book.id, source: "schedule" as const, revision: 1,
    status: "waiting" as const, startedAt: 1, finishedAt: null };
  const previous = { ...attempt, id: "work", stepId: draft.steps[1].id, status: "completed" as const,
    input: "", result: attempt.input, finishedAt: 4 };
  run = { ...latest, pageId: null, attempts: [previous, attempt], snapshot: { ...draft, revision: 1 } };
  book = { ...book, title: "Renamed draft", revision: 2, latest, history: [latest] };
  const other = { ...createBook(newPlaybook()), id: "another", title: "Another playbook" };
  invoke.mockImplementation((channel, args) => channel === channels.getAll
    ? Promise.resolve(ok([other, book])) : read(channel, args));
  open();
  const saved = within(await screen.findByRole("region", { name: "Saved playbooks" }));
  await saved.findByText("Renamed draft");
  const rows = saved.getAllByRole("listitem");
  expect(rows[0].textContent).toContain("Renamed draft");
  fireEvent.click(within(rows[0]).getByRole("button", { name: /^Renamed draft/ }));
  const review = await screen.findByRole("region", { name: "Review result" });
  expect(review.textContent).toContain("Original weekly report");
  expect(review.textContent).toContain("Atlas page");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Weekly report");
  fireEvent.click(button("Mate · Completed"));
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  fireEvent.click(button("Review result"));
  expect(screen.getByRole("region", { name: "Review result" }).textContent).toContain("Original weekly report");
  expect(button("Reject").classList.contains("bg-danger-button")).toBe(true);
  enter("Rejection reason", "Check the sources");
  fireEvent.click(button(action));
  expect(invoke).toHaveBeenCalledWith(channels.decide, [{
    runId: latest.id, attemptId: attempt.id, approved: action === "Approve",
    ...(action === "Reject" && { note: "Check the sources" }),
  }]);
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
  await act(async () => {});
});

it("keeps a space between words typed across an autosave", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const title = await screen.findByLabelText("Playbook name");
  fireEvent.focus(title);
  enter("Playbook name", "Week ");
  await waitFor(() => expect(book.title).toBe("Week"));
  expect((title as HTMLInputElement).value).toBe("Week ");
  enter("Playbook name", "Week one");
  fireEvent.blur(title);
  showLibrary();
  const saved = await screen.findByRole("region", { name: "Saved playbooks" });
  expect(await within(saved).findByText("Week one")).toBeTruthy();
});

it("previews an output as a single-step test and opens read-only history", async () => {
  const output = { id: "page", kind: "output", x: 0, y: 0, links: link(null), destination: "atlas", title: "Summary" } as const;
  book = createBook({ title: "Draft report", steps: [output] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Expand Output step" }));
  fireEvent.click(await screen.findByRole("button", { name: "Preview output" }));
  expect(button("Preview result").hasAttribute("disabled")).toBe(true);
  enter("Sample input", "Example summary");
  fireEvent.click(button("Preview result"));
  const log = within(await screen.findByRole("region", { name: "Run history" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByLabelText("Output title")).toBeNull();
  expect(screen.queryByLabelText("Expand Output step")).toBeNull();
  expect(screen.queryByRole("toolbar", { name: "Playbook tools" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Arrange steps" })).toBeNull();
  expect(button("Fit to view")).toBeTruthy();
  expect(log.getByText("Output preview only. No delivery was made.")).toBeTruthy();
  expect(log.getByText("Example summary")).toBeTruthy();
  expect(screen.queryByLabelText("Playbook name")).toBeNull();
  expect(log.queryByText("Open Atlas page")).toBeNull();
  fireEvent.click(button("Playbook actions"));
  expect(screen.queryByRole("menuitem", { name: /Duplicate/ })).toBeNull();
  fireEvent.click(button("Playbook actions"));
  expect(invoke).toHaveBeenCalledWith(channels.runNow, [expect.objectContaining({ test: { stepId: "page", input: "Example summary" } })]);
  fireEvent.click(button("Edit playbook"));
  expect(await screen.findByLabelText("Playbook name")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("asks once for a shared model, permits rule-only decisions and previews both exits locally", async () => {
  let config = {};
  invoke.mockImplementation(async (channel, args) => {
    if (channel === CHANNELS.appSettings.get) return ok(config);
    if (channel === CHANNELS.appSettings.update) { config = args![0] as object; return ok(config); }
    return read(channel, args);
  });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Condition" }));
  const modelDialog = within(await screen.findByRole("dialog", { name: "Agent Condition model" }));
  fireEvent.click(modelDialog.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(config).toEqual({ playbookCondition: {providerId: "", model: ""} });
  fireEvent.click(button("Expand Condition step"));
  const dialog = within(await screen.findByRole("dialog"));
  enter("Field", "data.priority");
  enter("Value", "high");
  fireEvent.click(dialog.getByRole("button", {name: "Test step"}));
  enter("Sample input", '{"data":{"priority":"high"}}');
  expect(dialog.getByText(/Preview · Yes/)).toBeTruthy();
  enter("Sample input", '{"data":{"priority":"normal"}}');
  expect(dialog.getByText(/Preview · No/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(channels.runNow, expect.anything());
  fireEvent.click(button("Close step settings"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(button("Add Condition"));
  fireEvent.click(await screen.findByRole("button", {name: "No"}));
  await waitFor(() => expect(screen.getAllByRole("button", {name: "Expand Condition step"})).toHaveLength(2));
  expect(screen.queryByText("Not now")).toBeNull();
});

it("discards unconfirmed Parallel choices and can create two Runs from All steps", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  const canvas = await screen.findByRole("region", { name: "Playbook canvas" });
  fireEvent.click(button("Add Parallel"));
  fireEvent.click(branchChoice(1, "Run"));
  fireEvent.click(button("Cancel"));
  expect(canvas.querySelectorAll(".react-flow__node")).toHaveLength(0);
  expect(editHistory()).toBeNull();
  expect(save).not.toHaveBeenCalled();

  addFromMenu(/^Parallel/);
  for (const branch of [1, 2]) {
    expect(branchChoice(branch, "Mate").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(branchChoice(branch, "Run"));
  }
  confirmParallel();
  await waitFor(() => expect(book.steps.map(step => step.kind)).toEqual(["parallel", "run", "run", "merge"]));
});

it("connects a Parallel with independent Run and Mate choices to the selected exit and Merge", async () => {
  book = createBook({ title: "Review", steps: [{ id: "decision", kind: "approval", question: "Ready?", links: [], x: 0, y: 0 }] });
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("group", { name: /^Approval ·/ }));
  fireEvent.click(button("Add Parallel"));
  fireEvent.click(button("Reject"));
  fireEvent.click(branchChoice(1, "Run"));
  confirmParallel();
  await waitFor(() => expect(book.steps).toHaveLength(5));
  const [approval, fork, first, second, merge] = book.steps;
  if (fork.kind !== "parallel") throw new Error("Missing Parallel");
  expect(approval.links).toEqual(link(fork.id, "reject"));
  expect(fork.links).toEqual([...link(first.id, fork.branches[0]), ...link(second.id, fork.branches[1])]);
  expect(first).toMatchObject({ kind: "run", providerId: null, model: null, links: link(merge.id) });
  expect(second).toMatchObject({ kind: "mate", assistantId: null, links: link(merge.id) });
  expect(merge).toMatchObject({ id: fork.mergeId, kind: "merge" });
});

it("creates paired branches, keeps Retry under Merge and defaults to waiting for all", async () => {
  open(PLAYBOOKS_PATH + "/" + book.id);
  fireEvent.click(await screen.findByRole("button", { name: "Add Parallel" }));
  confirmParallel();
  const lanes = screen.getAllByRole("button", {name: "Expand Mate step"});
  expect(lanes).toHaveLength(2);
  fireEvent.click(lanes[0]);
  const details = within(await screen.findByRole("dialog"));
  expect(details.getByText(/Merge manages retries/)).toBeTruthy();
  expect(details.queryByLabelText("Fallback")).toBeNull();
  fireEvent.click(button("Close step settings"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(button("Expand Merge step"));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Wait for all branches.")).toBeTruthy();
  fireEvent.click(dialog.getByLabelText("Continue early"));
  expect(dialog.queryByText("Wait for all branches.")).toBeNull();
  expect(dialog.getByText("Continue as soon as one branch succeeds.")).toBeTruthy();
  expect(dialog.getByLabelText("Successful results needed").textContent).toContain("First successful result");
  pick(dialog.getByLabelText("Successful results needed"), "2");
  expect(dialog.getByText("Continue as soon as 2 branches succeed.")).toBeTruthy();
  fireEvent.click(dialog.getByLabelText("Continue early"));
  expect(dialog.getByText("Wait for all branches.")).toBeTruthy();
  expect(dialog.queryByLabelText("Successful results needed")).toBeNull();
  pick(dialog.getByLabelText("On failure"), "Retry failed tasks");
  expect(dialog.getByText(/after 5 and 15 seconds/)).toBeTruthy();
});

it.each(["Mate", "Prompt"])("hides variable insertion in %s while preserving saved references", async card => {
  const draft = newPlaybook(playbookTemplates()[2]);
  const [prompt, source, reviewer] = draft.steps;
  if (prompt.kind !== "prompt" || reviewer.kind !== "mate") throw new Error("Expected a Prompt and a reviewer");
  const reference = `{{${source.id}.result}}`;
  if (card === "Mate") reviewer.instructions = reference;
  else {
    prompt.links = link(reviewer.id);
    prompt.text = reference;
  }
  book = createBook(draft);
  open(PLAYBOOKS_PATH + "/" + book.id);
  const buttons = await screen.findAllByRole("button", { name: `Expand ${card} step` });
  fireEvent.click(buttons.at(-1)!);
  const dialog = within(await screen.findByRole("dialog"));
  const field = dialog.getByLabelText(card === "Mate" ? "Instructions" : "Prompt text") as HTMLTextAreaElement;
  expect(field.value).toBe("@Mate.result");
  expect(dialog.queryByText(/Insert variable/)).toBeNull();
  fireEvent.change(field, { target: { value: field.value + " @" } });
  expect(field.value).toBe("@Mate.result @");
  expect(dialog.queryByRole("button", { name: /Mate (result|sources)/ })).toBeNull();
  fireEvent.click(button("Close step settings"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  showLibrary();
  await screen.findByText("Your playbooks");
  if (card === "Mate") expect(book.steps[2]).toMatchObject({ instructions: reference + " @" });
  else expect(book.steps[0]).toMatchObject({ text: reference + " @" });
});

it("keeps one result notification and adds the Atlas shortcut to it on retry", async () => {
  const notify = openWithNotifications(PLAYBOOKS_PATH);
  await screen.findByRole("region", { name: "Saved playbooks" });
  const event = { playbookId: book.id, runId: "first", notice: { kind: "result" as const, stepId: "send", title: "Morning brief" } };
  notify(event);
  expect(button("View result")).toBeTruthy();
  expect(screen.queryByText("Open Atlas")).toBeNull();
  notify({ playbookId: book.id, runId: event.runId });
  notify({ ...event, notice: { ...event.notice, update: true, pageId: "report" } });
  expect(screen.getAllByText("View result")).toHaveLength(1);
  expect(button("Open Atlas")).toBeTruthy();
});
