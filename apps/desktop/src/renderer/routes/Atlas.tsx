import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useGetAccountQuery } from "@/lib/redux/api";
import { PageShell } from "@/components/layout/page-shell";
import { Button, Muted, Text, toast } from "@/components/ui";
import { Globe } from "@/components/ui/icons/space";
import { AtlasLibrary } from "@/features/atlas/components/atlas-library";
import { EditorToolbarHost, useEditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { ClosePaneButton } from "@/components/layout/split/close-pane-button";
import { atlasImageCreatorHref, atlasLibraryHref } from "@/features/atlas/lib/atlas-navigation";
import { OpenSplitContext, PaneChromeContext } from "@/components/layout/split/context";
import type { AtlasPageEditorHandle } from "@/features/atlas/components/atlas-page-editor";
import { useAtlasTabs } from "@/features/atlas/hooks/use-atlas-tabs";
import { atlasError } from "@/features/atlas/hooks/use-save-to-atlas";
import { useSetMainHeader } from "@/hooks/use-main-header";
import { useCreateAtlasPageMutation } from "@/lib/redux/api/atlasApi";
import { useAppDispatch } from "@/lib/redux/hooks";
import { closeAtlasPageTab, renameAtlasPageTab } from "@/lib/redux/slices/atlasSlice";
import { getTransport } from "@/lib/transport";
import { subscribeAtlasPageRequests, type AtlasPendingPageAction } from "@/features/atlas/lib/page-actions";
import { ActiveSpaceOverrideProvider, useActiveSpace } from "@/hooks/use-active-space";
import { createAtlasPageLifecycle, type AtlasPageIntent, type AtlasPageOperation } from "@/features/atlas/lib/page-lifecycle";

const AtlasPageEditor = lazy(() => import("@/features/atlas/components/atlas-page-editor"));
const AtlasImageCreator = lazy(() => import("@/features/atlas/components/atlas-image-creator"));

const libraryHeader = (
  <Text as="span" size="s" weight="medium" className="flex items-center gap-2 self-center pl-3">
    <Globe aria-hidden className="size-4" />
    Atlas
  </Text>
);

export default function Atlas({ imageCreation = false }: { imageCreation?: boolean }) {
  const { activeSpace } = useActiveSpace();
  const workSpace = useMemo(() => activeSpace ? { ...activeSpace, mode: "work" as const } : null, [activeSpace]);
  return workSpace ? <ActiveSpaceOverrideProvider space={workSpace}>
    <AtlasContent imageCreation={imageCreation} />
  </ActiveSpaceOverrideProvider> : <AtlasContent imageCreation={imageCreation} />;
}

function AtlasContent({ imageCreation }: { imageCreation: boolean }) {
  const { data: account, error, refetch } = useGetAccountQuery();
  if (error) return <PageShell><Text role="alert">Could not connect to Atlas.</Text>
    <Button variant="ghost" className="mt-4" onClick={() => void refetch()}>Retry</Button></PageShell>;
  if (!account) return <PageShell><Muted>Loading Atlas…</Muted></PageShell>;
  return <AtlasSurface key={account.id} accountId={account.id} imageCreation={imageCreation} />;
}

function AtlasSurface({ accountId, imageCreation }: { accountId: string; imageCreation: boolean }) {
  const { itemId, runId } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { ownerKey, tabs } = useAtlasTabs(accountId, itemId);
  const previousTabs = useRef<{ ownerKey: string; itemId?: string; tabs: typeof tabs } | null>(null);
  useEffect(() => {
    const previous = previousTabs.current;
    previousTabs.current = { ownerKey, itemId, tabs };
    if (!previous || !itemId || previous.ownerKey !== ownerKey || previous.itemId !== itemId || tabs.some((tab) => tab.id === itemId)) return;
    const index = previous.tabs.findIndex((tab) => tab.id === itemId);
    if (index < 0) return;
    const next = tabs[Math.min(index, tabs.length - 1)];
    navigate(next ? `/atlas/${next.id}` : "/atlas?type=page", { replace: true });
  }, [ownerKey, itemId, tabs, navigate]);
  const editorRef = useRef<AtlasPageEditorHandle>(null);
  const [createPage] = useCreateAtlasPageMutation();
  const openSplit = useContext(OpenSplitContext);
  const collectionId = params.get("project");
  const transport = getTransport();
  const saveEditor = useCallback(() => editorRef.current?.flush() ?? Promise.resolve(true), []);
  const lifecycle = useMemo(() => {
    // The factory stores saveEditor; it only invokes it from actions/effects.
    // eslint-disable-next-line react-hooks/refs
    return createAtlasPageLifecycle({
      isCurrent: () => getTransport() === transport,
      save: saveEditor,
    });
  }, [transport, saveEditor]);
  useLayoutEffect(() => {
    lifecycle.activate();
    return () => lifecycle.deactivate();
  // Each route entry owns its continuations, including browser back/forward.
  }, [lifecycle, ownerKey, itemId, location.key]);
  const runAction = useCallback(async (action: (operation: AtlasPageOperation) => Promise<void> | void, intent: AtlasPageIntent = "navigate") => {
    try { await lifecycle.run(action, intent); }
    catch (error) { if (lifecycle.owned) toast.error(atlasError(error)); }
  }, [lifecycle]);
  useEffect(() => subscribeAtlasPageRequests((request) => {
    if (request.ownerKey !== ownerKey) return;
    if ("create" in request) {
      void runAction(async ({ current }) => {
        const { item } = await createPage({ accountId, title: "Untitled page",
          collectionId: editorRef.current?.collectionId ?? collectionId ?? null }).unwrap();
        if (!current()) return;
        if (itemId && openSplit) openSplit({ kind: "page", id: item.id, title: item.title || "Untitled page" });
        else navigate(`/atlas/${item.id}`);
      });
      return;
    }
    const action = request.action;
    if (!action) {
      if (itemId && openSplit && request.title) {
        openSplit({ kind: "page", id: request.id, title: request.title });
      } else if (request.id !== itemId) {
        void runAction(() => navigate(`/atlas/${request.id}`));
      }
      return;
    }
    if (request.id === itemId && editorRef.current) {
      void runAction(() => editorRef.current!.performAction(action), "read");
      return;
    }
    void runAction(async () => {
      navigate(`/atlas/${request.id}`, { state: {
        atlasPageAction: { ...request, action, token: crypto.randomUUID() } satisfies AtlasPendingPageAction,
      } });
    });
  }), [ownerKey, itemId, navigate, runAction, accountId, collectionId, createPage, openSplit]);
  const requestedAction = (location.state as { atlasPageAction?: AtlasPendingPageAction } | null)?.atlasPageAction;
  const pageAction = requestedAction?.ownerKey === ownerKey && requestedAction.id === itemId ? requestedAction : undefined;
  const actionHandled = useCallback((token: string) => {
    if (requestedAction?.token !== token) return;
    navigate(`${location.pathname}${location.search}`, {
      replace: true, state: { ...location.state, atlasPageAction: undefined },
    });
  }, [location, navigate, requestedAction?.token]);
  const titleChanged = useCallback((title: string) => {
    if (itemId) dispatch(renameAtlasPageTab({ ownerKey, id: itemId, title }));
  }, [dispatch, itemId, ownerKey]);
  const title = tabs.find(tab => tab.id === itemId)?.title ?? "Untitled page";
  const { host, header } = useEditorToolbarHost(title);
  const pane = useContext(PaneChromeContext);
  const prepareNextEditor = pane?.prepareNextEditor;
  const closePage = useCallback(() => {
    if (!itemId) return;
    void runAction(async ({ current }) => {
      const nextId = await prepareNextEditor?.();
      if (!current() || nextId === false) return;
      // Explicit close follows the open panes, not the deletion fallback
      // that selects a previously visited page from navigation history.
      previousTabs.current = null;
      dispatch(closeAtlasPageTab({ ownerKey, id: itemId }));
      navigate(nextId ? `/atlas/${encodeURIComponent(nextId)}` : atlasLibraryHref(), { replace: true });
    });
  }, [dispatch, itemId, navigate, ownerKey, prepareNextEditor, runAction]);
  const closeAction = useMemo(() => itemId && !imageCreation
    ? <ClosePaneButton title={title} onClose={closePage} /> : null, [closePage, imageCreation, itemId, title]);
  const imageHeader = useMemo(() => runId
    ? <Button variant="ghost" className="ml-1.5 px-1.5" onClick={() => navigate(atlasImageCreatorHref(collectionId ?? ""))}>
      New image
    </Button>
    : <Text as="span" size="s" weight="medium" className="pl-3">New image</Text>,
  [collectionId, navigate, runId]);
  const mainHeader = itemId ? header : pane && libraryHeader;
  useSetMainHeader(imageCreation ? imageHeader : mainHeader, false, closeAction);

  if (imageCreation) return <Suspense fallback={<PageShell><Muted>Opening image creator…</Muted></PageShell>}>
    <AtlasImageCreator accountId={accountId} collectionId={collectionId} runId={runId} />
  </Suspense>;
  return itemId ? <Suspense fallback={<PageShell><Muted>Opening page…</Muted></PageShell>}>
    <EditorToolbarHost.Provider value={host}>
      <AtlasPageEditor key={`${ownerKey}:${itemId}`} accountId={accountId} id={itemId} handleRef={editorRef} draftScope={ownerKey.startsWith('["local",') ? undefined : ownerKey} onTitleChange={titleChanged}
        requestedAction={pageAction} onActionHandled={actionHandled} />
    </EditorToolbarHost.Provider>
  </Suspense> : <AtlasLibrary key={`${ownerKey}:${collectionId ?? ""}`} accountId={accountId} />;
}
