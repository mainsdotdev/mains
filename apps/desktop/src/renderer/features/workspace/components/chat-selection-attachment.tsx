import { useState } from "react";
import type { ChatSelection } from "@mains/contracts/chat-mentions";
import { Button } from "@/components/ui";
import { Chat, Edit, Trash } from "@/components/ui/icons";
import { AnnotationAttachment, AnnotationEditor } from "./annotation-attachment";

export function ChatSelectionAttachment<T extends ChatSelection>({ selections, onUpdate, onRemove }: {
  selections: readonly T[];
  onUpdate?: (item: T, text: string) => void;
  onRemove?: (item: T) => void;
}) {
  const [editing, setEditing] = useState<ChatSelection | null>(null);
  if (!selections.length) return null;
  const first = selections[0].text.trim().replace(/\s+/g, " ");
  const summary = selections.length > 1 ? `${selections.length} selections`
    : first.length > 48 ? `${first.slice(0, 47).trimEnd()}…` : first;

  return (
    <AnnotationAttachment icon={Chat} summary={summary} label="Selected text"
      removeAll={onRemove && { label: "Remove selected text", onClick: () => selections.forEach(onRemove) }}
      onClose={() => setEditing(null)}>
      {selections.map((item, index) => (
        <article key={item.id} className={`p-2 ${index ? "border-t border-primary-200/20 dark:border-primary-700/20" : ""}`}>
          {editing?.id === item.id ? (
            <AnnotationEditor aria-label="Edit selected text" rows={Math.min(10, Math.max(3, editing.text.split("\n").length))}
              value={editing.text} onChange={event => setEditing({ id: item.id, text: event.target.value })}
              canSave={!!editing.text.trim()} onSave={() => { onUpdate?.(item, editing.text); setEditing(null); }}
              onCancel={() => setEditing(null)} />
          ) : (
            <div className="flex items-start gap-1">
              <p className="min-w-0 flex-1 select-text whitespace-pre-wrap wrap-anywhere text-s text-primary-900 dark:text-primary-100">{item.text}</p>
              {onUpdate && <Button variant="icon" iconSize="sm" type="button" aria-label={`Edit selection ${index + 1}`}
                onClick={() => setEditing(item)}><Edit className="size-3.5" /></Button>}
              {onRemove && <Button variant="icon" iconSize="sm" type="button" aria-label={`Delete selection ${index + 1}`}
                onClick={() => onRemove(item)}><Trash className="size-3.5" /></Button>}
            </div>
          )}
        </article>
      ))}
    </AnnotationAttachment>
  );
}
