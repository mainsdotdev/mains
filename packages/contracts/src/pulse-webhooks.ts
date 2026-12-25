export const DEFAULT_PULSE_WEBHOOK_RELAY_URL = "https://hooks.mains.dev";
export const PULSE_WEBHOOK_MAX_BYTES = 16_384;
export const PULSE_WEBHOOK_TTL_MS = 15 * 60_000;
export const PULSE_WEBHOOK_ID = /^[A-Za-z0-9_-]{22}$/;
export const PULSE_WEBHOOK_TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const PULSE_WEBHOOK_EVENT_ID = /^[A-Za-z0-9_.:/-]{1,128}$/;

export interface PulseWebhookEvent {
  eventId: string;
  event: string;
  data?: Record<string, unknown>;
}

export interface PulseWebhookDelivery {
  id: string;
  hookId: string;
  receivedAt: number;
  expiresAt: number;
  ciphertext: string;
}

interface PulseWebhookReceipt {
  status: "starting" | "started" | "failed" | "skipped" | "uncertain";
  receivedAt: number;
  runId: string | null;
  error: string | null;
  isTest?: boolean;
}

export type PulseWebhookDeliveryReceipt = PulseWebhookReceipt & { id: string };

export interface PulseWebhookTestResult {
  deliveryId: string;
}

export interface PulseWebhookSettings {
  available: boolean;
  unavailableReason?: string;
  webhook: { url: string; secret: string; registered: boolean } | null;
  lastDelivery: PulseWebhookReceipt | null;
  recentDeliveries?: PulseWebhookDeliveryReceipt[];
  canSendTest?: boolean;
}

export function readPulseWebhookEvent(input: unknown): PulseWebhookEvent | null {
  if (typeof input !== "object" || !input || Array.isArray(input)) return null;
  const { eventId, event, data } = input as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "eventId" && key !== "event" && key !== "data") ||
      typeof eventId !== "string" || !PULSE_WEBHOOK_EVENT_ID.test(eventId) ||
      typeof event !== "string" || !PULSE_WEBHOOK_EVENT_ID.test(event) ||
      (data !== undefined && (typeof data !== "object" || data === null || Array.isArray(data)))) return null;
  return { eventId, event, ...(data !== undefined ? { data: data as Record<string, unknown> } : {}) };
}
