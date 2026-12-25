import type { pulses } from "../../db/schema";
import type { ModeId } from "@mains/contracts/modes";

export type Pulse = typeof pulses.$inferSelect & {
  lastAssignmentStatus?: string | null;
  hasWebhook?: boolean;
};
export type PulseFrequency = Pulse["frequency"];

export type CreatePulseInput = {
  /** Bind this schedule to the assistant's frozen profile and durable task queue. */
  assistantId?: string | null;
  /** Required for developer pulses; work/chat pulses run workspace-less. */
  workspaceId?: string | null;
  /** Optional collection target for work/chat pulses (sources travel with it). */
  collectionId?: string | null;
  /** Experience mode the pulse's runs execute under. Defaults to developer. */
  mode?: ModeId;
  providerId: string;
  model: string;
  title: string;
  prompt: string;
  frequency: PulseFrequency;
  dayOfWeek?: number | null;
  hour: number;
  minute: number;
  timezone: string;
  schedule?: Pulse["schedule"];
  thinkingMode?: boolean;
  effortLevel?: string | null;
  isActive?: boolean;
  scheduleEnabled?: boolean;
};

export type UpdatePulseInput = Partial<
  Pick<
    Pulse,
    | "workspaceId"
    | "collectionId"
    | "providerId"
    | "model"
    | "title"
    | "prompt"
    | "frequency"
    | "dayOfWeek"
    | "hour"
    | "minute"
    | "timezone"
    | "schedule"
    | "thinkingMode"
    | "effortLevel"
    | "isActive"
    | "scheduleEnabled"
  >
>;

export type CreateAssistantRoutineInput = Omit<CreatePulseInput, "assistantId" | "providerId" | "model" | "collectionId" | "thinkingMode" | "effortLevel">;
