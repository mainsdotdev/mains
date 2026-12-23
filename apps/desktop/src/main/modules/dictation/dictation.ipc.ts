import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import { fail } from "@mains/contracts/service-response";
import { handle } from "@mains/backend/ipc-kit";
import { isDictationSupported, type DictationStart } from "../../../shared/dictation";
import { getMainWindow } from "../../windows/mainWindow";
import { dictationService } from "./dictation.service";

function requireId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 100) throw new Error("Invalid dictation id");
  return value;
}

function requireStart(value: unknown): DictationStart {
  const { id, language } = (value ?? {}) as Partial<DictationStart>;
  if (language !== null && (typeof language !== "string" || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language))) {
    throw new Error("Invalid dictation language");
  }
  return { id: requireId(id), language };
}

/** The microphone belongs to this Mac's main window: never on WS, never in a subframe. */
function register<Args extends unknown[], T>(
  channel: string, run: (event: IpcMainInvokeEvent, ...args: Args) => T | Promise<T>,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    const window = getMainWindow();
    if (!isDictationSupported(process.platform, process.getSystemVersion()) || !window || window.isDestroyed() ||
        event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return fail("Dictation is available in the main window on macOS 26 or later");
    }
    return handle(() => run(event, ...args as Args))(event);
  });
}

export function registerDictationIpc(): void {
  register(CHANNELS.dictation.start, (event, request: unknown) =>
    dictationService.start(event.sender, requireStart(request)));
  register(CHANNELS.dictation.stop, (_event, id: unknown) => dictationService.stop(requireId(id)));
  register(CHANNELS.dictation.cancel, (_event, id: unknown) => dictationService.cancel(requireId(id)));
  register(CHANNELS.dictation.getLanguages, () => dictationService.getLanguages());
}

export function unregisterDictationIpc(): void {
  dictationService.dispose();
  [
    CHANNELS.dictation.start,
    CHANNELS.dictation.stop,
    CHANNELS.dictation.cancel,
    CHANNELS.dictation.getLanguages,
  ].forEach((channel) => ipcMain.removeHandler(channel));
}
