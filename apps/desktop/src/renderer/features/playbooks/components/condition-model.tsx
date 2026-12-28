import { useState } from "react";
import type { PlaybookModel } from "@mains/contracts/playbooks";
import { isIsolatedTextProviderId } from "@mains/contracts/provider-ids";
import { Button, Modal, ModalHeader, Muted, Select } from "@/components/ui";
import { getProviderVariantById } from "@/lib/provider-variants";
import { useGetProviderModelsQuery, useGetProvidersQuery } from "@/lib/redux/api/providersApi";
import { useUpdateAppSettingsMutation } from "@/lib/redux/api/appSettingsApi";

const empty = { providerId: "", model: "" };

export function ConditionModel({ initial, onClose }: { initial?: PlaybookModel | null; onClose?: () => void }) {
  const [choice, setChoice] = useState(initial && isIsolatedTextProviderId(initial.providerId) ? initial : empty);
  const [update, state] = useUpdateAppSettingsMutation();
  const providers = useGetProvidersQuery();
  const models = useGetProviderModelsQuery(choice.providerId, { skip: !choice.providerId });
  const options = (providers.data ?? []).filter(p => p.isEnabled && isIsolatedTextProviderId(p.id))
    .map(p => ({ value: p.id, label: getProviderVariantById(p.id)?.label ?? p.displayName }));
  const available = (models.currentData ?? []).map(m => ({ value: m.id, label: m.displayName }));
  const valid = options.some(p => p.value === choice.providerId) && available.some(m => m.value === choice.model);
  const canSave = valid && !state.isLoading && (initial?.providerId !== choice.providerId || initial?.model !== choice.model);
  const save = async (value: PlaybookModel) => {
    if (state.isLoading) return;
    const result = await update({ playbookCondition: value });
    if (!result.error) onClose?.();
  };
  const skip = () => void save(empty);
  const form = <form className="space-y-3" aria-label="Agent Condition settings" onSubmit={event => {
    event.preventDefault();
    if (canSave) void save(choice);
  }}>
    <Select aria-label="Agent Condition provider" placeholder="Choose a provider" value={choice.providerId}
      options={options} emptyMessage="Enable Claude or Codex first" onChange={providerId => setChoice({ providerId, model: "" })} />
    <Select aria-label="Agent Condition model" placeholder="Choose a model" value={choice.model}
      options={available} disabled={!choice.providerId || models.isFetching} emptyMessage="No available models"
      onChange={model => setChoice({ ...choice, model })} searchable />
    {state.isError && <p role="alert" className="text-xs text-danger">Could not save the model. Try again.</p>}
    <div className="flex justify-end gap-2">
      {onClose ? <Button variant="secondary" disabled={state.isLoading} onClick={skip}>Not now</Button>
        : initial?.model && <Button variant="ghost" disabled={state.isLoading} onClick={skip}>Clear</Button>}
      <Button type="submit" variant="primary" disabled={!canSave}>Save</Button>
    </div>
  </form>;
  return onClose ? <Modal isOpen onClose={skip} className="w-full max-w-md text-primary-900 dark:text-primary-100">
    <ModalHeader onClose={skip}>Agent Condition model</ModalHeader>
    <div className="space-y-4 px-6 pb-6">
      <Muted>Choose a model for Agent Conditions across all playbooks. Rules work without a model. You can change this in Settings → Playbooks.</Muted>
      {form}
    </div>
  </Modal> : form;
}
