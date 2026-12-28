import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { pulseService } from "./pulse.service";
import { pulseWebhookService } from "./pulse-webhooks";
import type { CreatePulseInput, CreateAssistantRoutineInput, UpdatePulseInput } from "./pulse.dto";
import { CHANNELS } from "@mains/contracts/channels";

export function registerPulseIpc() {
  ipcMain.handle(CHANNELS.pulse.webhookSettings, handle((id: string) => pulseWebhookService.settings(id)));
  ipcMain.handle(CHANNELS.pulse.configureWebhook, handle((id: string, enabled: boolean) => pulseWebhookService.configure(id, enabled)));
  ipcMain.handle(CHANNELS.pulse.githubWebhook, handle((id: string, input: unknown) => pulseWebhookService.githubWebhook(id, input)));
  ipcMain.handle(CHANNELS.pulse.sendWebhookTest, handle((id: string) => pulseWebhookService.sendTestEvent(id)));
  ipcMain.handle(CHANNELS.pulse.getAll, handle(() => pulseService.getAll()));

  ipcMain.handle(CHANNELS.pulse.getById, handle((id: string) => pulseService.getById(id)));
  ipcMain.handle(CHANNELS.pulse.createRoutine, handle((accountId: string, assistantId: string, input: CreateAssistantRoutineInput) => pulseService.createRoutine(accountId, assistantId, input)));

  ipcMain.handle(
    CHANNELS.pulse.create,
    handle((accountId: string, input: CreatePulseInput) =>
      pulseService.create(accountId, input),
    ),
  );

  ipcMain.handle(
    CHANNELS.pulse.update,
    handle((id: string, input: UpdatePulseInput) =>
      pulseService.update(id, input),
    ),
  );

  ipcMain.handle(CHANNELS.pulse.delete, handle((id: string) => pulseService.delete(id)));

  ipcMain.handle(
    CHANNELS.pulse.toggle,
    handle((id: string, isActive: boolean) => pulseService.toggle(id, isActive)),
  );

  ipcMain.handle(CHANNELS.pulse.runNow, handle((id: string) => pulseService.runNow(id)));
}

export function unregisterPulseIpc() {
  ipcMain.removeHandler(CHANNELS.pulse.webhookSettings);
  ipcMain.removeHandler(CHANNELS.pulse.configureWebhook);
  ipcMain.removeHandler(CHANNELS.pulse.githubWebhook);
  ipcMain.removeHandler(CHANNELS.pulse.sendWebhookTest);
  ipcMain.removeHandler(CHANNELS.pulse.getAll);
  ipcMain.removeHandler(CHANNELS.pulse.getById);
  ipcMain.removeHandler(CHANNELS.pulse.create);
  ipcMain.removeHandler(CHANNELS.pulse.createRoutine);
  ipcMain.removeHandler(CHANNELS.pulse.update);
  ipcMain.removeHandler(CHANNELS.pulse.delete);
  ipcMain.removeHandler(CHANNELS.pulse.toggle);
  ipcMain.removeHandler(CHANNELS.pulse.runNow);
}
