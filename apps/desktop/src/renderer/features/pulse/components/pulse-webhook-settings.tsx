import { useEffect, useRef, useState } from "react";
import type { PulseWebhookSettings as Settings } from "@mains/contracts/pulse-webhooks";
import { Button, Input, Label, toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { appApi, getTransport, onTransportChange } from "@/lib/transport";

const STATUS_LABEL: Record<NonNullable<Settings["lastDelivery"]>["status"], string> = {
  starting: "Starting", started: "Dispatched", failed: "Failed", skipped: "Skipped", uncertain: "Launch unconfirmed",
};

function WebhookCredentials({ webhook, disabled }: { webhook: NonNullable<Settings["webhook"]>; disabled?: boolean }) {
  const [transport] = useState(getTransport);
  async function copy(value: string, label: string) {
    if (getTransport() !== transport) return;
    try { await navigator.clipboard.writeText(value); toast.success(`${label} copied`); }
    catch { toast.error(`Could not copy ${label.toLowerCase()}`); }
  }

  return <>
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
      <Input aria-label="Webhook URL" value={webhook.url} readOnly />
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => void copy(webhook.url, "Webhook URL")}>Copy URL</Button>
      <Input aria-label="Webhook secret" type="password" value={webhook.secret} autoComplete="off" readOnly />
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => void copy(webhook.secret, "Webhook secret")}>Copy secret</Button>
    </div>
    <p className="text-xs text-primary-500">Send a JSON POST with <code>{"Authorization: Bearer <secret>"}</code>. Use a unique <code>eventId</code> for each event.</p>
    <code className="block break-all text-xs text-primary-600 dark:text-primary-400">{'{"eventId":"123","event":"ticket.created","data":{}}'}</code>
  </>;
}

export function PulseWebhookSetup({ webhook, busy, error, canRetry, onRetry, onClose }: {
  webhook: Settings["webhook"];
  busy: boolean;
  error: string;
  canRetry: boolean;
  onRetry(): void;
  onClose(): void;
}) {
  return <section aria-label="Webhook setup" className="space-y-3">
    {busy && <p role="status" className="text-sm text-primary-500">Registering webhook…</p>}
    {webhook && <WebhookCredentials webhook={webhook} />}
    {error && <>
      <p className="text-sm text-primary-500">The routine is saved.</p>
      <p role="alert" className="text-sm text-danger">{error}</p>
    </>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant={webhook ? "primary" : "ghost"} disabled={busy} onClick={onClose}>{webhook ? "Done" : "Close"}</Button>
      {!webhook && !busy && canRetry && <Button type="button" variant="primary" onClick={onRetry}>Retry registration</Button>}
    </div>
  </section>;
}

export function PulseWebhookSettings({ pulseId, disabled, onOpenChat }: {
  pulseId: string;
  disabled?: boolean;
  onOpenChat(runId: string): void;
}) {
  const [transport] = useState(getTransport);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  const readRevision = useRef(0);

  useEffect(() => {
    mounted.current = true;
    let watching = true;
    const read = async () => {
      if (!watching || pending.current || getTransport() !== transport) return;
      const revision = ++readRevision.current;
      try {
        const result = await appApi.pulse.webhookSettings(pulseId);
        if (!watching || getTransport() !== transport || revision !== readRevision.current) return;
        if (result.success) { setSettings(result.data); setError(""); }
        else setError(result.error);
      } catch (failure) {
        if (watching && getTransport() === transport && revision === readRevision.current) {
          setError(extractErrorMessage(failure, "Could not load webhook settings"));
        }
      }
    };
    void read();
    const timer = window.setInterval(() => void read(), 10_000);
    const unsubscribe = onTransportChange(() => {
      watching = false;
      mounted.current = false;
      setSettings(null);
      setError("Reopen webhook settings after switching computers.");
    });
    return () => { watching = false; mounted.current = false; window.clearInterval(timer); unsubscribe(); };
  }, [pulseId, transport]);

  async function configure(enabled: boolean) {
    if (!mounted.current || getTransport() !== transport || pending.current) return;
    pending.current = true;
    readRevision.current++;
    setBusy(true);
    setError("");
    try {
      const result = await appApi.pulse.configureWebhook(pulseId, enabled);
      if (!mounted.current || getTransport() !== transport) return;
      if (result.success) setSettings(result.data);
      else setError(result.error);
    } catch (failure) {
      if (mounted.current && getTransport() === transport) setError(extractErrorMessage(failure, "Could not save webhook settings"));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const hook = settings?.webhook;
  const delivery = settings?.lastDelivery;
  return (
    <section aria-label="Webhook" className="space-y-2 rounded-xl border border-primary-200 p-3 dark:border-primary-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label as="span">Webhook</Label>
        {settings?.available && <div className="flex flex-wrap gap-2">
          {!hook?.registered && <Button type="button" variant="secondary" disabled={disabled || busy} isLoading={busy} onClick={() => void configure(true)}>
            {hook ? "Retry registration" : "Add webhook"}
          </Button>}
          {hook && <Button type="button" variant="ghost" disabled={disabled || busy} onClick={() => void configure(false)}>Remove webhook</Button>}
        </div>}
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {!settings && !error && <p role="status" className="text-xs text-primary-500">Checking webhook availability…</p>}
      {settings && !settings.available && <p className="text-xs text-primary-500">{settings.unavailableReason ?? "Webhook settings are unavailable."}</p>}
      {hook?.registered && <WebhookCredentials webhook={hook} disabled={busy} />}
      {delivery && <div className="flex flex-wrap items-center gap-2 text-xs text-primary-500">
        <span>Last delivery · {STATUS_LABEL[delivery.status]}</span>
        {delivery.error && <span>{delivery.error}</span>}
        {delivery.runId && <Button type="button" variant="ghost" onClick={() => onOpenChat(delivery.runId!)}>Open chat</Button>}
      </div>}
    </section>
  );
}
