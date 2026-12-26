import { CHANNELS } from "@mains/contracts/channels";
import { emit } from "../../ipc-kit";
import { runsRepo } from "./runs.repo";

/** Save the name a provider gave its own chat. The repo keeps a title the user typed or chose a model for. */
export async function saveNativeTitle(runId: string, title: string): Promise<void> {
  await runsRepo.updateRun(runId, { title }, { automaticTitle: "native" });
  emit(CHANNELS.runs.updated, { runId, ts: Date.now() });
}
