import { useEffect, useEffectEvent, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button, DropdownWrapper, Textarea, type TextareaProps } from "@/components/ui";
import { Check, Close } from "@/components/ui/icons";

/** One attachment per group. Drafts open above the composer, sent items below the message. */
export function AnnotationAttachment({ icon: Icon, summary, label, removeAll, onClose, children }: {
  icon: ComponentType<{ className: string }>;
  summary: string;
  label: string;
  removeAll?: { label: string; onClick: () => void };
  onClose?: () => void;
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<"left" | "right">("left");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const editable = !!removeAll;
  const close = () => { setOpen(false); onClose?.(); };
  const dismiss = useEffectEvent(close);

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      trigger.current?.focus();
    };
    const event = editable ? "pointerdown" : "mousedown";
    document.addEventListener(event, outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener(event, outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, editable]);

  const button = (
    <Button ref={trigger} type="button" aria-label={summary} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={event => {
        if (open) return close();
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(rect.left > window.innerWidth - rect.right ? "right" : "left");
        setOpen(true);
      }}
      className={removeAll
        ? "flex min-w-0 items-center gap-2 rounded-xl py-1.5 pl-3 pr-1.5 text-xs text-primary-800 transition-colors dark:text-primary-200"
        : "flex max-w-full button-neutral items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs text-primary-800 dark:text-primary-200"}>
      <Icon className="size-3.5 shrink-0 text-primary-500" />
      <span className="truncate">{summary}</span>
    </Button>
  );
  return <>
    {removeAll ? (
      <div className="glass-input flex max-w-full shrink-0 items-center self-end rounded-xl animate-blur-reveal">
        {button}
        <Button variant="icon" iconSize="xs" type="button" className="mr-1" aria-label={removeAll.label}
          onClick={() => { removeAll.onClick(); close(); }}>
          <Close className="size-3" />
        </Button>
      </div>
    ) : button}
    <DropdownWrapper id={id} isOpen={open} usePortal openUpward={editable} position={position}
      triggerRef={trigger} dropdownRef={panel} matchTriggerWidth={false} minWidth="min-w-0"
      role="dialog" aria-label={label}>
      <div className="max-h-[min(28rem,65vh)] w-[min(25rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-1">
        {open && (typeof children === "function" ? children(close) : children)}
      </div>
    </DropdownWrapper>
  </>;
}

export function AnnotationEditor({ onSave, onCancel, saveLabel, canSave = true, ...props }: TextareaProps & {
  onSave: () => void;
  onCancel: () => void;
  saveLabel?: string;
  canSave?: boolean;
}) {
  return <>
    <Textarea autoFocus {...props} onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        if (canSave) onSave();
      }
    }} />
    <div className="mt-2 flex justify-end gap-1.5">
      <Button type="button" onClick={onCancel}
        className="rounded-lg px-2 text-xs text-primary-500 transition-colors hover:text-primary-900 dark:hover:text-primary-100">Cancel</Button>
      <Button type="button" aria-label={saveLabel} onClick={onSave} disabled={!canSave}
        className="flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-xs text-accent-foreground">
        <Check className="size-3" />Save
      </Button>
    </div>
  </>;
}
