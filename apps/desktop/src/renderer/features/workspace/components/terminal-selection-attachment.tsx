import { useState } from "react";
import type { TerminalSelection } from "@mains/contracts/terminal";
import { Button } from "@/components/ui";
import { Bash, Edit, Trash } from "@/components/ui/icons";
import { AnnotationAttachment, AnnotationEditor } from "./annotation-attachment";

function lineLabel(count: number) {
  return `${count} line${count === 1 ? "" : "s"}`;
}

/** The same grouped preview is read-only once the prompt has been sent. */
export function TerminalSelectionAttachment<T extends TerminalSelection>({ selections, onUpdate, onRemove }: {
  selections: readonly T[];
  onUpdate?: (item: T, text: string) => void;
  onRemove?: (item: T) => void;
}) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  if (!selections.length) return null;
  const lines = selections.map(item => item.text.split("\n").length);
  const title = selections.length === 1 ? selections[0].title : `${selections.length} terminal selections`;
  const summary = `${title} · ${lineLabel(lines.reduce((total, count) => total + count, 0))}`;

  return (
    <AnnotationAttachment icon={Bash} summary={summary} label="Terminal output"
      removeAll={onRemove && { label: "Remove all terminal output", onClick: () => selections.forEach(onRemove) }}
      onClose={() => setEditing(null)}>
      {selections.map((item, index) => {
        const save = () => {
          if (!editing?.text.trim() || editing.id !== item.id) return;
          onUpdate?.(item, editing.text);
          setEditing(null);
        };
        return (
          <article key={item.id} className={`p-2 ${index ? "border-t border-primary-200/20 dark:border-primary-700/20" : ""}`}>
            <div className="mb-2 flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-xs text-primary-500">{item.title} · {lineLabel(lines[index])}</span>
              {onUpdate && <Button variant="icon" iconSize="sm" type="button" aria-label={`Edit terminal selection ${index + 1}`}
                onClick={() => setEditing({ id: item.id, text: item.text })}><Edit className="size-3.5" /></Button>}
              {onRemove && <Button variant="icon" iconSize="sm" type="button" aria-label={`Delete terminal selection ${index + 1}`}
                onClick={() => onRemove(item)}><Trash className="size-3.5" /></Button>}
            </div>
            {editing?.id === item.id ? (
              <AnnotationEditor aria-label="Edit terminal output" rows={Math.min(10, Math.max(3, lines[index]))}
                className="font-mono text-xs" spellCheck={false} autoCorrect="off" value={editing.text}
                onChange={event => setEditing({ id: item.id, text: event.target.value })}
                canSave={!!editing.text.trim()} onSave={save} onCancel={() => setEditing(null)} />
            ) : (
              <pre className="select-text whitespace-pre-wrap wrap-anywhere font-mono text-xs text-primary-900 dark:text-primary-100">{item.text}</pre>
            )}
          </article>
        );
      })}
    </AnnotationAttachment>
  );
}
