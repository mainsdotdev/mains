import { useNavigate } from "react-router-dom";
import { Alert } from "@/components/ui";

/** Shown once, before the first dictation listens in a language the user never chose. */
export function DictationLanguageHint({ onStart, onDismiss }: { onStart: () => void; onDismiss: () => void }) {
  const navigate = useNavigate();
  return (
    <Alert
      isOpen
      title="Dictation uses your system language"
      description="You can choose another language anytime in Settings › General."
      primaryButtonText="Continue"
      secondaryButtonText="Open Settings"
      onPrimary={onStart}
      onSecondary={() => { onDismiss(); navigate("/settings?section=general&setting=dictation-language"); }}
      onDismiss={onDismiss}
    />
  );
}
