import { ok, fail } from "@mains/contracts/service-response";
import { ipcMain } from "../../ipc-kit/ipc-main";
import { imageProxyService } from "./imageProxy.service";
import { resolveAccountAvatarPath } from "../account";
import { CHANNELS } from "@mains/contracts/channels";
import type { LocalImagePreviewSize } from "@mains/contracts/image-preview";

export function registerImageProxyIpc() {
  ipcMain.handle(CHANNELS.imageProxy.sign, (_, rawPath: string, maxSide?: LocalImagePreviewSize) => {
    const avatarPath = typeof rawPath === "string" ? resolveAccountAvatarPath(rawPath) : undefined;
    const url = imageProxyService.signLocalImageUrl(avatarPath ?? rawPath, undefined, maxSide);
    if (!url) {
      return fail("Invalid path");
    }
    return ok(url);
  });

  ipcMain.handle(CHANNELS.documents.sign, (_, rawPath: string) => {
    const url = imageProxyService.signLocalDocumentUrl(rawPath);
    if (!url) {
      return fail("Invalid path");
    }
    return ok(url);
  });

  ipcMain.handle(CHANNELS.visualizations.sign, (_, rawPath: string) => {
    const url = imageProxyService.signLocalVisualizationUrl(rawPath);
    if (!url) {
      return fail("Invalid path");
    }
    return ok(url);
  });
}

export function unregisterImageProxyIpc() {
  ipcMain.removeHandler(CHANNELS.imageProxy.sign);
  ipcMain.removeHandler(CHANNELS.documents.sign);
  ipcMain.removeHandler(CHANNELS.visualizations.sign);
}
