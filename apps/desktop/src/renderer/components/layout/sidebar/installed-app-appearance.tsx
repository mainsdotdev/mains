import { useId, useRef, useState } from "react";
import type { InstalledHtmlApp } from "../../../../shared/html-apps";
import { Button, Input, Modal, ModalHeader, Text, Toggle } from "@/components/ui";

export function InstalledAppAppearance({ app, onClose }: { app: InstalledHtmlApp; onClose: () => void }) {
  const nameId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(app.name);
  const [icon, setIcon] = useState(app.icon ?? null);
  const [alwaysOnTop, setAlwaysOnTop] = useState(app.alwaysOnTop === true);
  const [notifications, setNotifications] = useState(app.notifications === true);
  const [busy, setBusy] = useState<"choose" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trimmedName = name.trim();
  const dirty = trimmedName !== app.name || icon !== (app.icon ?? null) ||
    alwaysOnTop !== (app.alwaysOnTop === true) || notifications !== (app.notifications === true);

  async function chooseIcon() {
    if (busy) return;
    setBusy("choose");
    setError(null);
    try {
      const selection = await window.api.htmlApps.chooseIcon();
      if (!selection.success) setError(selection.error);
      else if (selection.data) setIcon(selection.data);
    } catch {
      setError("Could not choose an app icon.");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (busy || !dirty || !trimmedName) return;
    setBusy("save");
    setError(null);
    try {
      const result = await window.api.htmlApps.saveAppearance(app.id, { name: trimmedName, icon, alwaysOnTop, notifications });
      if (result.success) onClose();
      else setError(result.error);
    } catch {
      setError("Could not save app settings.");
    } finally {
      setBusy(null);
    }
  }

  const close = () => { if (!busy) onClose(); };
  return (
    <Modal isOpen onClose={close} initialFocusRef={nameInput} closeOnEscape={!busy} closeOnBackdrop={!busy}
      className="w-full max-w-sm text-primary-900 dark:text-primary-100">
      <ModalHeader onClose={close}>
        <Text as="h2" size="sm" weight="semibold">App settings</Text>
      </ModalHeader>
      <form className="space-y-5 px-6 pb-6" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="flex items-center gap-4">
          <div className="grid size-16 shrink-0 place-items-center rounded-2xl bg-primary-100 dark:bg-primary-800">
            <img src={icon ?? app.defaultIcon} alt="App icon preview" className="size-14 object-contain" />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void chooseIcon()} isLoading={busy === "choose"} disabled={!!busy}>Choose image</Button>
            {icon && <Button variant="ghost" onClick={() => setIcon(null)} disabled={!!busy}>Use default</Button>}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor={nameId} className="text-sm font-medium">Name</label>
          <Input id={nameId} ref={nameInput} value={name} onChange={(event) => setName(event.target.value)}
            maxLength={120} required disabled={busy === "save"} />
        </div>
        <div>
          <Toggle label="Always on top" enabled={alwaysOnTop} onChange={setAlwaysOnTop} disabled={!!busy} />
          <Toggle label="Allow notifications" enabled={notifications} onChange={setNotifications} disabled={!!busy} />
        </div>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close} disabled={!!busy}>Cancel</Button>
          <Button variant="primary" type="submit" isLoading={busy === "save"} disabled={!!busy || !dirty || !trimmedName}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
