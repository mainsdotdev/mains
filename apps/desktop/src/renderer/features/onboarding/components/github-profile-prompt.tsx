import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { ACCOUNT_AVATAR_ACCEPT, ACCOUNT_AVATAR_MAX_BYTES, isAccountAvatarUrl } from "@mains/contracts/account-avatar";
import type { GitHubCliProfile } from "@mains/contracts/github-cli";
import { Body, Button, Input, Modal, Muted, toast } from "@/components/ui";
import { ArrowUp, Edit } from "@/components/ui/icons";
import { AccountAvatar } from "@/features/settings/components/account-avatar";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useGetAccountQuery, useImportGitHubProfileMutation } from "@/lib/redux/api/accountApi";
import { useGetGitHubCliStatusQuery } from "@/lib/redux/api/gitFlowApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { completeGitHubProfilePrompt } from "@/lib/redux/slices/appSettingsSlice";

export function GitHubProfilePrompt() {
  const completed = useAppSelector((state) => state.appSettings.githubProfilePromptCompleted === true);
  const { currentData: account } = useGetAccountQuery(undefined, { skip: completed });
  const canOffer = account?.canImportGitHubProfile === true && !completed;
  const { currentData: gitHub } = useGetGitHubCliStatusQuery(true, { skip: !canOffer });
  const profile = canOffer && gitHub?.status === "ready" ? gitHub.profile : undefined;
  return profile ? <GitHubProfileForm initialProfile={profile} /> : null;
}

function GitHubProfileForm({ initialProfile }: { initialProfile: GitHubCliProfile }) {
  const titleId = useId();
  const descriptionId = useId();
  const nameId = useId();
  const avatarId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const dispatch = useAppDispatch();
  const [importProfile, { isLoading }] = useImportGitHubProfileMutation();
  const [displayName, setDisplayName] = useState(initialProfile.displayName);
  const [avatarUrl, setAvatarUrl] = useState(initialProfile.avatarUrl);
  const [previewUrl, setPreviewUrl] = useState(initialProfile.avatarUrl);
  const [editingAvatar, setEditingAvatar] = useState(false);
  const [upload, setUpload] = useState<{ name: string; dataUrl: string }>();
  const [readingFile, setReadingFile] = useState(false);
  const busy = isLoading || readingFile;
  const url = avatarUrl.trim();
  const invalidUrl = !!url && !isAccountAvatarUrl(url);

  const dismiss = () => {
    if (!submitting.current) dispatch(completeGitHubProfilePrompt());
  };

  const selectImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.size || file.size > ACCOUNT_AVATAR_MAX_BYTES || !/\.(?:png|jpe?g)$/i.test(file.name)) {
      toast.error("Choose a PNG or JPEG image up to 8 MB.");
      return;
    }
    setReadingFile(true);
    try {
      const dataUrl = await readImage(file);
      setUpload({ name: file.name, dataUrl });
      setAvatarUrl("");
      setPreviewUrl("");
    } catch {
      toast.error("Couldn’t read that image.");
    } finally {
      setReadingFile(false);
    }
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || busy || invalidUrl || !displayName.trim()) return;
    submitting.current = true;
    try {
      await importProfile({
        displayName: displayName.trim(),
        avatarUrl: url,
        ...(upload && { avatarImage: upload.dataUrl.split(",", 2)[1] }),
      }).unwrap();
      dispatch(completeGitHubProfilePrompt());
    } catch (error) {
      toast.error(extractErrorMessage(error, "Couldn’t save your GitHub profile"));
    } finally {
      submitting.current = false;
    }
  };

  return (
    <Modal
      isOpen
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      initialFocusRef={nameRef}
      closeOnBackdrop={false}
      closeOnEscape={!isLoading}
      onClose={dismiss}
      className="w-full max-w-96 overflow-y-auto p-6"
    >
      <form onSubmit={save} className="flex flex-col gap-4">
        <div className="relative self-center">
          <AccountAvatar avatarUrl={upload?.dataUrl ?? previewUrl} displayName={displayName} className="size-20 text-2xl" />
          <Button
            variant="secondary"
            className="absolute -bottom-0.5 -right-0.5 size-7 min-h-0 rounded-full p-0"
            aria-label="Edit profile picture"
            aria-expanded={editingAvatar}
            aria-controls={editingAvatar ? `${avatarId}-editor` : undefined}
            tooltip="Edit profile picture"
            disabled={busy}
            onClick={() => setEditingAvatar((editing) => !editing)}
          >
            <Edit className="size-3.5" aria-hidden />
          </Button>
        </div>
        <div className="text-center">
          <Body as="h2" id={titleId} weight="semibold">Set up your profile</Body>
          <Muted id={descriptionId} size="s" className="mt-1">Start with your GitHub name and photo.</Muted>
        </div>
        {editingAvatar && (
          <div id={`${avatarId}-editor`} className="flex flex-col gap-1.5">
            <label htmlFor={avatarId} className="text-s font-medium text-primary-800 dark:text-primary-200">Avatar URL</label>
            <div className="flex min-w-0 items-center gap-2">
              <Input
                id={avatarId}
                inputMode="url"
                maxLength={300}
                value={avatarUrl}
                hasError={invalidUrl}
                placeholder="https://"
                disabled={busy}
                onChange={(event) => {
                  setAvatarUrl(event.target.value);
                  setUpload(undefined);
                }}
                onBlur={() => setPreviewUrl(invalidUrl ? "" : url)}
              />
              <Input ref={fileRef} variant="bare" type="file" accept={ACCOUNT_AVATAR_ACCEPT}
                aria-label="Choose image file" className="hidden" disabled={busy} onChange={selectImage} />
              <Button
                variant="secondary"
                className="size-9 shrink-0 p-0"
                aria-label="Upload profile picture"
                tooltip="Upload profile picture"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
              >
                <span className="border-b border-current" aria-hidden><ArrowUp className="size-4" /></span>
              </Button>
            </div>
            {upload && (
              <div className="flex min-w-0 items-center justify-between gap-2">
                <Muted className="truncate" size="xs">{upload.name}</Muted>
                <Button variant="bare" className="shrink-0 text-xs text-primary-600 dark:text-primary-400"
                  disabled={busy} onClick={() => setUpload(undefined)}>Remove</Button>
              </div>
            )}
            {invalidUrl && <Muted size="xs">Enter an HTTP or HTTPS image URL.</Muted>}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-s font-medium text-primary-800 dark:text-primary-200">Display name</label>
          <Input ref={nameRef} id={nameId} required maxLength={120} value={displayName}
            disabled={isLoading} onChange={(event) => setDisplayName(event.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={isLoading} onClick={dismiss}>Skip</Button>
          <Button type="submit" variant="primary" isLoading={isLoading}
            disabled={busy || invalidUrl || !displayName.trim()}>Save profile</Button>
        </div>
      </form>
    </Modal>
  );
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Invalid image"));
    reader.readAsDataURL(file);
  });
}
