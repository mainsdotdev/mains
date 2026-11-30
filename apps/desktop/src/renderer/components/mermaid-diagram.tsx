import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useIsDarkMode } from "@/hooks/use-is-dark-mode";
import { useThemeTokens } from "@/hooks/use-theme-tokens";
import { isHexColor, mixOklab } from "@/lib/color";

const MAX_SOURCE_LENGTH = 50_000;
const CACHE_ITEMS = 64;
const CACHE_BYTES = 8 * 1024 * 1024;
const VIEWPORT_MARGIN = "300px 0px";
const DIAGRAM_TOKENS = [
  "--color-accent",
  "--color-primary",
  "--color-primary-50",
  "--color-primary-100",
  "--color-primary-200",
  "--color-primary-300",
  "--color-primary-600",
  "--color-primary-800",
  "--color-primary-900",
  "--color-primary-950",
] as const;

const DIAGRAM_FONT = "system-ui, sans-serif";
const FLOWCHART_STYLES = `
  .node > rect.basic.label-container:not([rx]),
  .node > rect.basic.label-container[rx="0"] {
    rx: 10px;
    ry: 10px;
  }
  .clusters > .cluster > rect {
    rx: 14px;
    ry: 14px;
  }
  .cluster-label text { font-weight: 600; }
  .edgeLabel rect {
    rx: 4px;
    ry: 4px;
    opacity: 1;
  }
`;

type DiagramImage = {
  src: string;
  alt: string;
  width?: number;
  height?: number;
};

type DiagramListener = (image: DiagramImage | null) => void;
type DiagramJob = { started: boolean; listeners: Set<DiagramListener> };
type DiagramTheme = ReturnType<typeof diagramColors>;

const cachedDiagrams = new Map<string, { image: DiagramImage; bytes: number }>();
const pendingDiagrams = new Map<string, DiagramJob>();
let nextDiagramId = 0;

// Mermaid keeps its site configuration globally, including during async layout.
let renderQueue = Promise.resolve();

function diagramColors(
  tokens: Record<(typeof DIAGRAM_TOKENS)[number], string>,
  darkMode: boolean,
) {
  const background = darkMode ? tokens["--color-primary-950"] || "#0c0c0c" : tokens["--color-primary"] || "#ffffff";
  const surface = darkMode ? tokens["--color-primary-900"] || "#141414" : tokens["--color-primary-100"] || "#f7f7f6";
  const border = darkMode ? tokens["--color-primary-800"] || "#262625" : tokens["--color-primary-200"] || "#d3d3d3";
  const text = darkMode ? tokens["--color-primary-50"] || "#efeeee" : tokens["--color-primary-900"] || "#141414";
  const muted = darkMode ? tokens["--color-primary-300"] || "#b5b5b5" : tokens["--color-primary-600"] || "#6f6e69";
  const accent = tokens["--color-accent"];

  return {
    darkMode,
    background,
    primaryColor: isHexColor(surface) && isHexColor(accent)
      ? mixOklab(surface, accent, darkMode ? 0.18 : 0.08)
      : surface,
    primaryBorderColor: isHexColor(border) && isHexColor(accent)
      ? mixOklab(border, accent, darkMode ? 0.28 : 0.18)
      : border,
    primaryTextColor: text,
    secondaryColor: surface,
    tertiaryColor: surface,
    clusterBkg: surface,
    clusterBorder: border,
    titleColor: muted,
    lineColor: muted,
    arrowheadColor: muted,
    edgeLabelBackground: background,
    useGradient: false,
  };
}

function cacheDiagram(key: string, image: DiagramImage) {
  // Account for the source/theme key and the encoded SVG retained by the cache.
  const bytes = 2 * (key.length + image.src.length + image.alt.length);
  if (bytes > CACHE_BYTES) return;
  cachedDiagrams.set(key, { image, bytes });
  let totalBytes = 0;
  for (const entry of cachedDiagrams.values()) totalBytes += entry.bytes;
  for (const [oldestKey, entry] of cachedDiagrams) {
    if (totalBytes <= CACHE_BYTES && cachedDiagrams.size <= CACHE_ITEMS) break;
    cachedDiagrams.delete(oldestKey);
    totalBytes -= entry.bytes;
  }
}

async function drawDiagram(
  mermaid: typeof import("mermaid").default,
  source: string,
  theme: DiagramTheme,
): Promise<DiagramImage | null> {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    htmlLabels: false,
    suppressErrorRendering: true,
    maxTextSize: MAX_SOURCE_LENGTH,
    theme: "base",
    look: "classic",
    fontFamily: DIAGRAM_FONT,
    fontSize: 14,
    themeVariables: { ...theme, fontSize: "14px" },
    themeCSS: FLOWCHART_STYLES,
    flowchart: {
      wrappingWidth: 208,
      padding: 11,
      nodeSpacing: 36,
      rankSpacing: 36,
      subGraphTitleMargin: { top: 8, bottom: 4 },
    },
    secure: [
      ...(mermaid.mermaidAPI.defaultConfig.secure ?? []),
      "htmlLabels",
      "dompurifyConfig",
      "themeCSS",
    ],
  });

  // Layout needs an attached element. Keep it outside the transcript flow
  // and remove it even when a diagram fails partway through rendering.
  const scratch = document.createElement("div");
  scratch.inert = true;
  scratch.style.cssText = "position:fixed; left:-10000px; visibility:hidden";
  document.body.append(scratch);
  try {
    const { svg } = await mermaid.render(`mains-mermaid-${++nextDiagramId}`, source, scratch);
    const diagram = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    if (diagram.localName !== "svg") return null;
    const [, , width, height] = diagram.getAttribute("viewBox")?.split(/[\s,]+/).map(Number) ?? [];
    return {
      // Display the SVG in image mode so diagram markup stays outside the app DOM.
      src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
      alt: diagram.querySelector("title")?.textContent?.trim() || "Mermaid diagram",
      width: width > 0 ? Math.ceil(width) : undefined,
      height: height > 0 ? Math.ceil(height) : undefined,
    };
  } finally {
    scratch.remove();
  }
}

function requestDiagram(key: string, source: string, theme: DiagramTheme, onImage: DiagramListener) {
  const cached = cachedDiagrams.get(key);
  if (cached) {
    cachedDiagrams.delete(key);
    cachedDiagrams.set(key, cached);
    onImage(cached.image);
    return;
  }

  let job = pendingDiagrams.get(key);
  if (!job) {
    const queued: DiagramJob = { started: false, listeners: new Set() };
    pendingDiagrams.set(key, queued);
    renderQueue = renderQueue.then(async () => {
      if (!queued.listeners.size) return null;
      const { default: mermaid } = await import("mermaid");
      if (!queued.listeners.size) return null;
      queued.started = true;
      return drawDiagram(mermaid, source, theme);
    }).catch(() => null).then((image) => {
      if (pendingDiagrams.get(key) === queued) pendingDiagrams.delete(key);
      if (image) cacheDiagram(key, image);
      for (const listener of queued.listeners) listener(image);
    });
    job = queued;
  }

  const request = job;
  request.listeners.add(onImage);
  return () => {
    request.listeners.delete(onImage);
    // Once Mermaid starts drawing, let it finish and make the result reusable.
    if (!request.started && !request.listeners.size && pendingDiagrams.get(key) === request) {
      pendingDiagrams.delete(key);
    }
  };
}

export function MermaidDiagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === "undefined");
  const darkMode = useIsDarkMode();
  const tokens = useThemeTokens(DIAGRAM_TOKENS);
  const theme = useMemo(() => diagramColors(tokens, darkMode), [tokens, darkMode]);
  const key = useMemo(() => source.length > MAX_SOURCE_LENGTH ? null : JSON.stringify([source, theme]), [source, theme]);
  const [rendered, setRendered] = useState<{ key: string; source: string; image: DiagramImage | null }>();

  useEffect(() => {
    if (!block.current || typeof IntersectionObserver === "undefined") return;
    // scrollMargin also expands the clip of the nested transcript scroller.
    const observer = new IntersectionObserver(([entry]) => setNearViewport(entry.isIntersecting), {
      rootMargin: VIEWPORT_MARGIN,
      scrollMargin: VIEWPORT_MARGIN,
    });
    observer.observe(block.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!key || !nearViewport || rendered?.key === key) return;
    return requestDiagram(key, source, theme, (image) => setRendered({ key, source, image }));
  }, [key, nearViewport, rendered?.key, source, theme]);

  // Keep the old image in place while the same source is redrawn for a new theme.
  const image = rendered?.source === source ? rendered.image : null;
  return (
    <div ref={block}>
      {image && rendered ? (
        <img
          className="mx-auto my-4 block h-auto max-w-full"
          src={image.src}
          alt={image.alt}
          width={image.width}
          height={image.height}
          onError={() => {
            if (cachedDiagrams.get(rendered.key)?.image === image) cachedDiagrams.delete(rendered.key);
            setRendered((current) => current === rendered ? { ...current, image: null } : current);
          }}
        />
      ) : fallback}
    </div>
  );
}
