const SVG = "http://www.w3.org/2000/svg";
const controlProperties = [
  "background-color", "border", "border-bottom", "border-radius", "box-shadow", "color",
  "fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity",
  "display", "align-items", "justify-content", "place-items", "flex-shrink",
  "font", "line-height", "width", "height", "min-width", "padding", "box-sizing",
  "position", "inset", "opacity", "rotate", "transform", "object-fit",
  "margin", "mask-image", "clip-path", "background-image", "background-size",
];

function copyImage(source: HTMLImageElement, copy: HTMLImageElement, style: CSSStyleDeclaration) {
  if (!source.complete || !source.naturalWidth) {
    copy.removeAttribute("src");
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.clientWidth * 2));
  canvas.height = Math.max(1, Math.round(source.clientHeight * 2));
  const context = canvas.getContext("2d")!;
  const scale = Math.min(canvas.width / source.naturalWidth, canvas.height / source.naturalHeight);
  const width = source.naturalWidth * scale;
  const height = source.naturalHeight * scale;
  context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  if (style.filter !== "none") {
    // MCP's monochrome rail mark uses the source alpha with currentColor.
    context.globalCompositeOperation = "source-in";
    context.fillStyle = style.color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  copy.src = canvas.toDataURL("image/png");
  copy.removeAttribute("srcset");
  copy.removeAttribute("loading");
}

/** Freeze a renderer control with its theme colors and embedded image pixels. */
export function cloneNativeControl(child: Element) {
  const copy = child.cloneNode(true) as HTMLElement | SVGElement;
  const nodes = [child, ...child.querySelectorAll("*")];
  const copies = [copy, ...copy.querySelectorAll<HTMLElement | SVGElement>("*")];
  nodes.forEach((node, index) => {
    const style = getComputedStyle(node);
    const target = copies[index];
    for (const property of controlProperties) {
      target.style.setProperty(property, style.getPropertyValue(property));
    }
    if (node instanceof HTMLImageElement) copyImage(node, target as HTMLImageElement, style);
  });
  return copy;
}

export async function nativeControlPng(frame: HTMLElement, width: number, height: number) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const content = document.createElementNS(SVG, "foreignObject");
  content.setAttribute("width", "100%");
  content.setAttribute("height", "100%");
  svg.append(content);
  content.append(frame);

  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * 2);
  canvas.height = Math.round(height * 2);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1];
}

/** Fit an app icon into the 16-point image slot used by native menus. */
export async function nativeAppIconPng(src: string) {
  const image = new Image();
  if (src.startsWith("mains-appicon:")) image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return;
  const scale = 32 / Math.max(image.naturalWidth, image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  context.drawImage(image, (32 - width) / 2, (32 - height) / 2, width, height);
  return canvas.toDataURL("image/png").split(",")[1];
}
