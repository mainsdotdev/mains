import { useState, type FormEvent } from "react";
import { accountAvatarFileName } from "@mains/contracts/account-avatar";
import DeleteConfirmationModal from "@/components/layout/sidebar/delete-confirmation-modal";
import { Button, Input, Muted, toast } from "@/components/ui";
import { Close } from "@/components/ui/icons";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useGetAccountQuery, useUpdateAccountMutation, type Account, type UpdateAccountPayload } from "@/lib/redux/api";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { AccountAvatar } from "./account-avatar";
import { AvatarUploadButton, type AvatarUpload } from "./avatar-upload-button";
import { SettingsDivider, SettingsRow, SettingsSection } from "./settings-layout";

type ProfileValues = Pick<Account, "displayName" | "avatarUrl">;
type ProfileChanges = Pick<UpdateAccountPayload, "displayName" | "avatarUrl" | "avatarImage">;

export function ProfileSection() {
  const { currentData: account, isLoading, refetch } = useGetAccountQuery();
  const [updateAccount] = useUpdateAccountMutation();

  if (!account) {
    return (
      <SettingsSection title="Profile">
        <div className="flex items-center justify-between gap-3 py-3">
          <Muted>{isLoading ? "Loading profile…" : "Unable to load your profile"}</Muted>
          {!isLoading && <Button variant="ghost" onClick={() => refetch()}>Retry</Button>}
        </div>
      </SettingsSection>
    );
  }

  return (
    <ProfileForm
      key={account.id}
      initialValues={{ displayName: account.displayName ?? "", avatarUrl: account.avatarUrl ?? "" }}
      onSave={async (changes) => {
        await updateAccount(changes).unwrap();
        await refetch();
      }}
    />
  );
}

function ProfileForm({ initialValues, onSave }: {
  initialValues: ProfileValues;
  onSave: (changes: ProfileChanges) => Promise<void>;
}) {
  const [changes, setChanges] = useState<Partial<ProfileValues>>({});
  const [upload, setUpload] = useState<AvatarUpload>();
  const [readingFile, setReadingFile] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removal, setRemoval] = useState<"picture" | "form" | null>(null);
  const busy = saving || readingFile;
  const { displayName, avatarUrl } = { ...initialValues, ...changes };
  const picture = upload?.dataUrl ?? (avatarUrl ? initialValues.avatarUrl : "");
  const hasStoredAvatar = !!accountAvatarFileName(avatarUrl);
  const isDirty = !!upload || Object.keys(changes).length > 0;
  const search = SETTINGS_SEARCH.general;

  function change(field: keyof ProfileValues, value: string) {
    setChanges((prev) => {
      const next = { ...prev, [field]: value };
      if (value === initialValues[field]) delete next[field];
      return next;
    });
  }

  async function save(patch: ProfileChanges) {
    if (busy) return;
    setSaving(true);
    try {
      await onSave(patch);
      if (removal !== "picture") {
        setChanges({});
        setUpload(undefined);
      }
      setRemoval(null);
      toast.success(removal ? "Profile picture removed" : "Profile updated");
    } catch (err) {
      toast.error(extractErrorMessage(err, "A problem occurred while saving"));
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !isDirty || removal) return;

    const patch: ProfileChanges = { ...changes };
    if (upload) {
      delete patch.avatarUrl;
      patch.avatarImage = upload.base64;
    } else if (initialValues.avatarUrl && !avatarUrl.trim()) {
      setRemoval("form");
      return;
    }
    void save(patch);
  }

  function confirmRemoval() {
    if (upload) {
      setUpload(undefined);
      setRemoval(null);
      return;
    }
    void save(removal === "form" ? { ...changes, avatarUrl: "" } : { avatarUrl: "" });
  }

  return (
    <form aria-label="Profile" onSubmit={handleSubmit}>
      <SettingsSection
        title="Profile"
        footerActions={
          <Button type="submit" variant="primary" disabled={busy || !isDirty} isLoading={saving && !removal}>Save</Button>
        }
      >
        <SettingsRow {...search.displayName} description="Your name displayed across the app">
          <Input
            id="displayName"
            aria-label={search.displayName.title}
            maxLength={120}
            value={displayName}
            onChange={(event) => change("displayName", event.target.value)}
            disabled={saving}
            placeholder="e.g. Alex Smith"
          />
        </SettingsRow>
        <SettingsDivider />
        <SettingsRow {...search.avatarUrl} description="Upload a picture or enter an image URL">
          <div className="flex min-w-0 items-center gap-1">
            <AvatarUploadButton variant="bare" disabled={busy} onReadingChange={setReadingFile} onSelect={setUpload} />
            <span className="relative shrink-0">
              <AccountAvatar avatarUrl={picture} displayName={displayName} className="size-9" />
              {picture && (
                <Button
                  variant="bare"
                  aria-label="Remove profile picture"
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => setRemoval("picture")}
                  className="absolute right-0 top-0 grid size-9 place-items-center rounded-full bg-primary-950/70 text-primary opacity-0 enabled:hover:opacity-100 focus-visible:opacity-100 disabled:opacity-0 pointer-coarse:-right-1 pointer-coarse:-top-1 pointer-coarse:size-5 pointer-coarse:opacity-100"
                >
                  <Close className="size-5 pointer-coarse:size-4" aria-hidden />
                </Button>
              )}
            </span>
            <Input
              id="avatarUrl"
              aria-label={search.avatarUrl.title}
              inputMode="url"
              maxLength={300}
              value={upload || hasStoredAvatar ? "" : avatarUrl}
              onChange={(event) => {
                setUpload(undefined);
                change("avatarUrl", event.target.value);
              }}
              disabled={busy}
              placeholder={upload?.name ?? (hasStoredAvatar ? "Replace with a URL" : "https://")}
              className="ml-1 min-w-0 md:ml-2"
            />
          </div>
        </SettingsRow>
      </SettingsSection>
      <DeleteConfirmationModal
        isOpen={removal !== null}
        isDeleting={saving}
        title={upload ? "Discard selected picture?" : "Remove profile picture?"}
        description={upload
          ? "Your saved profile picture will stay the same."
          : "This will remove the picture from your profile immediately."}
        onConfirm={confirmRemoval}
        onCancel={() => setRemoval(null)}
      />
    </form>
  );
}
