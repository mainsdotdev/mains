import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { AssistantSkill } from "@mains/contracts/assistants";
import { Button, Select } from "@/components/ui";
import { Close, Sparkles } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

type SkillListProps = {
  skills: AssistantSkill[];
  disabled: boolean;
  onRemove?: (id: string) => void;
  unavailable?: boolean;
};

export function AssistantSkillPicker({ choices, loading, disabled, onSelect }: {
  choices: AssistantSkill[];
  loading?: boolean;
  disabled: boolean;
  onSelect(id: string): void;
}) {
  return <Select searchable={choices.length >= 5} size="s" aria-label="Add skills" value="" placeholder="Add from library" searchPlaceholder="Search skills"
    dropdownMaxHeight={12} disabled={disabled} onChange={id => { if (id) onSelect(id); }}
    options={choices.map(skill => ({
      value: skill.id, label: skill.name, description: skill.description,
      icon: <Sparkles aria-hidden="true" className="mr-1 size-4 shrink-0 text-primary-500" />,
    }))}
    emptyMessage={loading ? "Loading skills…" : "No additional skills"} />;
}

export function AssistantSkillChips({ skills, disabled, onRemove, unavailable = false }: SkillListProps) {
  return <ul aria-label={unavailable ? "Unavailable skills" : "Selected skills"} className="flex flex-wrap gap-1.5">
    {skills.map(skill => <li key={skill.id} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg bg-primary-100 py-0.5 pl-2 pr-0.5 text-xs text-primary-700 dark:bg-primary-800 dark:text-primary-300">
      <span title={skill.name} className="min-w-0 truncate">{skill.name}</span>
      {onRemove && <Button variant="icon" iconSize="sm" aria-label={`Remove ${skill.name}`} tooltip="Remove skill"
        disabled={disabled} onClick={() => onRemove(skill.id)}><Close aria-hidden="true" /></Button>}
    </li>)}
  </ul>;
}

export function AssistantSkillList({ skills, disabled, onRemove, unavailable = false }: SkillListProps) {
  const viewport = useRef<HTMLUListElement>(null);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const updateScrollFade = useCallback(() => {
    const list = viewport.current;
    if (!list) return;
    const maxScrollTop = list.scrollHeight - list.clientHeight;
    setHasOverflow(maxScrollTop > 1);
    setHasMoreBelow(maxScrollTop - list.scrollTop > 1);
  }, []);

  useLayoutEffect(() => {
    updateScrollFade();
    if (!viewport.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateScrollFade);
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [skills.length, updateScrollFade]);

  // Four 3.5rem rows and three 0.375rem gaps fit in the full viewport.
  return <ul ref={viewport} aria-label={unavailable ? "Unavailable skill list" : "Active skills"} tabIndex={hasOverflow ? 0 : undefined}
    onScroll={updateScrollFade} className={cn(
      "min-h-14 max-h-60.5 space-y-1.5 overflow-y-auto",
      hasMoreBelow && "[mask-image:linear-gradient(to_bottom,black_calc(100%_-_1.25rem),transparent)]",
    )}>
    {skills.map(skill => <li key={skill.id} className={cn(
      "flex h-14 min-w-0 items-center gap-2.5 rounded-xl px-3 py-0.5",
      unavailable ? "bg-primary-950/3 dark:bg-primary/4" : "bg-primary-950/5 dark:bg-primary/7",
    )}>
      <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-primary-950/6 text-primary-600 dark:bg-primary/9 dark:text-primary-300">
        <Sparkles aria-hidden="true" className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p title={skill.name} className="truncate font-medium leading-5">{skill.name}</p>
        {!!skill.description && <p title={skill.description} className="line-clamp-2 wrap-break-word text-xs leading-tight text-primary-600 dark:text-primary-400">
          {skill.description}
        </p>}
      </div>
      {onRemove && <Button variant="icon" iconSize="lg" aria-label={`Remove ${skill.name}`} tooltip="Remove skill"
        disabled={disabled} onClick={() => onRemove(skill.id)}><Close aria-hidden="true" /></Button>}
    </li>)}
  </ul>;
}
