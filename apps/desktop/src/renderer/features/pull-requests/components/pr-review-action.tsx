import { useId, useRef, useState } from "react";
import type { PrReviewDecision } from "@mains/contracts/pull-requests";
import type { PullRequestDetail } from "@/lib/redux/api/pullRequestsApi";
import { Body, Button, Caption, Modal, ModalHeader, SegmentedTabs, Textarea } from "@/components/ui";
import { usePrActions, usePrDraft } from "../hooks/use-pull-request-actions";

const DECISIONS: { value: PrReviewDecision; label: string; hint: string; placeholder: string }[] = [
  { value: "comment", label: "Comment", hint: "Leave feedback without a decision.", placeholder: "Write your feedback" },
  { value: "approve", label: "Approve", hint: "Approve these changes for merging.", placeholder: "Add a note (optional)" },
  { value: "request_changes", label: "Request changes", hint: "Ask for changes before this is merged.", placeholder: "Describe what needs to change" },
];

/** Whole-PR review of someone else's pull request. Line comments stay in Changes. */
export function PrReviewAction({ detail, active, disabled }: {
  detail: PullRequestDetail; active: boolean; disabled: boolean;
}) {
  const actions = usePrActions();
  const note = usePrDraft();
  const [decision, setDecision] = useState<PrReviewDecision>("comment");
  // The review covers the head that was on screen when it was opened, even if
  // a poll brings in a newer push while the note is being written.
  const [reviewedHead, setReviewedHead] = useState<string>();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const headOid = detail.revision?.headOid;
  const canOpen = detail.state === "open" && detail.viewerDidAuthor === false && !!headOid;
  const selected = DECISIONS.find((option) => option.value === decision)!;
  const submitting = actions.pending?.kind === "submitReview";
  const action = { kind: "submitReview", decision, body: note.text, headOid: reviewedHead ?? "" } as const;
  const close = () => setReviewedHead(undefined);
  const submit = () => {
    const sent = note.capture();
    // The submit button is disabled while busy and would drop focus out of the dialog.
    noteRef.current?.focus();
    return actions.run(action, () => {
      sent.acknowledge();
      setDecision("comment");
      close();
    });
  };

  return <>
    {canOpen && <Button variant="secondary" className="ml-2" disabled={disabled} aria-haspopup="dialog"
      onClick={() => setReviewedHead(headOid)}>Review</Button>}
    <Modal isOpen={active && !!reviewedHead} onClose={close} initialFocusRef={noteRef} aria-describedby={hintId}
      className="w-full max-w-lg">
      <ModalHeader onClose={close}>
        <Body as="h2" weight="medium" className="truncate">Review #{detail.number}</Body>
      </ModalHeader>
      <div className="flex min-h-0 flex-col gap-3 px-6 pb-6">
        <SegmentedTabs semantics="radiogroup" value={decision} onChange={setDecision} options={DECISIONS}
          disabled={submitting} aria-label="Review decision" />
        <Caption as="p" id={hintId} tone="subtle">{selected.hint}</Caption>
        <Textarea ref={noteRef} aria-label="Review note" value={note.text} rows={5} placeholder={selected.placeholder}
          className="max-h-[40vh] min-h-28 resize-y rounded-2xl"
          onChange={(event) => note.edit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
          }} />
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!actions.can(action)} isLoading={submitting}
            onClick={() => { void submit(); }}>{selected.label}</Button>
        </div>
      </div>
    </Modal>
  </>;
}
