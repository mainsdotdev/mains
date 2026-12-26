import { useCallback, useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Terminal } from "@xterm/xterm";
import { ShellHeader } from "@/components/layout/shell-header";
import { PaneChromeContext } from "@/components/layout/split/context";
import type { TerminalPane } from "@/components/layout/split/layout";
import { Button, Text, toast } from "@/components/ui";
import { Bash, Chat, Close, Search } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { useStopTerminalMutation } from "@/lib/redux/api/terminalApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { forgetTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel, matchesKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import type { ContextTerminalItem } from "../lib/composer-context";
import { TerminalFindBar } from "./terminal-find-bar";
import { XtermTerminal } from "./xterm-terminal";

export function WorkspaceTerminal({ pane, focused, onAddSelection }: {
  pane: TerminalPane;
  focused: boolean;
  onAddSelection: (item: ContextTerminalItem) => void;
}) {
  const chrome = useContext(PaneChromeContext);
  const dispatch = useAppDispatch();
  const backend = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const workspaceId = useAppSelector(state => state.workspace.activeWorkspaceId);
  const [stop, stopping] = useStopTerminalMutation();
  const [terminal, setTerminal] = useState<Terminal | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  const findShortcut = useKeyboardShortcutBinding("terminal.find");
  const addShortcut = useKeyboardShortcutBinding("terminal.addSelection");

  const handleTerminalChange = useCallback((instance: Terminal | null) => {
    setTerminal(instance);
    setFindOpen(false);
    setHasSelection(false);
  }, []);

  const syncSelection = useCallback(() => {
    setHasSelection(!!terminal?.getSelection().trim());
  }, [terminal]);

  useEffect(() => {
    const listener = terminal?.onSelectionChange(syncSelection);
    return () => listener?.dispose();
  }, [terminal, syncSelection]);

  function addSelection() {
    const text = terminal?.getSelection().replace(/\r\n?/g, "\n");
    if (!text?.trim()) return;
    onAddSelection({ kind: "terminal", id: crypto.randomUUID(), title: pane.title, text });
  }

  function openFind() {
    setFindOpen(true);
    findInput.current?.focus();
    findInput.current?.select();
  }

  function closeFind() {
    setFindOpen(false);
    terminal?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!terminal || event.defaultPrevented || event.nativeEvent.isComposing) return;
    let action;
    if (matchesKeyboardShortcut(event.nativeEvent, findShortcut)) action = openFind;
    else if (findOpen && event.key === "Escape") action = closeFind;
    else if (hasSelection && matchesKeyboardShortcut(event.nativeEvent, addShortcut)) action = addSelection;
    else return;
    // Capture before xterm can forward the chord to the PTY.
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  }

  // Minimize, reorder and navigation only detach the view. Explicit close
  // stops this exact shell. The catalog removes its pane after success.
  async function close() {
    if (!workspaceId || stopping.isLoading) return;
    try {
      await stop(pane).unwrap();
      dispatch(forgetTerminal({ key: terminalWorkspaceKey(backend, workspaceId), id: pane.id }));
    } catch (error) {
      toast.error(typeof error === "string" ? error : "Could not stop terminal.");
    }
  }

  return (
    <section aria-label={pane.title} onKeyDownCapture={onKeyDown}
      className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950">
      <ShellHeader divider actions={<>
        {hasSelection && <Button variant="secondary" className="mr-1 min-h-7 gap-1.5 px-2 text-xs"
          tooltip="Add selected output to chat" tooltipShortcut={keyboardShortcutLabel(addShortcut)} tooltipPosition="bottom-left"
          onMouseDown={event => event.preventDefault()} onClick={addSelection}>
          <Chat aria-hidden className="size-3.5" />Add to chat
        </Button>}
        <Button variant="icon" aria-label="Find in terminal" aria-expanded={findOpen} disabled={!terminal}
          tooltip="Find in terminal" tooltipShortcut={keyboardShortcutLabel(findShortcut)} tooltipPosition="bottom-left"
          onClick={findOpen ? closeFind : openFind}><Search className="size-3.5" /></Button>
        {chrome?.minimize}
        <Button variant="icon" aria-label={`Close ${pane.title}`} disabled={stopping.isLoading}
          tooltip="Close terminal and stop its processes" tooltipPosition="bottom-left" onClick={close}>
          <Close className="size-3.5" />
        </Button>
      </>}>
        {chrome?.grip}
        <Text as="span" size="s" weight="medium"
          className={cn("flex min-w-0 items-center gap-1.5 self-center", chrome?.grip ? "ml-1" : "ml-3")}>
          <Bash aria-hidden className="size-4 shrink-0" />
          <span className="truncate">{pane.title}</span>
        </Text>
      </ShellHeader>
      {findOpen && terminal && <TerminalFindBar terminal={terminal} inputRef={findInput}
        onSelectionChange={syncSelection} onClose={closeFind} />}
      <div className="min-h-0 flex-1 px-2 [contain:layout_paint]">
        <XtermTerminal id={pane.id} persistent focused={focused && !findOpen} onTerminalChange={handleTerminalChange} />
      </div>
    </section>
  );
}
