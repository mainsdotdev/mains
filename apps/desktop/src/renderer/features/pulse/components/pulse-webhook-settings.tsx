import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PulseWebhookSettings as Settings } from "@mains/contracts/pulse-webhooks";
import type { PlaybookWebhook } from "@mains/contracts/playbooks";
import { Button, Caption, CopyButton, ErrorText, Input, Label, Muted, StatusBadge, Text, toast, type StatusTone } from "@/components/ui";
import { ArrowUp, Eye, EyeClosed } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { formatAbsoluteDate } from "@/lib/format-date";
import { appApi, getTransport, onTransportChange } from "@/lib/transport";

const DELIVERY_STATUS: Record<NonNullable<Settings["lastDelivery"]>["status"], { label: string; tone: StatusTone }> = {
  starting: { label: "Starting", tone: "progress" },
  started: { label: "Dispatched", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  skipped: { label: "Skipped", tone: "neutral" },
  uncertain: { label: "Launch unconfirmed", tone: "warning" },
};

function WebhookCredentials({ webhook, disabled, action }: {
  webhook: NonNullable<Settings["webhook"]>; disabled?: boolean; action?: ReactNode;
}) {
  const id = useId();
  const [transport] = useState(getTransport);
  const [secretVisible, setSecretVisible] = useState(false);
  const [exampleOpen, setExampleOpen] = useState(false);
  const canCopy = () => getTransport() === transport;

  return <>
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
      <label htmlFor={`${id}-url`}><Caption>URL</Caption></label>
      <Input id={`${id}-url`} aria-label="Webhook URL" value={webhook.url} readOnly
        className="font-mono focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" />
      <CopyButton text={webhook.url} tooltip="Copy URL" copiedTooltip="URL copied" disabled={disabled} canCopy={canCopy} onError={() => toast.error("Could not copy webhook URL")} />
      <label htmlFor={`${id}-secret`}><Caption>Secret</Caption></label>
      <div className="relative min-w-0">
        <Input id={`${id}-secret`} aria-label="Webhook secret" type={secretVisible ? "text" : "password"}
          value={webhook.secret} autoComplete="off" spellCheck={false} readOnly
          className="pr-9 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent" />
        <Button variant="icon" iconSize="sm" aria-label={secretVisible ? "Hide secret" : "Show secret"}
          aria-controls={`${id}-secret`} disabled={disabled} onClick={() => setSecretVisible(visible => !visible)}
          className="absolute right-1.5 top-1/2 -translate-y-1/2">
          {secretVisible ? <EyeClosed aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>
      <CopyButton text={webhook.secret} tooltip="Copy secret" copiedTooltip="Secret copied" disabled={disabled} canCopy={canCopy} onError={() => toast.error("Could not copy webhook secret")} />
    </div>
    <div>
      <div className="flex items-center justify-between gap-2">
        <Button variant="bare"
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg pe-1.5 text-xs font-medium text-primary-600 hover:text-primary-900 dark:text-primary-400 dark:hover:text-primary-100"
          aria-expanded={exampleOpen} aria-controls={`${id}-example`} onClick={() => setExampleOpen(open => !open)}>
          Request example
          <ArrowUp aria-hidden="true" className={cn("size-3 shrink-0 transition-transform motion-reduce:transition-none", exampleOpen ? "rotate-180" : "rotate-90")} />
        </Button>
        {action}
      </div>
      <div id={`${id}-example`} role="region" aria-label="Webhook request example" hidden={!exampleOpen} className="mt-2 space-y-2">
        <Muted size="xs">Send a JSON POST to the webhook URL. Use a unique <code>eventId</code> for each event.</Muted>
        <Text as="pre" size="xs" tone="subtle" className="overflow-x-auto rounded-lg bg-primary-100 p-2.5 leading-relaxed dark:bg-primary-900"><code>{`Authorization: Bearer <secret>
Content-Type: application/json

{
  "eventId": "123",
  "event": "ticket.created",
  "data": {}
}`}</code></Text>
      </div>
    </div>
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
    {busy && <Muted role="status">Registering webhook…</Muted>}
    {error && <>
      <Muted>The routine is saved.</Muted>
      <ErrorText role="alert" className="wrap-anywhere">{error}</ErrorText>
    </>}
    {webhook ? <WebhookCredentials webhook={webhook}
      action={<Button variant="primary" disabled={busy} onClick={onClose}>Done</Button>} /> : <div className="flex justify-end gap-2">
      <Button variant="ghost" disabled={busy} onClick={onClose}>Close</Button>
      {!busy && canRetry && <Button variant="primary" onClick={onRetry}>Retry registration</Button>}
    </div>}
  </section>;
}

interface WebhookOptions {
  disabled?: boolean;
  allowAdd?: boolean;
  onWebhookPresenceChange?(configured: boolean | null): void;
}

export function PulseWebhookSettings({ pulseId, onOpenChat, ...options }: WebhookOptions & {
  pulseId: string; onOpenChat(runId: string): void;
}) {
  return <WebhookSettings {...options} target={pulseId} onOpenRun={onOpenChat} />;
}

/** Keep secrets within the expanded editor, outside the Redux query cache. */
export function WebhookSettings({ target, disabled, allowAdd = true, onOpenRun, onWebhookPresenceChange, liveEntry }: WebhookOptions & {
  target: string | PlaybookWebhook;
  onOpenRun(runId: string): void;
  liveEntry?: boolean;
}) {
  const testDescriptionId = useId();
  const [transport] = useState(getTransport);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [readError, setReadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [action, setAction] = useState<"configure" | "test" | null>(null);
  const [testDeliveryId, setTestDeliveryId] = useState<string | null>(null);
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
        const result = typeof target === "string" ? await appApi.pulse.webhookSettings(target) : await appApi.playbooks.webhookSettings(target);
        if (!watching || getTransport() !== transport || revision !== readRevision.current) return;
        if (result.success) { setSettings(result.data); setReadError(""); }
        else setReadError(result.error);
      } catch (failure) {
        if (watching && getTransport() === transport && revision === readRevision.current) {
          setReadError(extractErrorMessage(failure, "Could not load webhook settings"));
        }
      }
    };
    void read();
    const postTestRead = testDeliveryId ? window.setTimeout(() => void read(), 1_000) : undefined;
    const timer = window.setInterval(() => void read(), 10_000);
    const unsubscribe = onTransportChange(() => {
      watching = false;
      mounted.current = false;
      setSettings(null);
      setActionError("");
      setReadError("Reopen webhook settings after switching computers.");
    });
    return () => {
      watching = false;
      mounted.current = false;
      window.clearTimeout(postTestRead);
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [target, transport, testDeliveryId]);

  async function runAction(next: NonNullable<typeof action>, run: () => Promise<void>, failureMessage: string) {
    if (disabled || !mounted.current || getTransport() !== transport || pending.current) return;
    pending.current = true;
    readRevision.current++;
    setAction(next);
    setActionError("");
    try {
      await run();
    } catch (failure) {
      if (mounted.current && getTransport() === transport) setActionError(extractErrorMessage(failure, failureMessage));
    } finally {
      pending.current = false;
      if (mounted.current) setAction(null);
    }
  }

  const configure = (enabled: boolean) => runAction("configure", async () => {
    const result = typeof target === "string" ? await appApi.pulse.configureWebhook(target, enabled)
      : await appApi.playbooks.configureWebhook(target, enabled);
    if (!result.success) throw new Error(result.error);
    if (!mounted.current || getTransport() !== transport) return;
    setSettings(result.data);
    setReadError("");
    if (!enabled) setTestDeliveryId(null);
  }, "Could not save webhook settings");

  const sendTest = () => runAction("test", async () => {
    const result = typeof target === "string" ? await appApi.pulse.sendWebhookTest(target) : await appApi.playbooks.sendWebhookTest(target);
    if (!result.success) throw new Error(result.error);
    if (mounted.current && getTransport() === transport) setTestDeliveryId(result.data.deliveryId);
  }, "Could not send the webhook test event");

  const hook = settings?.webhook;
  const configured = typeof target !== "string" && action === "configure" ? null : settings || readError ? Boolean(hook) : null;
  useEffect(() => {
    onWebhookPresenceChange?.(configured);
  }, [configured, onWebhookPresenceChange]);

  const busy = action !== null;
  const error = actionError || readError;
  if (!allowAdd && settings?.available && !hook && !error) return null;
  const deliveries = settings?.recentDeliveries ?? (settings?.lastDelivery ? [{ ...settings.lastDelivery, id: "last-delivery" }] : []);
  return (
    <section aria-label="Webhook" className="min-w-0 space-y-3 rounded-xl bg-primary-50 p-3 dark:bg-primary-800/55">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label as="span">Webhook</Label>
        {settings?.available && <div className="flex flex-wrap gap-2">
          {(allowAdd || hook) && !hook?.registered && <Button type="button" variant="secondary" disabled={disabled || busy} isLoading={action === "configure"} onClick={() => void configure(true)}>
            {hook ? "Retry registration" : "Add webhook"}
          </Button>}
          {hook && !liveEntry && <Button type="button" variant="ghost" aria-label="Remove webhook" className="min-h-7 px-2.5 text-xs text-primary-600 dark:text-primary-400" disabled={disabled || busy} onClick={() => void configure(false)}>Remove</Button>}
        </div>}
      </div>
      {error && <ErrorText role="alert" size="xs" className="wrap-anywhere">{error}</ErrorText>}
      {!settings && !error && <Muted role="status" size="xs">Checking webhook availability…</Muted>}
      {settings && !settings.available && <Muted size="xs">{settings.unavailableReason ?? "Webhook settings are unavailable."}</Muted>}
      {hook?.registered && <WebhookCredentials webhook={hook} disabled={busy} />}
      {hook?.registered && settings?.canSendTest !== undefined && <div className="space-y-1.5">
        <Button type="button" variant="secondary" aria-describedby={testDescriptionId} disabled={disabled || busy || !settings.canSendTest} isLoading={action === "test"} onClick={() => void sendTest()}>
          Send test event
        </Button>
        <Muted id={testDescriptionId} size="xs" tone="subtle">{typeof target !== "string"
          ? "A test event runs only this Entry. Later steps stay idle."
          : settings.canSendTest ? "A test event starts a run to confirm delivery." : "Resume the automation to send a test event."}</Muted>
        {testDeliveryId && action !== "test" && !actionError && <Muted role="status" size="xs">Test event accepted by the relay.</Muted>}
      </div>}
      {(hook?.registered || deliveries.length > 0) && <div className="space-y-1.5 rounded-xl bg-primary-100 p-2.5 dark:bg-primary-950/65">
        <Label as="span" size="xs" className="block">Recent deliveries</Label>
        {deliveries.length === 0 ? <Muted size="xs" tone="subtle">No deliveries yet.</Muted> : (
          <ul aria-label="Recent deliveries" className="max-h-56 space-y-1.5 overflow-y-auto">
            {deliveries.map(({ id, status, receivedAt, runId, isTest, error: deliveryError }) => (
              <li key={id} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1.5 text-xs">
                <div className="grid min-w-0 justify-items-start gap-1">
                  <StatusBadge tone={DELIVERY_STATUS[status].tone}>{(isTest || id === testDeliveryId) && "Test event · "}{DELIVERY_STATUS[status].label}</StatusBadge>
                  <time dateTime={new Date(receivedAt).toISOString()} className="text-primary-500">{formatAbsoluteDate(receivedAt)}</time>
                  {deliveryError && <Muted size="xs" tone="subtle" className="wrap-anywhere">{deliveryError}</Muted>}
                </div>
                {runId && <Button type="button" variant="ghost" className="min-h-7 px-2.5 text-xs" onClick={() => onOpenRun(runId)}>{typeof target === "string" ? "Open chat" : "Open run"}</Button>}
              </li>
            ))}
          </ul>
        )}
      </div>}
    </section>
  );
}
