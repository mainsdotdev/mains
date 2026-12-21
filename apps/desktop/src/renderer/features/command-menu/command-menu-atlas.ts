import { isAtlasLibraryItem, type AtlasIdentity, type AtlasItem, type AtlasPage } from "@mains/contracts/atlas";
import type { ChatDraftAddition } from "@/features/workspace/hooks/use-current-chat-draft";
import { fetchLocalDocument } from "@/lib/local-document-url";
import { signLocalImage } from "@/lib/local-image-url";
import { appApi } from "@/lib/transport";

type AtlasEntry = { item: AtlasItem; revision?: AtlasPage["revision"] };

export async function readAtlasSearchResult(identity: AtlasIdentity): Promise<AtlasEntry> {
  const response = await appApi.atlas.get(identity);
  if (!response.success) throw new Error(response.error);
  const entry = response.data as AtlasPage | AtlasItem | null;
  if (!entry) throw new Error("This Atlas item is no longer available");
  const result = "item" in entry ? entry : { item: entry };
  if (result.item.accountId !== identity.accountId || result.item.trashedAt || !isAtlasLibraryItem(result.item)) {
    throw new Error("This Atlas item is no longer available");
  }
  return result;
}

export async function atlasDraftAddition({ item, revision }: AtlasEntry, liveAtlasPages: boolean): Promise<ChatDraftAddition> {
  if (item.kind === "page") {
    if (liveAtlasPages) return {
      kind: "page", page: { pageId: item.id, title: item.title, icon: item.metadata?.icon },
    };
    if (!revision) throw new Error("This Atlas page is no longer available");
    const title = item.title.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-").slice(0, 120);
    const file = new File([revision.markdown], `${title || "Atlas page"}.md`, { type: "text/markdown" });
    return { kind: "file", file, type: "document" };
  }
  if (item.kind === "bookmark") {
    if (!item.url) throw new Error("This bookmark has no link");
    return { kind: "link", url: item.url };
  }
  if (!item.path) throw new Error("This Atlas file is no longer available");

  let response: Response;
  const image = item.kind === "image";
  if (image) {
    const url = await signLocalImage(item.path);
    if (!url) throw new Error("Could not open this image");
    response = await fetch(url);
    if (!response.ok) throw new Error("Could not open this image");
  } else {
    response = await fetchLocalDocument(item.path);
  }
  const data = await response.blob();
  const file = new File([data], item.fileName ?? item.title, { type: data.type || item.mimeType || "application/octet-stream" });
  return { kind: "file", file, type: image ? "image" : "document" };
}
