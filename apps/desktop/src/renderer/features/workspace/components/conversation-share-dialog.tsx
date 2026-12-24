import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import {
  CONVERSATION_SHARE_PREVIEW_THEMES,
  DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME,
  type ConversationShare,
} from "@mains/contracts/conversation-share";
import { Body, Button, Caption, Checkbox, ErrorText, Input, Modal, ModalHeader, toast } from "@/components/ui";
import { Check, FileIconComponent, Link } from "@/components/ui/icons";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { appApi } from "@/lib/transport/api";
import { getTransport, onTransportChange } from "@/lib/transport/registry";
import { ConversationShareCard, sharePreviewThemeAt } from "./conversation-share-card";

const fileSize = new Intl.NumberFormat(undefined, { style: "unit", unit: "kilobyte", maximumFractionDigits: 1 });

export function ConversationShareDialog({ runId, onClose, returnFocusRef }: {
  runId: string;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const [transport] = useState(getTransport);
  const [share, setShare] = useState<ConversationShare | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [selectedPosition, setSelectedPosition] = useState<number>();
  const linkPreview = share?.state === "revoking" ? undefined : share?.linkPreview;
  const previewPosition = selectedPosition ?? CONVERSATION_SHARE_PREVIEW_THEMES.indexOf(
    linkPreview?.theme ?? DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME,
  );
  const theme = sharePreviewThemeAt(previewPosition);
  const previewDisabled = busy || share?.state === "pending";
  let shareURL = share?.state === "active" ? share.url : undefined;
  if (shareURL && linkPreview) {
    const themedURL = new URL(shareURL);
    themedURL.searchParams.set("theme", theme);
    shareURL = themedURL.href;
  }
  const { copy, isCopied, reset: resetCopyFeedback } = useCopyToClipboard({
    onError: () => toast.error("Could not copy the link"),
  });
  const cancelRef = useRef<HTMLButtonElement>(null);
  const turnOffRef = useRef<HTMLButtonElement>(null);
  const descriptionId = useId();
  const linkId = useId();
  const confirmationId = useId();
  const read = useCallback(async () => {
    const response = await appApi.runs.getShare(runId, true, true);
    if (!response.success) throw new Error(response.error);
    return response.data;
  }, [runId]);

  useEffect(() => {
    let current = true;
    void read().then((data) => {
      if (current && getTransport() === transport) setShare(data);
    }).catch((failure) => {
      if (current && getTransport() === transport) setError(extractErrorMessage(failure, "Could not load sharing."));
    }).finally(() => {
      if (current && getTransport() === transport) setBusy(false);
    });
    return () => { current = false; };
  }, [read, transport]);

  useEffect(() => onTransportChange(onClose), [onClose]);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  const change = async (action: "publish" | "revoke" | "reload") => {
    if (busy || getTransport() !== transport) return;
    setBusy(true);
    setError(null);
    setConfirming(false);
    resetCopyFeedback();
    try {
      if (action === "publish" && (share?.state === "preview" || share?.state === "pending")) {
        const files = share.state === "preview" ? share.availableFiles?.filter((file) =>
          selectedFiles.get(file.artifactId) === file.version).map(({ artifactId, version }) => ({ artifactId, version })) : undefined;
        const response = await appApi.runs.createShare({
          runId, id: share.id, revision: share.revision, ...(files?.length ? { files } : {}),
          ...(share.state === "preview" && linkPreview ? { previewTheme: theme } : {}),
        });
        if (!response.success) throw new Error(response.error);
      }
      if (action === "revoke" && share && share.state !== "preview") {
        const response = await appApi.runs.revokeShare({ runId, id: share.id });
        if (!response.success) throw new Error(response.error);
        if (getTransport() === transport) toast.success("Share link turned off");
      }
    } catch (failure) {
      if (getTransport() === transport) setError(extractErrorMessage(failure, "Could not change the share link."));
    }
    if (getTransport() !== transport) return;
    try {
      const next = await read();
      if (getTransport() === transport) {
        if (next.state !== "preview") setSelectedFiles(new Map());
        setShare(next);
      }
    } catch (failure) {
      if (getTransport() === transport) {
        setShare(null);
        setError((previous) => previous ?? extractErrorMessage(failure, "Could not load sharing."));
      }
    } finally {
      if (getTransport() === transport) setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} aria-describedby={descriptionId} returnFocusRef={returnFocusRef}
      className="max-h-[calc(100dvh-3rem)] w-full max-w-xl">
      <ModalHeader onClose={onClose}>
        <Body as="h2" size="lg" weight="semibold">Share conversation</Body>
      </ModalHeader>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6 pb-4">
        {linkPreview && !confirming && (
          <fieldset className="min-w-0 shrink-0" disabled={previewDisabled}>
            <Body as="legend" size="s" weight="medium" className="mb-1.5">Link preview</Body>
            <ConversationShareCard title={linkPreview.title ?? "Mains conversation"} position={previewPosition}
              disabled={previewDisabled} onStep={(step) => {
                setSelectedPosition((previous) => (previous ?? previewPosition) + step);
                resetCopyFeedback();
              }} />
            {share?.state === "preview" && linkPreview.title && (
              <Caption as="p" tone="subtle" className="mt-2">The conversation title appears in the public link preview.</Caption>
            )}
          </fieldset>
        )}
        {share?.state === "preview" && !!share.availableFiles?.length && (
          <fieldset className="min-w-0 shrink-0">
            <Body as="legend" size="s" weight="medium" className="mb-1.5">Include files</Body>
            <div className="max-h-[min(20dvh,8rem)] overflow-y-auto overscroll-contain rounded-xl border border-primary-200 dark:border-primary-800">
              {share.availableFiles.map((file) => (
                <label key={file.artifactId}
                  className="flex cursor-pointer items-center gap-2.5 border-b border-primary-200 px-3 py-2 last:border-b-0 hover:bg-primary-200/50 dark:border-primary-800 dark:hover:bg-primary-800/60">
                  <Checkbox checked={selectedFiles.get(file.artifactId) === file.version} disabled={busy}
                    aria-label={file.name} onChange={(checked) => setSelectedFiles((previous) => {
                      const next = new Map(previous);
                      if (checked) next.set(file.artifactId, file.version);
                      else next.delete(file.artifactId);
                      return next;
                    })} />
                  <FileIconComponent fileName={file.name} className="size-4 shrink-0 text-primary-600 dark:text-primary-400" />
                  <Body as="span" size="s" title={file.name} className="min-w-0 flex-1 truncate">{file.name}</Body>
                  <Caption tone="subtle" className="shrink-0">{fileSize.format(file.byteSize / 1000)}</Caption>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {share?.state === "active" && (
          <div className="grid gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <label htmlFor={linkId} className="text-sm font-medium text-primary-900 dark:text-primary-100">Share link</label>
              <Caption tone="subtle">
                Expires {new Date(share.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
              </Caption>
            </div>
            <Input id={linkId} value={shareURL} readOnly onFocus={(event) => event.currentTarget.select()}
              className="truncate py-2.5 inset-ring-1 inset-ring-primary-200 focus:text-clip focus-visible:inset-ring-2 focus-visible:inset-ring-accent dark:inset-ring-primary-800" />
          </div>
        )}
        {share?.state === "pending" && <Body>Link creation is pending. Finish creating the link or turn it off.</Body>}
        {share?.state === "revoking" && <Body>Turning off this link is pending.</Body>}
        {confirming && <Body id={confirmationId}>Turn off access for everyone who has this link?</Body>}
        {error && <ErrorText role="alert">{error}</ErrorText>}
        {busy && <Caption role="status" tone="subtle">{share ? "Updating link…" : "Loading conversation…"}</Caption>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 pb-6">
        <Caption as="p" id={descriptionId} tone="subtle">
          {share?.state === "preview" && !!share.availableFiles?.length
            ? "Anyone with the link can read the chat and selected files."
            : "Anyone with the link can read this copy."}
        </Caption>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {!share && error && <Button disabled={busy} variant="secondary" onClick={() => void change("reload")}>Reload</Button>}
          {confirming && (
            <Button ref={cancelRef} variant="secondary" aria-describedby={confirmationId} onClick={() => {
              setConfirming(false);
              turnOffRef.current?.focus();
            }}>
              Cancel
            </Button>
          )}
          {(share?.state === "pending" || share?.state === "revoking" || share?.state === "active") && (
            <Button ref={turnOffRef} disabled={busy} variant={confirming ? "danger" : "secondary"}
              aria-describedby={confirming ? confirmationId : undefined} onClick={() => {
                if (share.state === "active" && !confirming) setConfirming(true);
                else void change("revoke");
              }}>
              {share.state === "revoking" ? "Retry turning off link" : "Turn off link"}
            </Button>
          )}
          {(share?.state === "preview" || share?.state === "pending") && (
            <Button disabled={busy} variant="primary" leftIcon={<Link aria-hidden="true" className="size-4" />}
              onClick={() => void change("publish")}>
              {share.state === "pending" ? "Finish creating link" : "Create link"}
            </Button>
          )}
          {share?.state === "active" && !confirming && (
            <Button disabled={busy} variant="primary" className="min-w-27"
              leftIcon={isCopied ? <Check aria-hidden="true" className="size-4" /> : <Link aria-hidden="true" className="size-4" />}
              onClick={() => {
                if (getTransport() === transport && shareURL) void copy(shareURL);
              }}>
              {isCopied ? "Copied" : "Copy link"}
            </Button>
          )}
        </div>
      </div>
      <span className="sr-only" role="status">{isCopied ? "Link copied to clipboard." : ""}</span>
    </Modal>
  );
}
