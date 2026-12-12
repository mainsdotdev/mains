import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { isProviderId } from "@mains/contracts/provider-ids";
import {
  RUN_HANDOFF_AGENT_UNAVAILABLE, RUN_HANDOFF_MESSAGE_LIMIT, RUN_HANDOFF_MODEL_UNAVAILABLE, RUN_HANDOFF_STALE,
  type RunHandoffPreview, type StartRunHandoffPayload,
} from "@mains/contracts/run-handoff";
import { Body, Button, Heading3, Label, Modal, ModalHeader, Select, Text, Textarea, toast } from "@/components/ui";
import { Branch } from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { formatEffortLevel } from "@/lib/format";
import { getModelPrettyName } from "@/lib/model-display";
import { getProviderVariantById, pickDefaultEffort } from "@/lib/provider-variants";
import { useAppDispatch } from "@/lib/redux/hooks";
import { useGetProviderModelsQuery } from "@/lib/redux/api/providersApi";
import { runsApi } from "@/lib/redux/api/runsApi";
import { appApi, appEvents, getTransport, onTransportChange } from "@/lib/transport";
import { useJumpToRun } from "../hooks/use-jump-to-run";

export function RunHandoffDialog({ sourceRunId, onClose }: { sourceRunId: string; onClose: () => void }) {
  const fieldId = useId();
  const dispatch = useAppDispatch();
  const jumpToRun = useJumpToRun();
  const [transport] = useState(getTransport);
  const mounted = useRef(false);
  const pending = useRef(false);
  const [preview, setPreview] = useState<RunHandoffPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedSpaceId, setSelectedSpaceId] = useState("");
  const [modelId, setModelId] = useState("");
  const [effortChoice, setEffortChoice] = useState("");
  const [message, setMessage] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<StartRunHandoffPayload | null>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    const off = onTransportChange(() => {
      mounted.current = false;
      onClose();
    });
    return () => { mounted.current = false; off(); };
  }, [onClose]);

  useEffect(() => {
    let active = true;
    const owned = () => active && mounted.current && getTransport() === transport;
    void appApi.runs.previewHandoff(sourceRunId).then((result) => {
      if (!owned()) return;
      if (result.success) setPreview({
        ...result.data,
        targets: result.data.targets.filter(({ providerId }) => isProviderId(providerId)),
      });
      else setPreviewError(result.error);
    }).catch((error: unknown) => {
      if (owned()) setPreviewError(extractErrorMessage(error, "Could not load available agents"));
    });
    return () => { active = false; };
  }, [sourceRunId, revision, transport]);

  const target = preview?.targets.find(({ spaceId }) => spaceId === selectedSpaceId);
  const providerId = target?.providerId ?? "";
  const variant = getProviderVariantById(providerId);
  const { currentData: models = [], isFetching: loadingModels, isError: modelsError, refetch: refetchModels } =
    useGetProviderModelsQuery(providerId, { skip: !providerId, refetchOnMountOrArgChange: true });
  useEffect(() => {
    if (!providerId) return;
    return appEvents.providers.onModelsUpdated((event) => {
      if (event.providerId === providerId) void refetchModels();
    });
  }, [providerId, refetchModels]);
  const model = models.find(({ id }) => id === modelId) ?? models.find(({ id }) => id === target?.model) ??
    models.find(({ isDefault }) => isDefault) ?? models[0];
  const efforts = model?.supportedEffortLevels ?? [];
  const effort = efforts.includes(effortChoice) ? effortChoice : pickDefaultEffort(efforts, variant?.effortDefault ?? "medium");
  const refreshAgents = submissionError === RUN_HANDOFF_STALE || submissionError === RUN_HANDOFF_AGENT_UNAVAILABLE;
  const refreshModels = submissionError === RUN_HANDOFF_MODEL_UNAVAILABLE || modelsError;
  const ready = !!(target && model && !loadingModels && !refreshAgents && !refreshModels);
  const locked = isSending || !!uncertain;
  const close = () => { if (!pending.current) onClose(); };

  const refresh = () => {
    setPreview(null);
    setPreviewError(null);
    setSubmissionError(null);
    setRevision((current) => current + 1);
  };

  const start = async () => {
    if (pending.current || getTransport() !== transport) return;
    const payload: StartRunHandoffPayload | null = uncertain ?? (ready && preview && target && model ? {
      sourceRunId, targetSpaceId: target.spaceId, revision: preview.revision, model: model.id, effort,
      ...(message.trim() ? { message: message.trim() } : {}), requestId: nanoid(),
    } : null);
    if (!payload) return;
    const owned = () => mounted.current && getTransport() === transport;
    pending.current = true;
    setIsSending(true);
    setSubmissionError(null);
    try {
      const result = await appApi.runs.startHandoff(payload);
      if (!owned()) return;
      if (!result.success) {
        setUncertain(null);
        setSubmissionError(result.error);
        return;
      }
      dispatch(runsApi.util.invalidateTags(["Runs", "RunsRecent", "Workspaces"]));
      onClose();
      void jumpToRun({
        id: result.data.runId, workspaceId: result.data.workspaceId,
        providerId: result.data.providerId, spaceId: result.data.spaceId,
        mode: "developer", collectionId: null, assistantId: null,
      }).catch(() => toast.error("The handoff chat was created. Open it from the sidebar."));
    } catch {
      if (owned()) {
        setUncertain(payload);
        setSubmissionError("Mains could not confirm the handoff. Check it again to recover the same chat.");
      }
    } finally {
      pending.current = false;
      if (owned()) setIsSending(false);
    }
  };

  return (
    <Modal isOpen onClose={close} closeOnEscape={!isSending} closeOnBackdrop={!isSending} className="w-full max-w-155">
      <ModalHeader onClose={close}>
        <Heading3 size="base">Handoff</Heading3>
      </ModalHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-4">
        {previewError ? (
          <div className="space-y-3">
            <Body role="alert" size="s" tone="danger">{previewError}</Body>
            <Button variant="secondary" onClick={refresh}>Retry</Button>
          </div>
        ) : !preview ? (
          <Body role="status" size="s" tone="muted">Checking which agents are ready…</Body>
        ) : !preview.targets.length ? (
          <div className="space-y-3">
            <Body size="s" tone="secondary">No other Code agent is ready. Check its installation and sign-in, then try again.</Body>
            <Button variant="secondary" onClick={refresh}>Check again</Button>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Text as="span" size="s" tone="secondary" className="min-w-0 truncate">{preview.sourceTitle}</Text>
              <Text as="span" size="xs" tone="muted" className="inline-flex min-w-0 items-center gap-1.5">
                <Branch className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{preview.workspaceName}{preview.branch ? ` · ${preview.branch}` : ""}</span>
              </Text>
            </div>
            <div className="space-y-1.5">
              <Label as="span" id={`${fieldId}-agent`} size="s" className="block">Target agent</Label>
              <Select aria-labelledby={`${fieldId}-agent`} animationDirection="down" value={target?.spaceId ?? ""} onChange={(spaceId) => {
                setSelectedSpaceId(spaceId);
                setModelId("");
                setEffortChoice("");
                setSubmissionError(null);
              }} disabled={locked || refreshAgents} placeholder="Choose an agent"
                options={preview.targets.map((option) => ({
                  value: option.spaceId, label: getProviderVariantById(option.providerId)?.label ?? option.providerId,
                }))} />
            </div>
            {target && (
              <div className="space-y-2">
                <div className={efforts.length ? "grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" : undefined}>
                  <div className="min-w-0 space-y-1.5">
                    <Label as="span" id={`${fieldId}-model`} size="s" className="block">Model</Label>
                    <Select aria-labelledby={`${fieldId}-model`} animationDirection="down" searchable value={model?.id ?? ""}
                      onChange={(id) => { setModelId(id); setEffortChoice(""); }} disabled={locked || loadingModels || modelsError || !models.length}
                      placeholder={loadingModels ? "Loading models…" : "Choose a model"}
                      options={models.map((option) => ({ value: option.id, label: variant ? getModelPrettyName(option, variant.variant) : option.displayName }))} />
                  </div>
                  {!!efforts.length && (
                    <div className="min-w-0 space-y-1.5">
                      <Label as="span" id={`${fieldId}-effort`} size="s" className="block">Effort</Label>
                      <Select aria-labelledby={`${fieldId}-effort`} animationDirection="down" value={effort} onChange={setEffortChoice}
                        disabled={locked || loadingModels} options={efforts.map((value) => ({ value, label: formatEffortLevel(value) }))} />
                    </div>
                  )}
                </div>
                {!locked && (refreshModels || (!loadingModels && !models.length)) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {!submissionError && <Body role="status" size="s" tone="muted">No models are available right now.</Body>}
                    <Button variant="secondary" onClick={() => { setSubmissionError(null); void refetchModels(); }}>Reload models</Button>
                  </div>
                )}
              </div>
            )}
            <div className="space-y-1.5">
              <Label as="span" id={`${fieldId}-message`} size="s" className="block">
                Next instruction <Text as="span" tone="muted" size="xs">(optional)</Text>
              </Label>
              <Textarea aria-labelledby={`${fieldId}-message`} rows={2} maxLength={RUN_HANDOFF_MESSAGE_LIMIT} value={message}
                placeholder="What should the next agent focus on?" readOnly={locked}
                onChange={(event) => setMessage(event.target.value)} className="min-h-16 w-full resize-y" />
            </div>
            {submissionError && <Body role="alert" size="s" tone="danger">{submissionError}</Body>}
          </>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-primary-200/60 px-6 py-4 dark:border-primary-800/60">
        <Button variant="secondary" disabled={isSending} onClick={close}>{uncertain ? "Close" : "Cancel"}</Button>
        {refreshAgents ? <Button variant="primary" onClick={refresh}>Refresh agents</Button> :
          <Button variant="primary" disabled={(!ready && !uncertain) || isSending} isLoading={isSending} onClick={() => void start()}>
            {uncertain ? "Check handoff" : "Continue in new chat"}
          </Button>}
      </div>
    </Modal>
  );
}
