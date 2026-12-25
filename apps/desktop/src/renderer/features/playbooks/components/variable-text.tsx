import { useRef, useState } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import type { PlaybookStep } from "@mains/contracts/playbooks";
import { Button, Input, Textarea } from "@/components/ui";
import { presentVariables, variableOptions } from "../lib/variables";

const SHOW_VARIABLE_PICKER = false;

type Props = {
  step: Extract<PlaybookStep, {kind: "mate" | "run" | "prompt"}>;
  steps: PlaybookStep[];
  mates: Assistant[];
  compact: boolean;
  className: string;
  onChange(step: PlaybookStep): void;
};

export function VariableText({ step, steps, mates, compact, className, onChange }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [range, setRange] = useState<[number, number]>();
  const [field, setField] = useState("");
  const { available, names } = variableOptions(step, steps, mates);
  const showPicker = SHOW_VARIABLE_PICKER && !compact && available.length > 0;
  const text = step.kind !== "prompt" ? step.instructions : step.text;
  const display = presentVariables(text, names);
  const update = (value: string) => {
    const stored = value.replace(/@([\p{Letter}\p{Number}_-]+)\.(result|sources|payload(?:\.[\w.-]+)?)/gu, (token, name, part) => {
      const id = [...names].find(([, alias]) => alias === name)?.[0];
      return id ? `{{${id}.${part}}}` : token;
    });
    onChange(step.kind !== "prompt" ? { ...step, instructions: stored } : { ...step, text: stored });
  };
  const insert = (id: string, key: string) => {
    const [from, to] = range ?? [display.length, display.length];
    const part = key === "payload" && field.trim() ? key + "." + field.trim() : key;
    const token = `@${names.get(id)}.${part} `;
    update(display.slice(0, from) + token + display.slice(to));
    setRange(undefined);
    ref.current?.focus();
    requestAnimationFrame(() => ref.current?.setSelectionRange(from + token.length, from + token.length));
  };
  return <>
    <Textarea ref={ref} aria-label={step.kind !== "prompt" ? "Instructions" : "Prompt text"} value={display} maxLength={6000}
      placeholder={step.kind === "prompt" ? "Set the topic or provide background" : step.kind === "run" ? "Describe the task" : "What should this Mate do?"} className={className}
      onChange={({currentTarget: input}) => {
        if (showPicker) {
          const pos = input.selectionStart;
          setRange(input.value[pos - 1] === "@" ? [pos - 1, pos] : undefined);
        }
        update(input.value);
      }} />
    {showPicker && <>
      <Button variant="ghost" className="self-start text-xs" aria-expanded={!!range} onClick={() => {
        const el = ref.current;
        if (el) setRange(range ? undefined : [el.selectionStart, el.selectionEnd]);
      }}>@ Insert variable</Button>
      {range && <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl bg-primary-50 p-2 dark:bg-primary/5">
        {available.some(s => s.kind === "entry") && <Input aria-label="Webhook field" placeholder="Optional field, e.g. data.customer.name"
          value={field} maxLength={200} onChange={e => setField(e.target.value.replace(/[^\w.-]/g, ""))} />}
        {available.map(s => <div key={s.id} className="flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate px-2 text-s">{names.get(s.id)}</span>
          {(s.kind === "entry" ? ["payload"] : s.kind === "run" ? ["result"] : ["result", "sources"]).map(key =>
            <Button key={key} variant="secondary" className="capitalize" aria-label={`${names.get(s.id)} ${key}`}
              onClick={() => insert(s.id, key)}>{key}</Button>)}
        </div>)}
      </div>}
    </>}
  </>;
}
