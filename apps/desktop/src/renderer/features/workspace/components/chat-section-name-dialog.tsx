import { useId, useRef, useState, type FormEvent } from "react";
import { CHAT_SECTION_NAME_MAX_LENGTH } from "@mains/contracts/chat-sections";
import { Button, Input, Modal, ModalHeader, Text } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";

export function ChatSectionNameDialog({ initialName, onSave, onClose }: {
  initialName?: string;
  onSave: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const [name, setName] = useState(initialName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const canSave = !!name.trim() && name.trim() !== initialName;
  const close = () => { if (!savingRef.current) onClose(); };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await onSave(name.trim());
      onClose();
    } catch (failure) {
      setError(extractErrorMessage(failure, "Could not save section"));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return <Modal isOpen onClose={close} closeOnEscape={!saving} closeOnBackdrop={!saving} initialFocusRef={inputRef}
    className="w-full max-w-sm">
    <ModalHeader onClose={close}>
      <Text as="h2" size="base" weight="semibold">{initialName === undefined ? "New section" : "Rename section"}</Text>
    </ModalHeader>
    <form className="flex flex-col gap-3 px-6 pb-5" onSubmit={(event) => void save(event)}>
      <label htmlFor={inputId}><Text as="span" size="s">Section name</Text></label>
      <Input id={inputId} ref={inputRef} value={name} maxLength={CHAT_SECTION_NAME_MAX_LENGTH}
        onChange={(event) => { setName(event.target.value); setError(undefined); }} disabled={saving} />
      {error && <Text size="xs" tone="danger" role="alert">{error}</Text>}
      <div className="mt-1 flex justify-end gap-2">
        <Button variant="secondary" onClick={close} disabled={saving}>Cancel</Button>
        <Button type="submit" variant="primary" isLoading={saving} disabled={!canSave}>
          {initialName === undefined ? "Create section" : "Save"}
        </Button>
      </div>
    </form>
  </Modal>;
}
