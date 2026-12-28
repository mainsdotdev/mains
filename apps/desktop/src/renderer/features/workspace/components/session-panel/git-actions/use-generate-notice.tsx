import { useState, type ReactNode } from "react";
import { useStore } from "react-redux";
import { useNavigate } from "react-router-dom";
import { Alert } from "@/components/ui";
import { getProviderVariantById } from "@/lib/provider-variants";
import type { RootState } from "@/lib/redux";
import { setTextGenerationHintSeen } from "@/lib/redux/slices/appSettingsSlice";

/** Shown once, before the first Generate, so the user knows where its model comes from. */
function GenerateNotice({ providerId, onContinue, onDismiss }: { providerId: string; onContinue: () => void; onDismiss: () => void }) {
  const navigate = useNavigate();
  const agent = getProviderVariantById(providerId);
  return (
    <Alert
      isOpen
      title="Choose the model for Generate"
      description={`Generate uses the provider active in this chat${agent ? `, now ${agent.label}` : ""}. You can set the model and effort for each provider in Settings.`}
      primaryButtonText="Continue"
      secondaryButtonText="Open Settings"
      onPrimary={onContinue}
      onSecondary={() => { onDismiss(); navigate(`/settings?section=${agent?.variant ?? "general"}&setting=text-generation`); }}
      onDismiss={onDismiss}
    />
  );
}

/** Run a Generate action, explaining the setting before the user's first one. */
export function useGenerateNotice(): { notice: ReactNode; generate: (providerId: string, run: () => void) => void } {
  const store = useStore<RootState>();
  const [pending, setPending] = useState<{ providerId: string; run: () => void }>();
  const close = () => { setPending(undefined); store.dispatch(setTextGenerationHintSeen(true)); };
  return {
    generate: (providerId, run) => {
      if (store.getState().appSettings.textGenerationHintSeen) run();
      else setPending({ providerId, run });
    },
    notice: pending && <GenerateNotice providerId={pending.providerId} onDismiss={close}
      onContinue={() => { close(); pending.run(); }} />,
  };
}
