import { getDocument, GlobalWorkerOptions, TextLayer, type RenderTask } from "pdfjs-dist";

const assets = "/assets/pdf/";
const maxCanvasPixels = 16_777_216;
GlobalWorkerOptions.workerSrc = `${assets}worker.mjs`;

export async function renderPdf(container: HTMLElement, data: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
  signal.throwIfAborted();
  const loading = getDocument({
    data,
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
    canvasMaxAreaInBytes: maxCanvasPixels * 4,
  });
  let renderTask: RenderTask | undefined;
  let textLayer: TextLayer | undefined;
  let observer: ResizeObserver | undefined;
  const close = () => {
    observer?.disconnect();
    renderTask?.cancel();
    textLayer?.cancel();
    void loading.destroy().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  const pdf = await loading.promise.catch((error: unknown) => {
    signal.removeEventListener("abort", close);
    close();
    throw error;
  });
  signal.throwIfAborted();

  const previous = document.createElement("button");
  previous.type = "button";
  previous.textContent = "Previous";
  const next = document.createElement("button");
  next.type = "button";
  next.textContent = "Next";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const toolbar = document.createElement("nav");
  toolbar.className = "pdf-page-controls";
  toolbar.setAttribute("aria-label", "PDF pages");
  toolbar.append(previous, status, next);
  const viewportElement = document.createElement("div");
  container.replaceChildren(toolbar, viewportElement);

  let pageNumber = 1;
  let generation = 0;
  let width = 0;
  async function draw() {
    const current = ++generation;
    const number = pageNumber;
    const available = viewportElement.clientWidth;
    if (available === 0 || signal.aborted) return;
    width = available;
    renderTask?.cancel();
    textLayer?.cancel();
    previous.disabled = number === 1;
    next.disabled = number === pdf.numPages;
    status.textContent = `Page ${number} of ${pdf.numPages}`;
    try {
      const page = await pdf.getPage(number);
      if (signal.aborted || current !== generation) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: available / base.width });
      const scale = Math.min(devicePixelRatio || 1, 2, Math.sqrt(maxCanvasPixels / (viewport.width * viewport.height)));
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.width = Math.max(1, Math.floor(viewport.width * scale));
      canvas.height = Math.max(1, Math.floor(viewport.height * scale));
      const pageElement = document.createElement("div");
      pageElement.className = "shared-pdf-page";
      pageElement.style.width = `${viewport.width}px`;
      pageElement.style.height = `${viewport.height}px`;
      pageElement.setAttribute("aria-label", `Page ${number}`);
      const selectable = document.createElement("div");
      selectable.className = "document-text-layer";
      selectable.style.setProperty("--total-scale-factor", String(viewport.scale * viewport.userUnit));
      renderTask = page.render({ canvas, viewport, transform: [scale, 0, 0, scale, 0, 0] });
      textLayer = new TextLayer({ textContentSource: page.streamTextContent(), container: selectable, viewport });
      await Promise.all([renderTask.promise, textLayer.render().catch(() => {})]);
      if (signal.aborted || current !== generation) return;
      pageElement.append(canvas, selectable);
      viewportElement.replaceChildren(pageElement);
    } catch {
      if (signal.aborted || current !== generation) return;
      viewportElement.textContent = "This PDF page could not be displayed.";
    }
  }

  const navigate = (direction: number) => {
    const target = pageNumber + direction;
    if (target < 1 || target > pdf.numPages) return;
    pageNumber = target;
    container.scrollTop = 0;
    void draw();
  };
  previous.addEventListener("click", () => navigate(-1));
  next.addEventListener("click", () => navigate(1));
  observer = new ResizeObserver(() => {
    if (viewportElement.clientWidth !== width) void draw();
  });
  observer.observe(viewportElement);
  await draw();
}
