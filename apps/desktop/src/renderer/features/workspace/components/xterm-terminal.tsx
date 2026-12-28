import { useEffect, useLayoutEffect, useRef, useMemo, useState, useSyncExternalStore } from "react";
import { getTransport, onTransportChange } from "@/lib/transport";
import type { Transport } from "@/lib/transport";
import { CHANNELS } from "@mains/contracts/channels";
import type { TerminalDataEvent, TerminalExitEvent } from "@mains/contracts/terminal";
import { Button, Text } from "@/components/ui";
import { createTerminalReplay } from "../lib/terminal-replay";
import { acquireTemporaryTerminal, createTerminalAttachment, createTerminalCommand, validateTerminalSnapshot } from "../lib/terminal-view-lifecycle";
import { Terminal, ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useDarkMode } from "@/hooks/use-dark-mode";
import { useThemeTokens } from "@/hooks/use-theme-tokens";
import { isHexColor, mixOklab } from "@/lib/color";

/**
 * ANSI hues stay fixed per mode: they carry meaning (red is an error, green a
 * pass), and the one-dark / Tailwind sets read on any theme's background. The
 * neutrals come from the theme scale instead — see `terminalTheme`.
 */
const ANSI_HUES = {
  dark: {
    red: "#e06c75",
    green: "#98c379",
    yellow: "#e5c07b",
    blue: "#61afef",
    magenta: "#c678dd",
    cyan: "#56b6c2",
    brightRed: "#e06c75",
    brightGreen: "#98c379",
    brightYellow: "#e5c07b",
    brightBlue: "#61afef",
    brightMagenta: "#c678dd",
    brightCyan: "#56b6c2",
  },
  light: {
    red: "#dc2626",
    green: "#16a34a",
    yellow: "#ca8a04",
    blue: "#2563eb",
    magenta: "#9333ea",
    cyan: "#0891b2",
    brightRed: "#ef4444",
    brightGreen: "#22c55e",
    brightYellow: "#eab308",
    brightBlue: "#3b82f6",
    brightMagenta: "#a855f7",
    brightCyan: "#06b6d4",
  },
};

const SCALE_TOKENS = [
  "--glass-fill-surface",
  "--color-primary",
  "--color-primary-100",
  "--color-primary-200",
  "--color-primary-600",
  "--color-primary-700",
  "--color-primary-800",
  "--color-primary-900",
  "--color-primary-950",
] as const;

type ScaleValues = Record<(typeof SCALE_TOKENS)[number], string>;

const FONT_TOKENS = ["--font-mono"] as const;

/**
 * Use the surrounding surface for the viewport so the panel and text area
 * share one background across app themes.
 */
function terminalTheme(scale: ScaleValues, isDark: boolean, panelBackground: boolean): ITheme {
  const background = panelBackground
    ? scale["--glass-fill-surface"]
    : scale[isDark ? "--color-primary-950" : "--color-primary"];
  if (!isDark) {
    return {
      background,
      foreground: scale["--color-primary-900"],
      cursor: scale["--color-primary-900"],
      selectionBackground: scale["--color-primary-200"],
      black: scale["--color-primary-900"],
      white: scale["--color-primary-100"],
      brightBlack: scale["--color-primary-600"],
      brightWhite: scale["--color-primary"],
      ...ANSI_HUES.light,
    };
  }
  // Halfway between the hover step and the one above it; `mixOklab` needs
  // hex, which the scale always is once the stylesheet has loaded.
  const [hover, above] = [scale["--color-primary-800"], scale["--color-primary-700"]];
  return {
    background,
    foreground: scale["--color-primary-200"],
    cursor: scale["--color-primary-200"],
    selectionBackground:
      isHexColor(hover) && isHexColor(above) ? mixOklab(hover, above, 0.5) : above,
    black: scale["--color-primary-950"],
    white: scale["--color-primary-200"],
    brightBlack: scale["--color-primary-700"],
    brightWhite: scale["--color-primary"],
    ...ANSI_HUES.dark,
  };
}

interface XtermTerminalProps {
  id: string;
  /** Workspace PTYs outlive their views; login PTYs remain temporary. */
  persistent?: boolean;
  focused?: boolean;
  onTerminalChange?: (terminal: Terminal | null) => void;
  /** Undefined asks the backend to start the PTY in its own home directory. */
  rootPath?: string;
  panelBackground?: boolean;
  pendingCommand?: string | null;
  onPendingCommandSent?: () => void;
  onExit?: (exitCode: number) => void;
}

export function XtermTerminal({
  id,
  persistent = false,
  focused = false,
  onTerminalChange,
  rootPath,
  panelBackground = false,
  pendingCommand,
  onPendingCommandSent,
  onExit,
}: XtermTerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<(() => void) | null>(null);
  const transport = useSyncExternalStore(onTransportChange, getTransport);
  const { darkMode } = useDarkMode();
  const [connection, setConnection] = useState<{
    id: string;
    transport: Transport;
    instanceId?: string;
    attachment: ReturnType<typeof createTerminalAttachment>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const [command] = useState(createTerminalCommand);
  const commandOwner = useRef(command);
  const exitCallback = useRef(onExit);

  useLayoutEffect(() => { exitCallback.current = onExit; }, [onExit]);

  const scale = useThemeTokens(SCALE_TOKENS);
  const theme = useMemo(() => terminalTheme(scale, darkMode, panelBackground), [scale, darkMode, panelBackground]);
  // The code font from Settings › Appearance; xterm measures glyphs itself,
  // so it takes the resolved stack rather than a var().
  const fontFamily =
    useThemeTokens(FONT_TOKENS)["--font-mono"] || "ui-monospace, monospace";

  // Update the terminal theme when the mode or the app theme changes
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = theme;
    }
  }, [theme]);

  // A new font changes the cell size: refit the grid to the pane and tell the
  // PTY, as the resize observer below does for a pane resize.
  useEffect(() => {
    const term = termRef.current;
    if (!term || term.options.fontFamily === fontFamily) return;
    term.options.fontFamily = fontFamily;
    fitRef.current?.();
  }, [fontFamily]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const temporary = persistent ? null : acquireTemporaryTerminal(transport, id, rootPath);
    commandOwner.current = temporary?.command ?? command;

    const term = new Terminal({
      cursorBlink: !persistent,
      fontSize: 12,
      fontFamily,
      theme,
      allowProposedApi: true,
      allowTransparency: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    termRef.current = term;

    term.open(container);
    onTerminalChange?.(term);

    const attachment = createTerminalAttachment();
    let frame = 0;
    let lastSize: { cols: number; rows: number } | null = null;
    let nativeInstance: string | undefined;
    let reportedExit = false;
    const replay = createTerminalReplay((data) => { if (attachment.alive && data) term.write(data); });
    setConnection(null);
    setError(null);
    setExitCode(null);

    const reportExit = (code: number | null) => {
      setExitCode(code);
      if (code === null || reportedExit) return;
      reportedExit = true;
      exitCallback.current?.(code);
    };

    const syncSize = () => {
      if (!attachment.ready || (lastSize?.cols === term.cols && lastSize.rows === term.rows)) return;
      const size = { cols: term.cols, rows: term.rows };
      lastSize = size;
      const failed = () => { if (lastSize === size) lastSize = null; };
      void transport.invoke(CHANNELS.terminal.resize, nativeInstance ? [id, size.cols, size.rows, nativeInstance] : [id, size.cols, size.rows])
        .then((result) => { if (!result.success) failed(); }).catch(failed);
    };
    const fitNow = () => {
      if (!attachment.alive || !container.clientWidth || !container.clientHeight) return false;
      fitAddon.fit();
      syncSize();
      return true;
    };
    fitRef.current = fitNow;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        fitNow();
      });
    };
    const connect = async (reconnect = false) => {
      const attempt = attachment.begin();
      if (!attempt) return;
      lastSize = null;
      setConnection(null);
      replay.begin();
      try {
        const result = temporary ? await temporary.connect(reconnect) : await transport.invoke(CHANNELS.terminal.attach, [id]);
        if (!attempt.current()) return;
        if (!result.success) throw new Error(result.error);
        const snapshot = result.data;
        validateTerminalSnapshot(snapshot, id);
        term.reset();
        nativeInstance = snapshot.session.instanceId;
        const fitted = fitNow();
        replay.restore(snapshot);
        attachment.restore(snapshot);
        setConnection(attachment.ready ? { id, transport, instanceId: nativeInstance, attachment } : null);
        reportExit(attachment.exitCode);
        setError(null);
        if (fitted) syncSize();
        else fit();
      } catch (err) {
        if (attempt.current()) setError(err instanceof Error ? err.message : "Could not connect to terminal.");
      }
    };

    // PTY output → xterm
    const removeDataListener = transport.subscribe(CHANNELS.terminal.data,
      (value) => {
        const payload = value as TerminalDataEvent;
        if (attachment.alive && payload.id === id) replay.push(payload);
      },
    );
    const removeExitListener = transport.subscribe(CHANNELS.terminal.exit, (value) => {
      const payload = value as TerminalExitEvent;
      if (payload.id !== id || !attachment.exit(payload.exitCode)) return;
      setConnection(null);
      reportExit(payload.exitCode);
    });

    // xterm input → PTY
    const onDataDisposable = term.onData((data) => {
      if (attachment.ready) void transport.invoke(CHANNELS.terminal.write, nativeInstance ? [id, data, { instanceId: nativeInstance }] : [id, data]).catch(() => {});
    });

    // Auto-fit on resize
    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(container);
    const removeStatus = transport.onStatusChange((status) => {
      if (status === "connected") void connect(true);
      else { attachment.disconnect(); setConnection(null); }
    });
    void connect();
    fit();

    return () => {
      attachment.dispose();
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      onDataDisposable.dispose();
      removeDataListener();
      removeExitListener();
      removeStatus();
      onTerminalChange?.(null);
      term.dispose();
      // Hiding, changing tabs/workspaces, and renderer reloads only detach a
      // managed view. Stop actions and backend shutdown own PTY destruction.
      temporary?.release();
      termRef.current = null;
      fitRef.current = null;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, rootPath, persistent, transport, retry, onTerminalChange]);

  useEffect(() => {
    if (focused && connection?.attachment.ready) termRef.current?.focus();
  }, [focused, connection]);

  // Write any queued one-shot command once the PTY exists. The shell buffers
  // input arriving before its prompt, so a write right after create is safe.
  useEffect(() => {
    if (!connection || connection.id !== id || connection.transport !== transport || !connection.attachment.ready || !pendingCommand) return;
    let cancelled = false;
    void commandOwner.current.send(transport, id, pendingCommand, connection.instanceId).then((result) => {
      if (cancelled) return;
      if (result.success) onPendingCommandSent?.();
      else setError(result.error);
    }).catch(() => {
      if (!cancelled) setError("Sign-in command delivery could not be confirmed. Inspect the terminal before starting sign-in again.");
    });
    return () => { cancelled = true; };
  }, [connection, pendingCommand, id, onPendingCommandSent, transport, command]);

  return (
    <div className="flex h-full w-full min-h-0 flex-col">
      {error && <div role="alert" className="flex shrink-0 items-center gap-2 px-1 py-1"><Text size="s" tone="danger">{error}</Text><Button variant="bare" className="text-s text-accent" onClick={() => setRetry((value) => value + 1)}>Retry</Button></div>}
      {exitCode !== null && <Text size="s" tone="faint" className="px-1 py-1">Process exited ({exitCode})</Text>}
      <div ref={containerRef} className="min-h-0 w-full flex-1" style={{ padding: "6px 4px" }} />
    </div>
  );
}
