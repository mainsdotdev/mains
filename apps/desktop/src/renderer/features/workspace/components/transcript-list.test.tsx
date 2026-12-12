// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, memo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TranscriptList, type TranscriptListRow } from "./transcript-list";
import { createTranscriptViewCache, TranscriptItemScope, TranscriptViewProvider, useToolExpansion } from "../lib/transcript-view-state";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Body({ id }: { id: string }) {
  const [expanded, setExpanded] = useToolExpansion();
  return <button onClick={() => setExpanded((value) => !value)}>{id}{expanded ? " open" : " closed"}</button>;
}

function setup() {
  const scroll = createRef<HTMLDivElement>();
  const view = createTranscriptViewCache().get("run");
  const rows: TranscriptListRow[] = Array.from({ length: 100 }, (_, index) => ({
    id: `r-${index}`, groupIndex: index,
    render: () => <TranscriptItemScope id={`r-${index}`}><Body id={`body-${index}`} /></TranscriptItemScope>,
  }));
  const result = render(<TranscriptViewProvider view={view}><div ref={scroll}>
    <TranscriptList rows={rows} onResize={() => {}} />
  </div></TranscriptViewProvider>);
  return { ...result, view, scroll };
}

describe("transcript list", () => {
  it("keeps memoized tool bodies asleep during unrelated transcript updates", () => {
    const cache = createTranscriptViewCache();
    const renders = vi.fn();
    const Tool = memo(function Tool({ id }: { id: string }) {
      const [expanded, setExpanded] = useToolExpansion();
      renders(id);
      return <button onClick={() => setExpanded(true)}>{id}{expanded ? " open" : " closed"}</button>;
    });
    const tree = (runId: string, firstRow = "r-0") => (
      <TranscriptViewProvider view={cache.get(runId)}>
        <TranscriptList onResize={() => {}} rows={Array.from({ length: 100 }, (_, index) => {
          const id = `r-${index}`;
          return { id, render: () => <TranscriptItemScope id={index === 0 ? firstRow : id}><Tool id={id} /></TranscriptItemScope> };
        })} />
      </TranscriptViewProvider>
    );
    const view = render(tree("first"));
    renders.mockClear();
    view.rerender(tree("first"));
    expect(renders).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("r-0 closed"));
    expect(screen.getByText("r-0 open")).toBeTruthy();
    view.rerender(tree("first", "replacement"));
    expect(screen.getByText("r-0 closed")).toBeTruthy();
    view.rerender(tree("second"));
    expect(screen.getByText("r-0 closed")).toBeTruthy();
    view.rerender(tree("first"));
    expect(screen.getByText("r-0 open")).toBeTruthy();
  });

  it("keeps every loaded message and tool body mounted while scrolling", () => {
    const { container, scroll } = setup();
    expect(container.querySelectorAll("button")).toHaveLength(100);
    fireEvent.click(screen.getByText("body-0 closed"));
    const first = screen.getByText("body-0 open");
    const last = screen.getByText("body-99 closed");
    act(() => { scroll.current!.scrollTop = 8400; fireEvent.scroll(scroll.current!); });
    expect(first.isConnected).toBe(true);
    expect(last.isConnected).toBe(true);
    expect(container.querySelectorAll("button")).toHaveLength(100);
    act(() => { scroll.current!.scrollTop = 0; fireEvent.scroll(scroll.current!); });
    expect(screen.getByText("body-0 open")).toBe(first);
    expect(container.querySelector('[data-history-id="r-99"]')?.getAttribute("data-group-index")).toBe("99");
  });

  it("reports content resizing without changing row heights or the scroll offset", () => {
    let resize!: ResizeObserverCallback;
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    const onResize = vi.fn();
    const scroll = createRef<HTMLDivElement>();
    const result = render(<div ref={scroll}><TranscriptList onResize={onResize} rows={[
      { id: "message", render: () => <p>Message</p> },
    ]} /></div>);
    scroll.current!.scrollTop = 250;
    act(() => resize([], {} as ResizeObserver));
    expect(onResize).toHaveBeenCalledOnce();
    expect(scroll.current!.scrollTop).toBe(250);
    expect((result.container.querySelector('[data-history-id="message"]') as HTMLElement).style.height).toBe("");
    result.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
