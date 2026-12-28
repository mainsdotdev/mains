import type { BrowserAnnotation } from "@mains/contracts/browser-annotations";
import { AnnotationAttachment } from "../annotation-attachment";
import { Asterisk } from "@/components/ui/icons";
import { BrowserAnnotationComment, BrowserAnnotationElements } from "../browser-annotation-details";

/** Sent annotations are immutable, per-message context rather than composer state. */
export function PromptBrowserAnnotations({ annotations }: { annotations: BrowserAnnotation[] }) {
  const summary = `${annotations.length} annotation${annotations.length === 1 ? "" : "s"}`;
  return (
    <AnnotationAttachment icon={Asterisk} summary={summary} label="Browser annotations">
      {annotations.map((annotation, index) => (
        <article key={annotation.id} className={`p-2 ${index ? "border-t border-primary-200/20 dark:border-primary-700/20" : ""}`}>
          <BrowserAnnotationElements elements={annotation.elements} />
          <BrowserAnnotationComment comment={annotation.comment} />
        </article>
      ))}
    </AnnotationAttachment>
  );
}
