import { lazy, Suspense, useEffect, useRef, useState, type Ref } from "react";
import { playbookFileType, type PlaybookFile } from "@mains/contracts/playbooks";
import { Button, FILE_TYPES, Input } from "@/components/ui";
import { Document, Download, FileIconComponent, Picture } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { appApi, getTransport } from "@/lib/transport";
import type { FileSelection } from "../lib/files";

const PdfDocument = lazy(() => import("@/features/workspace/components/document-viewer/pdf-document")
  .then(module => ({ default: module.PdfDocument })));
const DocumentRenderHost = lazy(() => import("@/features/workspace/components/document-viewer/document-render-host")
  .then(module => ({ default: module.DocumentRenderHost })));

export function FileInput({ ref, kind, replaceId, onFiles }: {
  ref: Ref<HTMLInputElement>;
  kind?: PlaybookFile["kind"];
  replaceId?: string;
  onFiles(selection: FileSelection): void;
}) {
  return <Input ref={ref} type="file" hidden multiple={!replaceId}
    accept={kind === "image" ? FILE_TYPES.IMAGE : kind === "document" ? FILE_TYPES.DOCUMENT : `${FILE_TYPES.IMAGE},${FILE_TYPES.DOCUMENT}`}
    onChange={event => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length) onFiles({ files, kind, replaceId });
    }} />;
}

function formatSize(size: number) {
  if (size < 1024) return size + " B";
  if (size < 1024 ** 2) return Math.ceil(size / 1024) + " KB";
  return (size / 1024 ** 2).toFixed(1) + " MB";
}

function FileLabel({ file }: { file: PlaybookFile }) {
  return <div className="min-w-0 flex-1">
    <p className="truncate text-s font-medium" title={file.name}>{file.name}</p>
    <p className="text-xs text-primary-500">{file.name.split(".").pop()?.toUpperCase()} · {formatSize(file.byteSize)}</p>
  </div>;
}

function FilePreview({ file, compact }: { file: PlaybookFile; compact?: boolean }) {
  const { name, fileId, byteSize, kind } = file;
  const { mimeType } = playbookFileType(name);
  const [preview, setPreview] = useState<{ url: string; text?: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let canceled = false;
    let url: string | undefined;
    const transport = getTransport();
    async function read() {
      const response = await appApi.playbooks.readFile(fileId, compact);
      if (canceled || transport !== getTransport()) return;
      if (!response.success) throw new Error(response.error);
      const binary = atob(response.data.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: response.data.mimeType }));
      setPreview({ url, text: mimeType === "text/plain" ? new TextDecoder().decode(bytes.subarray(0, 65536)) : undefined });
    }
    void read().catch(() => { if (!canceled) setFailed(true); });
    return () => {
      canceled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId, mimeType, compact]);

  const loading = <span className="m-auto text-xs text-primary-500">Loading…</span>;
  const doc = preview && { fileName: name, path: preview.url, byteSize };
  const unavailable = <span className="m-auto text-center text-xs text-primary-500">Preview unavailable</span>;
  const image = failed ? unavailable : preview
    ? <img src={preview.url} draggable={false} alt={name} onError={() => setFailed(true)}
        className="size-full min-h-0 rounded-lg object-contain" /> : loading;
  if (compact) return image;
  return <>
    <div className="flex min-w-0 items-center gap-2">
      <FileLabel file={file} />
      {preview && <a href={preview.url} download={name} aria-label="Download file" title="Download file"
        className="rounded-lg p-2 text-primary-500 hover:bg-primary-100 dark:hover:bg-primary/10"><Download className="size-4" /></a>}
    </div>
    <div className={cn("flex flex-col overflow-hidden rounded-xl bg-primary-50 dark:bg-primary-950",
      mimeType === "application/msword" || failed ? "h-20"
        : mimeType === "text/plain" ? "min-h-20 max-h-[min(35vh,18rem)]" : "h-[min(35vh,18rem)]")}>
      <Suspense fallback={loading}>
        {failed ? unavailable : !doc ? loading : kind === "image" ? image
          : mimeType === "application/pdf" ? <PdfDocument doc={{ ...doc, docType: "pdf" }} zoom={1} />
          : mimeType.endsWith("wordprocessingml.document") ? <DocumentRenderHost doc={{ ...doc, docType: "docx" }} zoom={1} />
          : preview?.text !== undefined ? <pre className="overflow-auto p-3 font-sans text-s leading-5 whitespace-pre-wrap wrap-anywhere">
            {preview.text}{byteSize > 65536 && "…"}
          </pre> : <span className="m-auto text-xs text-primary-500">Download this DOC file to view it.</span>}
      </Suspense>
    </div>
  </>;
}

export function FileCard({ file }: { file: PlaybookFile }) {
  return <div className="flex min-h-0 flex-1 items-center gap-3 rounded-xl bg-primary-50 px-3 dark:bg-primary/5">
    <div className={cn("flex shrink-0 items-center justify-center", file.kind === "image" ? "size-20" : "size-10 rounded-xl bg-primary dark:bg-primary/5")}>
      {file.kind === "image" ? <FilePreview key={file.fileId} file={file} compact />
        : <FileIconComponent fileName={file.name} className="size-6" />}
    </div>
    <FileLabel file={file} />
  </div>;
}

export function FileSettings({ file, onFiles }: { file: PlaybookFile & { id: string }; onFiles(selection: FileSelection): void }) {
  const input = useRef<HTMLInputElement>(null);
  const Icon = file.kind === "image" ? Picture : Document;
  return <>
    <FilePreview key={file.fileId} file={file} />
    <FileInput ref={input} kind={file.kind} replaceId={file.id} onFiles={onFiles} />
    <Button variant="secondary" className="w-full gap-2" onClick={() => input.current?.click()}>
      <Icon className="size-4" />Replace {file.kind}
    </Button>
    <p className="text-xs leading-5 text-primary-500">A copy is saved with the playbook. Only connected Mates and Runs receive this file.</p>
  </>;
}
