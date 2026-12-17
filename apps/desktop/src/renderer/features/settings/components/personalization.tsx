import { useMemo, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { accountAvatarFileName } from "@mains/contracts/account-avatar";
import { Button, Input, Text, Textarea, toast } from "@/components/ui";
import { useGetAccountQuery, useUpdateAccountMutation } from "@/lib/redux/api/accountApi";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { SETTINGS_SEARCH } from "../lib/settings-search";
import { AccountAvatar } from "./account-avatar";
import {
  SettingsPageShell,
  SettingsSection,
  SettingsRow,
  SettingsDivider,
} from "./settings-layout";

interface PersonalizationFormValues {
  displayName: string;
  email: string;
  company: string;
  jobTitle: string;
  website: string;
  avatarUrl: string;
  bio: string;
}

function formFromAccount(account: Partial<PersonalizationFormValues>): PersonalizationFormValues {
  return {
    displayName: account.displayName ?? "",
    email: account.email ?? "",
    company: account.company ?? "",
    jobTitle: account.jobTitle ?? "",
    website: account.website ?? "",
    avatarUrl: account.avatarUrl ?? "",
    bio: account.bio ?? "",
  };
}

export default function PersonalizationSettings() {
  const { currentData: account, isLoading: loading, error: queryError, refetch } = useGetAccountQuery();
  const [updateAccount] = useUpdateAccountMutation();
  if (!account || queryError) {
    return (
      <SettingsPageShell
        title="Profile"
        isLoading={loading}
        loadingMessage="Loading profile…"
        error={queryError}
        errorMessage="Unable to load your profile"
      />
    );
  }

  return (
    <PersonalizationForm
      key={account.id}
      initialValues={formFromAccount(account)}
      lastSavedAt={account.updatedAt ?? account.createdAt}
      onSubmit={async (changes) => {
        await updateAccount(changes).unwrap();
        await refetch();
      }}
      onRefresh={refetch}
    />
  );
}

interface PersonalizationFormProps {
  initialValues: PersonalizationFormValues;
  lastSavedAt: Date | string | null;
  onSubmit: (form: Partial<PersonalizationFormValues>) => Promise<void>;
  onRefresh: () => void;
}

function PersonalizationForm({ initialValues, lastSavedAt, onSubmit, onRefresh }: PersonalizationFormProps) {
  const [changes, setChanges] = useState<Partial<PersonalizationFormValues>>({});
  const [saving, setSaving] = useState(false);
  const form = { ...initialValues, ...changes };
  const isDirty = Object.keys(changes).length > 0;
  const hasStoredAvatar = !!accountAvatarFileName(form.avatarUrl);

  const handleChange =
    <T extends keyof PersonalizationFormValues>(field: T) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      setChanges((prev) => {
        const next = { ...prev, [field]: value };
        if (value === initialValues[field]) delete next[field];
        return next;
      });
    };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !isDirty) return;

    setSaving(true);
    try {
      await onSubmit(changes);
      setChanges({});
      toast.success("Profile updated");
    } catch (err) {
      toast.error(extractErrorMessage(err, "A problem occurred while saving"));
    } finally {
      setSaving(false);
    }
  };

  const lastSavedLabel = useMemo(() => {
    if (!lastSavedAt) return null;
    const date = new Date(lastSavedAt);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString();
  }, [lastSavedAt]);

  return (
    <form onSubmit={handleSubmit}>
      <SettingsPageShell
        title="Profile"
        headerActions={(
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={onRefresh} disabled={saving}>Refresh</Button>
            <Button type="submit" disabled={!isDirty} isLoading={saving} variant="primary">Save</Button>
          </div>
        )}
      >
        <SettingsSection>
          <SettingsRow
            {...SETTINGS_SEARCH.personalization.displayName}
            description="Your name displayed across the app"
          >
            <Input
              id="displayName"
              aria-label="Display Name"
              maxLength={120}
              value={form.displayName}
              onChange={handleChange("displayName")}
              disabled={saving}
              placeholder="e.g. Alex Smith"
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            {...SETTINGS_SEARCH.personalization.avatarUrl}
            description="Link to your profile picture"
          >
            <div className="flex min-w-0 items-center gap-3">
              <AccountAvatar avatarUrl={form.avatarUrl ? initialValues.avatarUrl : ""} displayName={form.displayName} className="size-9" />
              <Input
                id="avatarUrl"
                aria-label="Avatar URL"
                inputMode="url"
                maxLength={300}
                value={hasStoredAvatar ? "" : form.avatarUrl}
                onChange={handleChange("avatarUrl")}
                disabled={saving}
                placeholder={hasStoredAvatar ? "Replace with a URL" : "https://"}
                className="min-w-0"
              />
              {hasStoredAvatar && (
                <Button variant="ghost" disabled={saving} onClick={() => setChanges((prev) => ({ ...prev, avatarUrl: "" }))}>
                  Remove
                </Button>
              )}
            </div>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title="About you">
          <SettingsRow title="Email" description="Used for notifications">
            <Input
              id="email"
              type="email"
              value={form.email}
              onChange={handleChange("email")}
              disabled={saving}
              placeholder="you@example.com"
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            title="Company"
            description="Your organization or workplace"
          >
            <Input
              id="company"
              value={form.company}
              onChange={handleChange("company")}
              disabled={saving}
              placeholder="e.g. Laurel"
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow title="Job Title" description="Your role or position">
            <Input
              id="jobTitle"
              value={form.jobTitle}
              onChange={handleChange("jobTitle")}
              disabled={saving}
              placeholder="e.g. Product Lead"
            />
          </SettingsRow>
        </SettingsSection>

        <SettingsSection title="Website & bio">
          <SettingsRow
            title="Website"
            description="Your personal or company website"
          >
            <Input
              id="website"
              value={form.website}
              onChange={handleChange("website")}
              disabled={saving}
              placeholder="https://"
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            title="Bio"
            description="Tell us a little about yourself"
          >
            <Textarea
              id="bio"
              className="h-16 w-full resize-none md:w-80"
              value={form.bio}
              onChange={handleChange("bio")}
              disabled={saving}
              placeholder="A short description..."
            />
          </SettingsRow>
        </SettingsSection>

        {lastSavedLabel && <Text as="div" size="xs" tone="subtle">Last saved {lastSavedLabel}</Text>}
      </SettingsPageShell>
    </form>
  );
}


