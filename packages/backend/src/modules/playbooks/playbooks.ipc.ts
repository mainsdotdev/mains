import { CHANNELS } from "@mains/contracts/channels";
import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { playbooksService } from "./playbooks.service";

const channels = CHANNELS.playbooks;

export function registerPlaybooksIpc() {
  ipcMain.handle(channels.uploadFile, handle(playbooksService.uploadFile));
  ipcMain.handle(channels.readFile, handle(playbooksService.readFile));
  ipcMain.handle(channels.releaseUndoFiles, handle(playbooksService.releaseUndoFiles));
  ipcMain.handle(channels.getAll, handle(playbooksService.getAll));
  ipcMain.handle(channels.getById, handle(playbooksService.getById));
  ipcMain.handle(channels.create, handle(playbooksService.create));
  ipcMain.handle(channels.update, handle(playbooksService.update));
  ipcMain.handle(channels.delete, handle(playbooksService.delete));
  ipcMain.handle(channels.setSchedule, handle(playbooksService.setSchedule));
  ipcMain.handle(channels.webhookSettings, handle(playbooksService.webhookSettings));
  ipcMain.handle(channels.configureWebhook, handle(playbooksService.configureWebhook));
  ipcMain.handle(channels.githubWebhook, handle(playbooksService.githubWebhook));
  ipcMain.handle(channels.sendWebhookTest, handle(playbooksService.sendWebhookTest));
  ipcMain.handle(channels.runNow, handle(playbooksService.runNow));
  ipcMain.handle(channels.getRun, handle(playbooksService.getRun));
  ipcMain.handle(channels.decide, handle(playbooksService.decide));
  ipcMain.handle(channels.retry, handle(playbooksService.retry));
  ipcMain.handle(channels.cancel, handle(playbooksService.cancel));
}

export function unregisterPlaybooksIpc() {
  for (const channel of Object.values(channels)) {
    if (channel !== channels.changed) ipcMain.removeHandler(channel);
  }
}
