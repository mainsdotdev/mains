import { useId, type ReactNode } from "react";
import { AgentMarkdown } from "@/components/agent-markdown";
import { Text } from "@/components/ui";

export function AssistantCardSection({ title, label, status, as: Container = "section", children }: {
  title: string;
  label?: string;
  status?: string;
  as?: "section" | "li";
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Container aria-label={label} aria-labelledby={Container === "section" && !label ? titleId : undefined}
      className="min-w-0 space-y-1.5 rounded-xl bg-primary-100 p-3.5 dark:bg-primary-950/65">
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <Text as="h3" id={titleId} size="xs" tone="subtle" weight="medium">{title}</Text>
        {status && <Text as="span" size="xs" tone="faint"><span aria-hidden="true">· </span>{status}</Text>}
      </div>
      {children && <div className="min-w-0 space-y-1.5">
        {children}
      </div>}
    </Container>
  );
}

export function AssistantCardReport({ result, evidence }: { result: string | null; evidence: readonly string[] }) {
  return <>
    {result && <AgentMarkdown className="wrap-anywhere text-s [&>.document-paragraph]:leading-relaxed">{result}</AgentMarkdown>}
    {evidence.length > 0 && <Text as="ul" aria-label="Task evidence" size="xs" tone="subtle" className="list-disc space-y-0.5 pl-4">
      {evidence.map((entry, index) => <li key={index} className="wrap-anywhere">{entry}</li>)}
    </Text>}
  </>;
}
