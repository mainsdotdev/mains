import { useId, useSyncExternalStore, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { localFileReference } from "@mains/contracts/local-file-reference";
import { AgentMarkdown } from "@/components/agent-markdown";
import { Button, Text, toast } from "@/components/ui";
import { useReplicaView } from "@/hooks/use-replica-view";
import { cn } from "@/lib/cn";
import { fileBasename, isAbsoluteFilePath, markdownFileUrlTransform } from "@/lib/file-path";
import { useCapabilities } from "@/lib/platform";
import { getTransport, onTransportChange } from "@/lib/transport";

const sectionSurfaceClassName = "rounded-xl bg-primary-100 p-3.5 dark:bg-primary-950/65";
const evidenceLinkClassName = "document-link wrap-anywhere underline underline-offset-2";

export function AssistantCardSection({ title, label, status, as: Container = "section", headingAbove = false, children }: {
  title: string;
  label?: string;
  status?: string;
  as?: "section" | "li";
  headingAbove?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Container aria-label={label} aria-labelledby={Container === "section" && !label ? titleId : undefined}
      className={cn("min-w-0 space-y-1.5", !headingAbove && sectionSurfaceClassName)}>
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <Text as="h3" id={titleId} size={headingAbove ? "s" : "xs"} tone="subtle" weight="medium">{title}</Text>
        {status && <Text as="span" size="xs" tone="faint"><span aria-hidden="true">· </span>{status}</Text>}
      </div>
      {children && <div className={cn("min-w-0 space-y-1.5", headingAbove && sectionSurfaceClassName)}>
        {children}
      </div>}
    </Container>
  );
}

export function AssistantCardReport({ result, evidence }: { result: string | null; evidence: readonly string[] }) {
  const { revealInFolder } = useCapabilities();
  const replica = useReplicaView();
  const transport = useSyncExternalStore(onTransportChange, getTransport, getTransport);
  const canRevealFile = revealInFolder && transport.kind === "ipc" && !replica;

  return <>
    {result && <AgentMarkdown className="wrap-anywhere text-s [&>.document-paragraph]:leading-relaxed">{result}</AgentMarkdown>}
    {evidence.length > 0 && <Text as="ul" aria-label="Task evidence" className="list-disc space-y-0.5 pl-4 font-sans leading-relaxed">
      {evidence.map((entry, index) => <li key={index} className="wrap-anywhere">
        <ReportEvidence entry={entry} canRevealFile={canRevealFile} />
      </li>)}
    </Text>}
  </>;
}

function ReportEvidence({ entry, canRevealFile }: { entry: string; canRevealFile: boolean }) {
  const reference = entry.trim().replace(/^`(.+)`$/, "$1");
  const filePath = /^file:/i.test(reference) ? localFileReference(reference)?.path : reference;
  if (filePath && isAbsoluteFilePath(filePath)) return <ReportFile path={filePath} canReveal={canRevealFile} />;

  return <ReactMarkdown remarkPlugins={[remarkGfm]} allowedElements={["a"]} unwrapDisallowed
    urlTransform={markdownFileUrlTransform} components={{
      a: ({ href, children }) => {
        const path = href && localFileReference(href)?.path;
        if (path && isAbsoluteFilePath(path)) return <ReportFile path={path} canReveal={canRevealFile} />;
        if (!href || !/^https?:\/\//i.test(href) || !URL.canParse(href)) return <>{children}</>;
        return <a href={href} target="_blank" rel="noopener noreferrer" className={evidenceLinkClassName}>{children}</a>;
      },
    }}>
    {entry}
  </ReactMarkdown>;
}

function ReportFile({ path, canReveal }: { path: string; canReveal: boolean }) {
  const name = fileBasename(path);
  if (!canReveal) return name;

  return <Button variant="bare" aria-label={`Show ${name} in folder`} className={cn(evidenceLinkClassName, "text-left")}
    onClick={() => void window.api.shell.showItemInFolder(path).catch(() => toast.error(`Could not show ${name} in its folder`))}>
    {name}
  </Button>;
}
