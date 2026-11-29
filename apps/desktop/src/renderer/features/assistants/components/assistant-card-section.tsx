import { useId, type ReactNode } from "react";
import { AgentMarkdown } from "@/components/agent-markdown";
import { Text } from "@/components/ui";
import { cn } from "@/lib/cn";

export function AssistantCardSection({ title, label, status, emphasized, as: Container = "section", children }: {
  title: string;
  label?: string;
  status?: string;
  emphasized?: boolean;
  as?: "section" | "li";
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <Container aria-label={label} aria-labelledby={Container === "section" && !label ? titleId : undefined}
      className={cn("min-w-0 space-y-1.5 rounded-xl px-2.5 py-2.5", emphasized ? "bg-primary-50 dark:bg-primary-800/55" : "bg-primary-100 dark:bg-primary-950/65")}>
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
