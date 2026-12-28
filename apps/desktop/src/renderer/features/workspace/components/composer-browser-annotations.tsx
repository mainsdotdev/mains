import { useState } from "react";
import { Button } from "@/components/ui";
import { Asterisk, Edit, Trash } from "@/components/ui/icons";
import { useComposerContext } from "../hooks/use-composer-context";
import { AnnotationAttachment, AnnotationEditor } from "./annotation-attachment";
import { ImagePreviewModal } from "./image-preview-modal";
import { BrowserAnnotationElements, BrowserAnnotationComment } from "./browser-annotation-details";

/** One compact attachment opens all comment groups, just like the page editor. */
export function ComposerBrowserAnnotations() {
  const { browserSelections, remove, update } = useComposerContext();
  const annotations = browserSelections.filter((selection) => selection.elements?.length);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = annotations.find((annotation) => annotation.id === previewId);
  if (!annotations.length) return null;
  const selectedCount = annotations.reduce((total, annotation) => total + annotation.elements!.length, 0);
  const summary = `${annotations.length} annotation${annotations.length === 1 ? "" : "s"} · ${selectedCount} selected item${selectedCount === 1 ? "" : "s"}`;

  return (
    <>
      <AnnotationAttachment icon={Asterisk} summary={summary} label="Browser annotations"
        removeAll={{ label: "Remove all annotations", onClick: () => annotations.forEach(remove) }}
        onClose={() => setEditing(null)}>
        {close => annotations.map((annotation, index) => {
          const src = annotation.screenshotCaptureName
            ? `mains-capture://cap/${encodeURIComponent(annotation.screenshotCaptureName)}`
            : undefined;
          const save = () => {
            update({ ...annotation, comment: draft.trim() });
            setEditing(null);
          };
          return (
            <article key={annotation.id} className={`p-2 ${index ? "border-t border-primary-200/20 dark:border-primary-700/20" : ""}`}>
              <div className="mb-2 flex items-center gap-2">
                {src && (
                  <Button
                    type="button"
                    aria-label={`Preview annotation ${index + 1}`}
                    onClick={() => { setPreviewId(annotation.id); close(); }}
                    className="h-7 w-10 shrink-0 overflow-hidden rounded-lg border border-primary-200 dark:border-primary-700/40"
                  >
                    <img src={src} alt="Selected browser elements" className="size-full object-cover" draggable={false} />
                  </Button>
                )}
                <span className="min-w-0 flex-1 text-xs text-primary-500">
                  {annotation.elements!.length} selected item{annotation.elements!.length === 1 ? "" : "s"}
                </span>
                <Button
                  variant="icon"
                  iconSize="sm"
                  type="button"
                  aria-label={`Edit annotation ${index + 1}`}
                  onClick={() => { setDraft(annotation.comment || ""); setEditing(annotation.id); }}
                >
                  <Edit className="size-3.5" />
                </Button>
                <Button variant="icon" iconSize="sm" type="button" aria-label={`Delete annotation ${index + 1}`} onClick={() => remove(annotation)}>
                  <Trash className="size-3.5" />
                </Button>
              </div>
              <BrowserAnnotationElements elements={annotation.elements!} />
              {editing === annotation.id ? (
                <div className="mt-3">
                  <AnnotationEditor aria-label={`Comment for annotation ${index + 1}`} value={draft}
                    onChange={event => setDraft(event.target.value)} maxLength={4000} rows={2}
                    placeholder="Add a comment…" className="text-xs" saveLabel="Save comment"
                    onCancel={() => setEditing(null)} onSave={save} />
                </div>
              ) : (
                <BrowserAnnotationComment comment={annotation.comment} />
              )}
            </article>
          );
        })}
      </AnnotationAttachment>
      {preview?.screenshotCaptureName && (
        <ImagePreviewModal
          name={preview.title || "Browser annotation"}
          src={`mains-capture://cap/${encodeURIComponent(preview.screenshotCaptureName)}`}
          onClose={() => setPreviewId(null)}
        />
      )}
    </>
  );
}
