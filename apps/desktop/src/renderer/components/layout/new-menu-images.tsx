import { renderToStaticMarkup } from "react-dom/server";
import { isAssistantRobotShape, normalizeAssistantAvatar } from "@mains/contracts/assistants";
import { AssistantSteps, Bash, Playbooks } from "@/components/ui/icons";
import { Compass, Globe } from "@/components/ui/icons/space";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import avatarCss from "@/features/assistants/components/assistant-avatar.css?inline";
import { robotThumbnail } from "@/features/assistants/components/assistant-robot-avatar";
import { iconTintClass, parseIcon } from "@/lib/icon-registry";
import type { NewMenuKind, NewMenuRequest } from "../../../shared/new-menu";
import type { NewMenuCatalog } from "./use-new-menu-actions";

export const menuIcons = { mate: AssistantSteps, playbook: Playbooks, page: Globe, browser: Compass, terminal: Bash };
const size = 64;
const svgUrl = (svg: string) => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);

// Keep only built-in designs between opens. Page icons can contain custom emoji.
// AppKit gets small PNGs, so it never needs a path, an SVG parser or a URL.
const cache = new Map<string, Promise<string | undefined>>();
function png(key: string, source: () => string, images = cache) {
  const cached = images.get(key);
  if (cached) return cached;
  const render = async () => {
    const image = new Image();
    if (!image.decode) return;
    image.src = source();
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return;
    const scale = size / Math.max(image.naturalWidth, image.naturalHeight);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    context.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
    return canvas.toDataURL("image/png").split(",")[1];
  };
  const result = render().catch(error => {
    console.warn("Menu image unavailable", key, error);
    images.delete(key);
    return undefined;
  });
  images.set(key, result);
  return result;
}

function pageIconSource(stored: string, style: CSSStyleDeclaration, dark: boolean) {
  const parsed = parseIcon(stored);
  if (parsed.type === "emoji") {
    return svgUrl(renderToStaticMarkup(<svg xmlns="http://www.w3.org/2000/svg" width={size} height={size}>
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" fontSize={50}
        fontFamily="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif">{parsed.value}</text>
    </svg>));
  }
  const Icon = parsed.value;
  const [light, darkClass] = iconTintClass(parsed.color).split(" ");
  const tint = dark ? darkClass?.replace(/^dark:/, "") ?? light : light;
  const color = style.getPropertyValue("--color-" + tint.slice("text-".length)).trim() || (dark ? "#efeeee" : "#575653");
  return svgUrl(renderToStaticMarkup(<svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} style={{ color }}>
    <Icon width={size} height={size} />
  </svg>));
}

export async function newMenuImages({ actions }: NewMenuCatalog) {
  const icons: NewMenuRequest["icons"] = {};
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  const style = getComputedStyle(root);
  const pageImages = new Map<string, Promise<string | undefined>>();
  const shortcuts = (Object.keys(menuIcons) as NewMenuKind[]).map(async kind => {
    const Icon = menuIcons[kind];
    icons[kind] = await png(kind, () => svgUrl(renderToStaticMarkup(<Icon width={size} height={size} />)));
  });
  const items = await Promise.all(actions.map(async ({ item, avatar, pageIcon }) => {
    if (item.create) return item;
    if (item.kind === "page" && pageIcon) {
      const icon = await png(pageIcon, () => pageIconSource(pageIcon, style, dark), pageImages);
      return icon ? { ...item, icon } : item;
    }
    if (item.kind !== "mate") return item;
    const design = normalizeAssistantAvatar(avatar);
    const image = await png(design.shape + ":" + design.color, () => {
      if (isAssistantRobotShape(design.shape)) return robotThumbnail(design.shape);
      const body = renderToStaticMarkup(<AssistantAvatar avatar={design} animated={false} />);
      return svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
        <foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">
          <style><![CDATA[${avatarCss}]]>
            .mosaic-avatar { display: block; width: ${size}px; height: ${size}px }
            .tool-square { background: var(--tsq-base); border-radius: var(--tsq-radius) }
          </style>${body}
        </div></foreignObject></svg>`);
    });
    return image ? { ...item, avatar: image } : item;
  }));
  await Promise.all(shortcuts);
  return { icons, items };
}
