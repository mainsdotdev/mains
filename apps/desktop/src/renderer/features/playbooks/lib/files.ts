import { checkPlaybookLinks, isPlaybookFile, PLAYBOOK_FILE_LIMIT, PLAYBOOK_MAX_STEPS, playbookFileType,
  type PlaybookFile, type PlaybookStep } from "@mains/contracts/playbooks";
import { serializeAttachments } from "@/features/workspace/lib/run-helpers";
import { appApi } from "@/lib/transport";
import { addFiles } from "./steps";

export type FileSelection = {
  files: File[];
  kind?: PlaybookFile["kind"];
  replaceId?: string;
  targetId?: string;
  position?: { x: number; y: number };
};

export async function attachFiles(steps: PlaybookStep[], selection: FileSelection, alive: () => boolean) {
  const { files, kind, replaceId, targetId, position } = selection;
  const replacing = steps.find(step => step.id === replaceId);
  if (replaceId && (!replacing || !isPlaybookFile(replacing) || replacing.kind !== kind || files.length !== 1)) {
    throw new Error("Choose one replacement file of the same type");
  }
  if (!replaceId && steps.length + files.length > PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  const prepared = files.map(file => {
    const { kind: type } = playbookFileType(file.name);
    if (kind && kind !== type) throw new Error(kind === "image" ? "Choose an image" : "Choose a PDF, DOC, DOCX or TXT document");
    if (!file.size || file.size > PLAYBOOK_FILE_LIMIT) throw new Error("Choose a non-empty file up to 20 MB");
    return { file, type };
  });

  // Validate all connections and size limits before sending any bytes.
  const planned = prepared.map(({ file, type }) => ({ kind: type, fileId: "", name: file.name, byteSize: file.size }));
  const next = replacing ? steps.map(step => step === replacing ? { ...step, ...planned[0] } : step)
    : addFiles(steps, planned, targetId, position);
  if (replacing) checkPlaybookLinks(next);
  const uploaded: PlaybookFile[] = [];
  for (const item of prepared) {
    const [{ name, data }] = await serializeAttachments([item]);
    if (!alive()) throw new Error("The active backend changed");
    const result = await appApi.playbooks.uploadFile({ name, data });
    if (!result.success) throw new Error(result.error);
    uploaded.push(result.data);
  }
  let index = 0;
  return next.map(step => isPlaybookFile(step) && !step.fileId ? { ...step, ...uploaded[index++] } : step);
}
