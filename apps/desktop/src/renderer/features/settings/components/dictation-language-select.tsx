import { useEffect, useMemo, useState } from "react";
import type { ServiceResponse } from "@mains/contracts/service-response";
import { Select, toast } from "@/components/ui";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setDictationLanguage } from "@/lib/redux/slices/appSettingsSlice";
import { dictationLanguageLabel } from "../../../../shared/dictation";

const SYSTEM = "system";

export function DictationLanguageSelect() {
  const dispatch = useAppDispatch();
  const language = useAppSelector((state) => state.appSettings.dictationLanguage ?? null);
  const [tags, setTags] = useState<string[]>([]);

  useEffect(() => {
    let current = true;
    void window.api.dictation?.getLanguages().then((response: ServiceResponse<string[]>) => {
      if (!current) return;
      if (response.success) setTags(response.data);
      else toast.error("Could not load the dictation languages.");
    });
    return () => { current = false; };
  }, []);

  const options = useMemo(() => [
    { value: SYSTEM, label: "System language" },
    // Keep the saved choice visible while the list loads.
    ...[...new Set(language ? [...tags, language] : tags)]
      .map((value) => ({ value, label: dictationLanguageLabel(value) }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  ], [language, tags]);

  return (
    <Select
      value={language ?? SYSTEM}
      aria-label="Dictation language"
      options={options}
      searchable
      searchPlaceholder="Search languages"
      onChange={(value) => { dispatch(setDictationLanguage(value === SYSTEM ? null : value)); }}
    />
  );
}
