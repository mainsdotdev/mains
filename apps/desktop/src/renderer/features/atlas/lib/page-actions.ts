export type AtlasPageAction =
  | { type: "copy" | "import" | "history" | "trash" }
  | { type: "export"; format: "markdown" | "json" }
  | { type: "move"; collectionId: string | null };

interface ExistingPageRequest {
  ownerKey: string;
  id: string;
  title?: string;
  action?: AtlasPageAction;
}

export type AtlasPageRequest = ExistingPageRequest | { ownerKey: string; create: true };

export interface AtlasPendingPageAction extends ExistingPageRequest {
  token: string;
  action: AtlasPageAction;
}

const PAGE_REQUEST_EVENT = "mains:atlas-page-request";

/** The route owns switching Pages and their editor's unsaved content. */
export function requestAtlasPage(request: AtlasPageRequest) {
  window.dispatchEvent(new CustomEvent<AtlasPageRequest>(PAGE_REQUEST_EVENT, { detail: request }));
}

export function subscribeAtlasPageRequests(listener: (request: AtlasPageRequest) => void) {
  const receive = (event: Event) => listener((event as CustomEvent<AtlasPageRequest>).detail);
  window.addEventListener(PAGE_REQUEST_EVENT, receive);
  return () => window.removeEventListener(PAGE_REQUEST_EVENT, receive);
}
