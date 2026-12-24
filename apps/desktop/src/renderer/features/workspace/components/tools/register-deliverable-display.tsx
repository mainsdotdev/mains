import { useMemo } from "react";
import { OUTPUT_IMAGE_EXTENSIONS, type OutputRole } from "@mains/contracts/output-files";
import { Text } from "@/components/ui";
import { Export, FileIconComponent } from "@/components/ui/icons";
import { fileBasename } from "@/lib/file-path";
import { useOpenFileInEditor } from "../../hooks/use-open-file-in-editor";
import { atlasRecord, atlasToolHasError } from "../../lib/atlas-tool-content";
import { coerceToolOutput, toolOutputText } from "../../lib/parse-tool-content";
import { useToolExpansion } from "../../lib/transcript-view-state";
import { ToolImageThumbnail } from "./image-view-display";
import { TOOL_ROW_TEXT, ToolCollapse, ToolHeader, ToolOutputBody, useToolStatus } from "./_shared";

export interface RegisterDeliverableParams {
  path?: string;
  role?: OutputRole;
}

const ROLE_NOUNS: Record<OutputRole, string> = {
  deliverable: "deliverable",
  working: "working file",
  preview: "preview",
};

/** Success carries `{ artifactId, path, role }` as JSON text; a rejection is plain text. */
function parseResult(output: unknown): { path?: string; message: string } {
  const text = toolOutputText(output);
  const record = atlasRecord(coerceToolOutput(text));
  if (typeof record?.path === "string") return { path: record.path, message: "" };
  return { message: text.replace(/^Error:\s*/, "") };
}

export function RegisterDeliverableDisplay({
  params,
  output,
  isCompact = false,
}: {
  params: RegisterDeliverableParams;
  output?: unknown;
  isCompact?: boolean;
}) {
  const [isExpanded, setIsExpanded] = useToolExpansion(false);
  const openFile = useOpenFileInEditor();
  const status = useToolStatus();
  const result = useMemo(() => parseResult(output), [output]);

  const failed = status === "error" || atlasToolHasError(output);
  const canceled = status === "canceled";
  const registered = status === "done" && !failed;

  // The result holds the resolved path; the input may be relative to the run.
  const filePath = result.path ?? params.path ?? "";
  const fileName = fileBasename(filePath);
  const dotIdx = fileName.lastIndexOf(".");
  const extension = dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : undefined;
  const isImage = extension !== undefined && OUTPUT_IMAGE_EXTENSIONS.has(extension);

  const noun = ROLE_NOUNS[params.role ?? "deliverable"] ?? ROLE_NOUNS.deliverable;
  const label = failed
    ? `Could not register ${noun}`
    : canceled
      ? "Registration canceled"
      : `Registered ${noun}`;
  const hasDetails = !!filePath || !!result.message;

  return (
    <div>
      <ToolHeader
        icon={<Export className="size-4" />}
        verb={label}
        hasDetails={hasDetails}
        isExpanded={isExpanded}
        onToggle={() => setIsExpanded((v) => !v)}
        isCompact={isCompact}
      >
        {filePath ? (
          <span
            role="link"
            title={filePath}
            onClick={(e) => {
              e.stopPropagation();
              void openFile(filePath);
            }}
            className={`min-w-0 inline-flex items-center gap-1 text-left cursor-pointer hover:underline decoration-dashed hover:text-primary-950 hover:dark:text-primary ${TOOL_ROW_TEXT}`}
          >
            <FileIconComponent extension={extension} fileName={fileName} className="size-3.5 shrink-0" />
            <span className="truncate">{fileName}</span>
          </span>
        ) : (
          isCompact && <span className={`truncate ${TOOL_ROW_TEXT}`}>{label}</span>
        )}
        {/* Compact rows hide the label, so the tag has to carry a cancellation. */}
        {(failed || (canceled && isCompact)) && (
          <Text as="span" size="xs" tone={failed ? "danger" : "subtle"} className="shrink-0">
            {failed ? "Failed" : "Canceled"}
          </Text>
        )}
      </ToolHeader>

      {hasDetails && (
        <ToolCollapse isExpanded={isExpanded}>
          {registered && isImage && <ToolImageThumbnail path={filePath} fileName={fileName} />}
          <ToolOutputBody as="div" className="space-y-1 font-sans">
            {result.message && (
              <Text as="div" size="s" tone={failed ? "danger" : "inherit"} className="whitespace-pre-wrap wrap-break-word">
                {result.message}
              </Text>
            )}
            {filePath && (
              <Text as="div" size="xs" tone="subtle" className="wrap-anywhere">
                {filePath}
              </Text>
            )}
          </ToolOutputBody>
        </ToolCollapse>
      )}
    </div>
  );
}
