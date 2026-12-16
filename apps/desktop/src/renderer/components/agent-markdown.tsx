import { Fragment, memo, PureComponent, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Nodes, Root } from "mdast";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import "katex/dist/katex.min.css";

import { Text } from "@/components/ui";
import { normalizeMathMarkdown, remarkStreamingMath } from "@/lib/math-markdown";
import { remarkStreamingLinks } from "@/lib/streaming-links";
import { markdownRegions, wholeMessage } from "@/lib/streaming-markdown";
import { captureMarkdownSelection } from "@/lib/streaming-selection";
import { rehypeStreamingText } from "@/lib/streaming-text";
import { fileHrefPath, isAbsoluteFilePath, markdownFileUrlTransform } from "@/lib/file-path";

import {
  agentMarkdownComponents,
  MarkdownCodeBlock,
  MarkdownImagePreviewContext,
  type MarkdownImagePreview,
} from "./markdown-components";
import { MermaidDiagram } from "./mermaid-diagram";

const settledMarkdownComponents: Components = {
  ...agentMarkdownComponents,
  pre: ({ node, children }) => {
    const fallback = <MarkdownCodeBlock>{children}</MarkdownCodeBlock>;
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return fallback;
    const { className } = code.properties;
    if (!Array.isArray(className) || !className.includes("language-mermaid")) return fallback;
    const source = code.children[0];
    return source?.type === "text" && source.value.trim()
      ? <MermaidDiagram source={source.value} fallback={fallback} />
      : fallback;
  },
};

// Trim Markdown padding before URL encoding so escaped filename spaces survive.
function remarkTrimLocalImagePaths() {
  function visit(node: Nodes): void {
    if (node.type === "image" || node.type === "definition") {
      const url = node.url.trim();
      if (url !== node.url && isAbsoluteFilePath(fileHrefPath(url))) node.url = url;
    }
    if ("children" in node) node.children.forEach(visit);
  }
  return (tree: Root) => visit(tree);
}

/** The assistant renderer shared by settled and streaming report artifacts. */
export function AgentMarkdown({
  children,
  className,
  isStreaming = false,
  onImagePreview,
}: {
  children: string;
  className?: string;
  isStreaming?: boolean;
  onImagePreview?: (image: MarkdownImagePreview) => void;
}): ReactNode {
  const host = useRef<HTMLDivElement>(null);
  const source = useMemo(() => normalizeMathMarkdown(children), [children]);
  return (
    // KaTeX display nodes are direct Markdown children, unlike paragraphs and
    // list items that already route through Text. Own the base tone here so
    // those generated spans inherit the correct light/dark foreground.
    <Text ref={host} as="div" size="sm" className={className}>
      <MarkdownImagePreviewContext.Provider value={onImagePreview}>
        <MarkdownBody host={host} source={source} streaming={isStreaming} />
      </MarkdownImagePreviewContext.Provider>
    </Text>
  );
}

const MarkdownRegion = memo(function MarkdownRegion({ source, streaming, tail }: {
  source: string;
  streaming: boolean;
  tail: boolean;
}) {
  // On reopening a long live report, completed regions arrive fully formed.
  // Fade new words in the tail only. Keep those spans mounted when it closes
  // so crossing a boundary doesn't disturb an animation or a text selection.
  const [beganAsTail] = useState(tail);
  const fadeWords = streaming && (beganAsTail || tail);
  return (
    <ReactMarkdown
      urlTransform={markdownFileUrlTransform}
      components={streaming ? agentMarkdownComponents : settledMarkdownComponents}
      remarkPlugins={[
        remarkGfm,
        remarkMath,
        ...(streaming && tail ? [remarkStreamingLinks] : []),
        ...(streaming ? [remarkStreamingMath] : []),
        remarkTrimLocalImagePaths,
      ]}
      rehypePlugins={[...(fadeWords ? [rehypeStreamingText] : []), rehypeKatex]}
    >
      {source}
    </ReactMarkdown>
  );
});

interface BodyProps {
  host: RefObject<HTMLDivElement | null>;
  source: string;
  streaming: boolean;
}

class MarkdownBody extends PureComponent<BodyProps, typeof wholeMessage> {
  state = wholeMessage;

  static getDerivedStateFromProps({ source, streaming }: BodyProps, previous: typeof wholeMessage) {
    const next = markdownRegions(source, streaming, previous);
    return next === previous ? null : next;
  }

  getSnapshotBeforeUpdate(prev: BodyProps, plan: typeof wholeMessage) {
    if (!prev.streaming || (this.props.streaming && plan.starts.length <= this.state.starts.length)) return null;
    return captureMarkdownSelection(this.props.host.current);
  }

  componentDidUpdate(_prev: BodyProps, _plan: typeof wholeMessage, restore: ReturnType<typeof captureMarkdownSelection>) {
    restore?.();
  }

  render() {
    const { source, streaming } = this.props;
    const { starts } = this.state;
    return starts.map((start, index) => (
      <Fragment key={start}>
        {index > 0 && "\n"}
        <MarkdownRegion
          source={source.slice(start, starts[index + 1])}
          streaming={streaming}
          tail={index === starts.length - 1}
        />
      </Fragment>
    ));
  }
}
