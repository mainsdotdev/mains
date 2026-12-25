import { lazy, Suspense, useContext } from "react";
import { ShellHeader } from "@/components/layout/shell-header";
import { PaneChromeContext } from "@/components/layout/split/context";
import type { TerminalPane } from "@/components/layout/split/layout";
import { Button, ErrorBoundary, Muted, Text, toast } from "@/components/ui";
import { Bash, Close } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { useStopTerminalMutation } from "@/lib/redux/api/terminalApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { forgetTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";

const XtermTerminal = lazy(() => import("./xterm-terminal").then(module => ({ default: module.XtermTerminal })));

export function WorkspaceTerminal({ pane, focused }: { pane: TerminalPane; focused: boolean }) {
  const chrome = useContext(PaneChromeContext);
  const dispatch = useAppDispatch();
  const backend = useAppSelector(state => state.backends.activeBackendId ?? "local");
  const workspaceId = useAppSelector(state => state.workspace.activeWorkspaceId);
  const [stop, stopping] = useStopTerminalMutation();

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
    <section aria-label={pane.title} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950">
      <ShellHeader divider actions={<>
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
      <div className="min-h-0 flex-1 px-2 [contain:layout_paint]">
        <ErrorBoundary level="route">
          <Suspense fallback={<Muted>Opening terminal…</Muted>}>
            <XtermTerminal id={pane.id} persistent focused={focused} />
          </Suspense>
        </ErrorBoundary>
      </div>
    </section>
  );
}
