import type { SelectOption } from "@/components/ui";

const voiceGroups = {
  French: ["aube", "rivage"],
  "English (United Kingdom)": ["arbor", "vale"],
  "English (United States)": ["maple", "cove", "sol", "bubbie", "spruce", "ember", "juniper", "breeze"],
  German: ["sonna", "miko"],
  Hindi: ["neer", "leher"],
  Japanese: ["himari", "rindo"],
  Korean: ["haetsal", "hanul"],
  "Portuguese (Brazil)": ["viola", "rio"],
  "Spanish (Argentina)": ["tonada", "faro"],
  "Spanish (Mexico)": ["arrullo", "tinta"],
};

export function groupCodexVoiceOptions(options: readonly SelectOption[]): SelectOption[] {
  const available = new Map(options.map((option) => [option.value, option]));
  const idsByName = new Map(options.map((option) => [
    option.label.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase(),
    option.value,
  ]));
  const grouped = new Map<string, SelectOption[]>();
  function add(option: SelectOption, fallback: string) {
    const group = option.group || fallback;
    const choices = grouped.get(group) ?? [];
    choices.push({ ...option, group });
    grouped.set(group, choices);
  }
  for (const [group, voices] of Object.entries(voiceGroups)) {
    for (const voice of voices) {
      const option = available.get(voice) ?? available.get(idsByName.get(voice) ?? "");
      if (!option) continue;
      add(option, group);
      available.delete(option.value);
    }
  }
  for (const option of available.values()) {
    add(option, "Other voices");
  }
  return Array.from(grouped.values()).flat();
}
