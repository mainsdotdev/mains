import type { ReactNode } from "react";
import type { DocType } from "@/lib/document-viewer";

export type ArtifactKind = DocType | "app";

const violet = "color-mix(in oklch, var(--color-action) 62%, var(--viz-cat-5))";
const teal = "color-mix(in oklch, var(--viz-cat-1) 55%, var(--viz-cat-3))";
const neutral = "var(--color-primary-500)";

/** `mark` names the format in its own color. `body` is neutral filler that hints at the content. */
const SHEETS: Record<DocType, { tint: string; mark: ReactNode; body: ReactNode }> = {
  docx: {
    tint: "var(--viz-cat-1)",
    mark: <path d="M7 8H20M7 12.5H20M7 17H15" strokeWidth="2.2" />,
    body: <path d="M8 27H40M8 34H40M8 41H40M8 48H28" />,
  },
  xlsx: {
    tint: "var(--viz-cat-3)",
    mark: <path d="M9.5 7H17.5Q20 7 20 9.5V16.5Q20 19 17.5 19H9.5Q7 19 7 16.5V9.5Q7 7 9.5 7ZM7 11H20M7 15H20M13.5 7V19" strokeWidth="1.6" />,
    body: <path d="M8 27H16M23 27H28M35 27H40M8 34H14M23 34H28M35 34H40M8 41H17M23 41H28M35 41H40M8 48H14M23 48H28M35 48H40" />,
  },
  pptx: {
    tint: "var(--viz-cat-2)",
    mark: <path d="M12.5 7.5A6 6 0 1 0 18.5 13.5H12.5ZM15.5 5.5V10.5H20.5A5 5 0 0 0 15.5 5.5Z" fill="currentColor" stroke="none" />,
    body: <path d="M11 54V42M20 54V33M29 54V38M38 54V28" strokeWidth="5" />,
  },
  pdf: {
    tint: "var(--color-danger)",
    mark: <>
      <rect x="6" y="6" width="22" height="12" rx="3" fill="currentColor" stroke="none" />
      <path d="M10 15V9H11.6A1.8 1.8 0 0 1 11.6 12.6H10M15.6 9H16.8A3 3 0 0 1 16.8 15H15.6ZM24.4 9H21.6V15M21.6 12.2H23.9"
        className="stroke-primary" strokeWidth="1.3" />
    </>,
    body: <path d="M8 27H40M8 34H40M8 41H33M8 48H40" />,
  },
  md: {
    tint: neutral,
    mark: <path d="M7 18V8L12 13.5L17 8V18M23.5 8V17.5M20.5 14.8L23.5 18L26.5 14.8" strokeWidth="2" />,
    body: <path d="M8 27H28M8 35H8.01M15 35H40M8 42H8.01M15 42H36M8 49H8.01M15 49H40" />,
  },
  txt: {
    tint: neutral,
    mark: <path d="M7.5 10V7.5H18.5V10M13 7.5V18M10.8 18H15.2" strokeWidth="2" />,
    body: <path d="M8 27H36M8 34H40M8 41H24M8 48H34" />,
  },
  audio: {
    tint: teal,
    mark: <>
      <path d="M11.5 16.5V8.5L19.5 7V15" strokeWidth="1.8" />
      <circle cx="9.5" cy="16.5" r="2.6" fill="currentColor" stroke="none" />
      <circle cx="17.5" cy="15" r="2.6" fill="currentColor" stroke="none" />
    </>,
    body: <path d="M9 36V40M15 32V44M21 27V49M27 33V43M33 29V47M39 35V41" />,
  },
  video: {
    tint: violet,
    mark: <>
      <rect x="5" y="5" width="38" height="26" rx="3" fill="currentColor" stroke="none" />
      <path d="M21.5 13.8V22.2L28.5 18Z" className="fill-primary stroke-primary" strokeWidth="1.6" />
    </>,
    body: <path d="M8 40H40M8 47H26" />,
  },
};

function Sheet({ kind }: { kind: DocType }) {
  const { tint, mark, body } = SHEETS[kind];
  return (
    <svg viewBox="0 0 48 64" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <g className="text-primary-200 dark:text-primary-700" strokeWidth="3">{body}</g>
      <g style={{ color: tint }}>{mark}</g>
    </svg>
  );
}

function AppWindow({ icon }: { icon?: string | null }) {
  return (
    <>
      <svg viewBox="0 0 48 64" fill="none" className="absolute inset-0">
        <path d="M0 13H48" className="stroke-primary-200 dark:stroke-primary-700" />
        <g className="fill-primary-300 dark:fill-primary-600">
          <circle cx="7" cy="6.75" r="1.75" /><circle cx="12.5" cy="6.75" r="1.75" /><circle cx="18" cy="6.75" r="1.75" />
        </g>
        {!icon && <g style={{ color: "var(--color-accent)" }}>
          <rect x="12" y="21" width="24" height="24" rx="7" fill="currentColor" opacity=".16" />
          <path d="M24 26Q24.8 32.2 31 33Q24.8 33.8 24 40Q23.2 33.8 17 33Q23.2 32.2 24 26Z" fill="currentColor" />
        </g>}
      </svg>
      {icon && <img src={icon} alt="" draggable={false} className="absolute inset-x-0 top-4.5 mx-auto size-7.5 object-contain" />}
    </>
  );
}

/** A tilted page rising from the card's bottom edge. The card crops it, so it can lift on hover. */
export function ArtifactThumbnail({ kind, icon }: { kind: ArtifactKind; icon?: string | null }) {
  return (
    <span aria-hidden className="relative h-full w-15 shrink-0">
      <span className="absolute left-3 top-2.5 h-16 w-12 -rotate-5 overflow-hidden rounded-md border-[0.5px] border-primary-200/60 bg-primary shadow-sm transition-transform duration-200 ease-out group-hover/artifact:-translate-y-0.5 motion-reduce:transition-none dark:border-primary-700/40 dark:bg-primary-800">
        {kind === "app" ? <AppWindow icon={icon} /> : <Sheet kind={kind} />}
      </span>
    </span>
  );
}
