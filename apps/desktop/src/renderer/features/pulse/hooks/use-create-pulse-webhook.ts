import { useRef, useState, useSyncExternalStore } from "react";
import type { PulseWebhookSettings } from "@mains/contracts/pulse-webhooks";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { appApi, getTransport, onTransportChange } from "@/lib/transport";

export function useCreatePulseWebhook(createPulse: () => Promise<{ id: string }>) {
  const [transport] = useState(getTransport);
  const activeTransport = useSyncExternalStore(onTransportChange, getTransport, getTransport);
  const sameBackend = activeTransport === transport;
  const pulseId = useRef<string | null>(null);
  const pending = useRef(false);
  const [savedPulseId, setSavedPulseId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [webhook, setWebhook] = useState<PulseWebhookSettings["webhook"]>(null);

  async function addWebhook() {
    if (pending.current || getTransport() !== transport) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      if (!pulseId.current) {
        pulseId.current = (await createPulse()).id;
        setSavedPulseId(pulseId.current);
      }
      if (getTransport() !== transport) return;
      const result = await appApi.pulse.configureWebhook(pulseId.current, true);
      if (!result.success) throw new Error(result.error);
      if (!result.data.webhook?.registered) throw new Error(result.data.unavailableReason ?? "Could not register the webhook.");
      setWebhook(result.data.webhook);
    } catch (failure) {
      setError(extractErrorMessage(failure, "Could not add the webhook."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return {
    saved: savedPulseId !== null,
    pulseId: sameBackend ? savedPulseId : null,
    busy,
    sameBackend,
    webhook: sameBackend ? webhook : null,
    error: sameBackend ? error : "Reopen the form after switching computers.",
    addWebhook,
  };
}
