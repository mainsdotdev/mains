import { useId, useRef, useState, type FormEvent } from "react";
import type { Assistant, AssistantMemory } from "@mains/contracts/assistants";
import { useSaveAssistantMemoryMutation, useRemoveAssistantMemoryMutation } from "@/lib/redux/api/assistantsApi";
import DeleteConfirmationModal from "@/components/layout/sidebar/delete-confirmation-modal";
import { Button, Checkbox, Input, Label, Select, Text, Textarea } from "@/components/ui";
import { Edit, Trash } from "@/components/ui/icons";
import { plainActivityText } from "@/features/workspace/lib/run-activity";
import { errorText } from "../lib/assistant-ui";
import { AssistantPanelSection } from "./assistant-panel-section";

export function AssistantMemoryPanel({ assistant, memories }: {
    assistant: Assistant;
    memories: AssistantMemory[];
}) {
    const visibilityLabelId = useId();
    const [editing, setEditing] = useState<AssistantMemory | null>(null);
    const [creating, setCreating] = useState(false);
    const [id, setId] = useState("");
    const [title, setTitle] = useState("");
    const [content, setContent] = useState("");
    const [scope, setScope] = useState("assistant");
    const [pinned, setPinned] = useState(false);
    const [failure, setFailure] = useState("");
    const [memoryToRemove, setMemoryToRemove] = useState<AssistantMemory | null>(null);
    const removeTrigger = useRef<HTMLButtonElement>(null);
    const removalPending = useRef(false);
    const [save, saving] = useSaveAssistantMemoryMutation();
    const [remove, removing] = useRemoveAssistantMemoryMutation();
    const visible = memories.filter(m => m.accountId === assistant.accountId &&
        (m.assistantId ? m.assistantId === assistant.id : m.teamId !== null && m.teamId === assistant.teamId));
    const open = (memory: AssistantMemory | null) => {
        setEditing(memory);
        setCreating(!memory);
        setId(memory?.id ?? crypto.randomUUID());
        setTitle(memory?.title ?? "");
        setContent(memory?.content ?? "");
        setScope(!assistant.teamId || memory?.assistantId ? "assistant" : "team");
        setPinned(memory?.pinned ?? false);
        setFailure("");
    };
    async function submit(event: FormEvent) {
        event.preventDefault();
        setFailure("");
        try {
            await save({ id, accountId: assistant.accountId, teamId: assistant.teamId, assistantId: assistant.teamId && scope === "team" ? null : assistant.id, title, content, pinned,
                ...(editing ? { expectedRevision: editing.revision } : {}),
            }).unwrap();
            setCreating(false);
            setEditing(null);
        }
        catch (error) {
            setFailure(errorText(error));
        }
    }
    async function forget() {
        if (!memoryToRemove || removalPending.current) return;
        const { id, revision } = memoryToRemove;
        removalPending.current = true;
        setFailure("");
        try {
            await remove({ accountId: assistant.accountId, id, revision }).unwrap();
            setEditing(current => current?.id === id ? null : current);
        }
        catch (error) {
            setFailure(errorText(error));
        } finally {
            removalPending.current = false;
            setMemoryToRemove(null);
        }
    }
    const failureNotice = failure && <p role="alert" className="text-sm text-danger">{failure}</p>;
    const formOpen = creating || editing !== null;
    return <AssistantPanelSection label="Mate memory" heading="Saved memories"
      action={{ label: "Add memory", disabled: formOpen, onClick: () => open(null) }}>
    {formOpen && <form key={id} aria-label={editing ? "Edit memory" : "Add memory"} onSubmit={submit} className="glass-card space-y-3.5 rounded-2xl p-3.5">
      <label className="flex flex-col gap-1.5">
        <Label as="span">Title</Label>
        <Input autoFocus required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5">
        <Label as="span">Memory</Label>
        <Textarea className="min-h-28 rounded-2xl" required maxLength={6000} value={content} onChange={e => setContent(e.target.value)} />
      </label>
      {assistant.teamId && <div className="flex flex-col gap-1.5">
        <Label as="span" id={visibilityLabelId}>Visible to</Label>
        <Select aria-labelledby={visibilityLabelId} value={scope} disabled={!!editing} onChange={setScope}
          options={[{ value: "team", label: "Whole team" }, { value: "assistant", label: `Only ${assistant.name}` }]} />
      </div>}
      <label className="flex items-center gap-2.5">
        <Checkbox checked={pinned} onChange={setPinned} />
        <Label as="span">Keep in context</Label>
      </label>
      {editing && failureNotice}
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => { setCreating(false); setEditing(null); }}>Cancel</Button><Button type="submit" variant="primary" isLoading={saving.isLoading}>Save memory</Button></div>
    </form>}
    {!editing && failureNotice}
    {!formOpen && !visible.length && <Text tone="subtle" align="center" className="px-4 py-6 leading-relaxed">
      Save something you want {assistant.teamId ? "this team" : assistant.name} to remember.
    </Text>}
    {!editing && visible.map(memory => {
      const attribution = memory.sourceRunId ? `Source conversation ${memory.sourceRunId.slice(0, 8)}` : "Added by you";
      const visibility = memory.assistantId ? "Private note" : "Team memory";
      const preview = (plainActivityText(memory.content) || memory.content).replace(/\s+/g, " ");
      return <article key={memory.id} aria-label={memory.title} className="glass-card min-w-0 space-y-1.5 rounded-2xl px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Text as="h3" weight="medium" className="min-w-0 flex-1 truncate"
            title={`${memory.title} · ${visibility}${memory.pinned ? " · Kept in context" : ""}`}>{memory.title}</Text>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="icon" iconSize="sm" aria-label={`Edit ${memory.title}`} tooltip="Edit memory" onClick={() => open(memory)}>
              <Edit aria-hidden="true" />
            </Button>
            <Button variant="icon" iconSize="sm" aria-label={`Remove ${memory.title}`} tooltip="Remove memory" aria-haspopup="dialog"
              className="enabled:hover:bg-danger/10 enabled:hover:text-danger"
              disabled={removing.isLoading} onClick={event => {
                removeTrigger.current = event.currentTarget;
                setMemoryToRemove(memory);
              }}>
              <Trash aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="flex items-baseline gap-3">
          <Text tone="secondary" className="min-w-0 flex-1 truncate">{preview}</Text>
          <Text as="span" size="xs" tone="subtle" align="right" title={attribution} className="max-w-[45%] shrink-0 truncate">{attribution}</Text>
        </div>
      </article>;
    })}
    <DeleteConfirmationModal isOpen={!!memoryToRemove} isDeleting={removing.isLoading} title="Remove memory?"
      description={memoryToRemove?.assistantId ? "This permanently removes the note from this Mate’s memory." : "This permanently removes the note from the team’s memory."}
      returnFocusRef={removeTrigger} onConfirm={() => void forget()}
      onCancel={() => { if (!removalPending.current) setMemoryToRemove(null); }} />
  </AssistantPanelSection>;
}
