import { ipcMain } from "../../ipc-kit/ipc-main";
import type { IpcInvokeContext } from "../../ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import { ok, fail } from "@mains/contracts/service-response";
import { backendService, clearPairingCodes } from "./backend.service";
import { mobileHomeCards } from "./mobile-home-cards";

// Registered through the ipcMain shim (not raw Electron ipcMain) so the handler
// lands in the registry the WS router serves: a phone or another mains reaches
// `backend:describe` over the wire, and it is the first thing they ask.
//
// Hand-written rather than `handle()`: the invoke context says whether the
// caller is a paired device, whose descriptor lists only what it may use.
export function registerBackendIpc() {
  mobileHomeCards.start();
  ipcMain.handle(CHANNELS.backend.mobileHomeCards, (ctx: IpcInvokeContext) => {
    if (!ctx?.deviceId) return fail("A paired device is required");
    return ok(mobileHomeCards.read().snapshot ?? {});
  });
  ipcMain.handle(CHANNELS.backend.homeCardFeed, (ctx: IpcInvokeContext, revision?: unknown) => {
    if (!ctx?.deviceId) return fail("A paired device is required");
    return ok(mobileHomeCards.read(typeof revision === "string" ? revision : undefined));
  });
  ipcMain.handle(CHANNELS.backend.getHomeCardSettings, () => ok(mobileHomeCards.getSettingsSnapshot()));
  ipcMain.handle(CHANNELS.backend.listHomeCardSources, async () => {
    try { return ok(await mobileHomeCards.listSources()); }
    catch { return fail("Could not check connected Home Card plugins"); }
  });
  ipcMain.handle(CHANNELS.backend.setHomeCardSettings, (ctx: IpcInvokeContext, settings: unknown) => {
    try { return ok(mobileHomeCards.setSettings(settings, Boolean(ctx?.deviceId))); }
    catch (error) { return fail(error instanceof Error ? error.message : "Invalid Home Cards settings"); }
  });
  ipcMain.handle(CHANNELS.backend.setHomeCardDone, (ctx: IpcInvokeContext, change: unknown) => {
    if (!ctx?.deviceId) return fail("A paired device is required");
    try { return ok(mobileHomeCards.setDone(change)); }
    catch (error) { return fail(error instanceof Error ? error.message : "Could not update the Home Card"); }
  });
  ipcMain.handle(CHANNELS.backend.homeCardDoneStatus, (ctx: IpcInvokeContext, change: unknown) => {
    if (!ctx?.deviceId) return fail("A paired device is required");
    try { return ok(mobileHomeCards.doneStatus(change)); }
    catch { return fail("Invalid Home Card"); }
  });
  ipcMain.handle(CHANNELS.backend.describe, async (ctx: IpcInvokeContext) => {
    try {
      const descriptor = await backendService.describe({ pairedDevice: Boolean(ctx?.deviceId) });
      return ok(ctx?.deviceId ? { ...descriptor, homeCardRevision: mobileHomeCards.revision() } : descriptor);
    } catch (error) {
      return fail(
        error instanceof Error ? error.message : "Failed to describe backend",
      );
    }
  });
}

export function resumeHomeCardSchedule() { mobileHomeCards.resume(); }

export async function unregisterBackendIpc() {
  clearPairingCodes();
  ipcMain.removeHandler(CHANNELS.backend.describe);
  ipcMain.removeHandler(CHANNELS.backend.mobileHomeCards);
  ipcMain.removeHandler(CHANNELS.backend.homeCardFeed);
  ipcMain.removeHandler(CHANNELS.backend.getHomeCardSettings);
  ipcMain.removeHandler(CHANNELS.backend.listHomeCardSources);
  ipcMain.removeHandler(CHANNELS.backend.setHomeCardSettings);
  ipcMain.removeHandler(CHANNELS.backend.setHomeCardDone);
  ipcMain.removeHandler(CHANNELS.backend.homeCardDoneStatus);
  await mobileHomeCards.stop();
}
