import { useState, type FormEvent } from "react";
import { accountAvatarFileName } from "@mains/contracts/account-avatar";
import { Button, Input, Muted, toast } from "@/components/ui";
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
  const busy = saving || readingFile;
  const { displayName, avatarUrl } = { ...initialValues, ...changes };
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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !isDirty) return;

    setSaving(true);
    try {
      const patch: ProfileChanges = { ...changes };
      if (upload) {
        delete patch.avatarUrl;
        patch.avatarImage = upload.base64;
      }
      await onSave(patch);
      setChanges({});
      setUpload(undefined);
      toast.success("Profile updated");
    } catch (err) {
      toast.error(extractErrorMessage(err, "A problem occurred while saving"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form aria-label="Profile" onSubmit={handleSubmit}>
      <SettingsSection
        title="Profile"
        footerActions={
          <Button type="submit" variant="primary" disabled={busy || !isDirty} isLoading={saving}>Save</Button>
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
          <div className="flex min-w-0 items-center gap-2 md:gap-3">
            <AvatarUploadButton disabled={busy} onReadingChange={setReadingFile} onSelect={setUpload} />
            <AccountAvatar
              avatarUrl={upload?.dataUrl ?? (avatarUrl ? initialValues.avatarUrl : "")}
              displayName={displayName}
              className="size-9"
            />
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
              className="min-w-0"
            />
            {(upload || hasStoredAvatar) && (
              <Button variant="ghost" disabled={busy} onClick={() => upload ? setUpload(undefined) : change("avatarUrl", "")}>
                {upload ? "Undo" : "Remove"}
              </Button>
            )}
          </div>
        </SettingsRow>
      </SettingsSection>
    </form>
  );
}
