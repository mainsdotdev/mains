import encodeJPEG, { init as initJPEG } from "@jsquash/jpeg/encode.js";
import jpegModule from "@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgModule from "@resvg/resvg-wasm/index_bg.wasm";
import type { ConversationSharePreviewTheme } from "@mains/contracts/conversation-share";

export const SHARE_CARD_DEFAULT_TITLE = "Mains conversation";
export const SHARE_CARD_CONTENT_TYPE = "image/jpeg";
const width = 1200;
const height = 630;
const titleWidth = 714;
const titleSize = 65;
const maxLines = 3;
const titleX = 241;
const titleBaseline = 195;
const lineHeight = 74;
const fontFamily = "Manrope";
const artDirectory = "/share-previews/v2/";
const titleStyle = `font-family="${fontFamily}" font-size="${titleSize}" font-weight="500" letter-spacing=".26" fill="#202522"`;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
let codecs: Promise<unknown> | undefined;

function xmlText(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function svg(width: number, height: number, content: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}">${content}</svg>`;
}

function wrapTitle(title: string, measure: (text: string) => number) {
  const normalized = title.replace(/[\s\u0000-\u001f\u007f-\u009f\ufffe\uffff]+/gu, " ").trim() || SHARE_CARD_DEFAULT_TITLE;
  const totalWidth = measure(normalized);
  if (totalWidth === 0) return [SHARE_CARD_DEFAULT_TITLE];
  if (totalWidth <= titleWidth) return [normalized];
  const desiredLines = Math.min(maxLines, Math.ceil(totalWidth / titleWidth));
  // Leave room for a word near the middle of two lines instead of crowding the first line.
  const balancedWidth = Math.min(titleWidth, Math.ceil(totalWidth / desiredLines) + titleSize);
  const lines: string[] = [];
  let remaining = normalized;
  while (remaining && lines.length < maxLines) {
    if (measure(remaining) <= titleWidth) {
      lines.push(remaining);
      break;
    }
    const finalLine = lines.length === maxLines - 1;
    const suffix = finalLine ? "…" : "";
    const limit = lines.length === 0 ? balancedWidth : titleWidth;
    const graphemes = Array.from(segmenter.segment(remaining));
    let low = 1;
    let high = graphemes.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const text = remaining.slice(0, graphemes[middle].index).trimEnd();
      if (measure(text + suffix) <= limit) low = middle;
      else high = middle - 1;
    }
    const end = graphemes[low].index;
    const prefix = remaining.slice(0, end).trimEnd();
    const space = prefix.lastIndexOf(" ");
    const splitsWord = remaining[end - 1] !== " " && remaining[end] !== " ";
    const cut = !finalLine && space > 0 && splitsWord ? space : prefix.length;
    lines.push(remaining.slice(0, cut) + suffix);
    remaining = remaining.slice(cut).trimStart();
  }
  return lines;
}

async function asset(assets: Fetcher, url: URL, filename: string) {
  const response = await assets.fetch(new URL(artDirectory + filename, url));
  if (!response.ok) throw new Error("Share card artwork is unavailable.");
  return response;
}

export async function renderShareCard(assets: Fetcher, url: URL, theme: ConversationSharePreviewTheme, title: string) {
  const [background, font] = await Promise.all([
    asset(assets, url, theme + ".jpg").then((response) => response.bytes()),
    asset(assets, url, "Manrope-Medium.ttf").then((response) => response.bytes()),
    codecs ??= Promise.all([
      initWasm(resvgModule),
      initJPEG({
        instantiateWasm(imports: WebAssembly.Imports, ready: (instance: WebAssembly.Instance) => void) {
          const instance = new WebAssembly.Instance(jpegModule, imports);
          ready(instance);
          return instance.exports;
        },
      }),
    ]),
  ]);
  const options = { font: { fontBuffers: [font], defaultFontFamily: fontFamily } };
  const measure = (text: string) => {
    const layout = new Resvg(svg(width, height, `<text ${titleStyle} x="0" y="${titleSize}">${xmlText(text)}</text>`), options);
    try {
      const bounds = layout.innerBBox();
      if (!bounds) return 0;
      const advance = bounds.x + bounds.width;
      bounds.free();
      return advance;
    } finally {
      layout.free();
    }
  };
  const lines = wrapTitle(title, measure);
  const text = lines.map((line, index) =>
    `<text x="${titleX}" y="${titleBaseline + index * lineHeight}">${xmlText(line)}</text>`).join("");
  const art = `<image width="${width}" height="${height}" xlink:href="data:image/jpeg;base64,${background.toBase64()}" />`;
  const card = new Resvg(svg(width, height, art + `<g ${titleStyle}>${text}</g>`), options);
  try {
    const image = card.render();
    try {
      const pixels = image.pixels;
      const data = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      return await encodeJPEG({ data, width, height, colorSpace: "srgb" }, {
        quality: 87, progressive: false,
      });
    } finally {
      image.free();
    }
  } finally {
    card.free();
  }
}
