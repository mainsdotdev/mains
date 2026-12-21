import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { AtlasListItem } from "@mains/contracts/atlas";
import {
  Button,
  Input,
  Muted,
  Text,
  toast,
} from "@/components/ui";
import { ArchiveDropdown, type ArchivePosition } from "@/components/layout/sidebar/archive-dropdown";
import DeleteConfirmationModal from "@/components/layout/sidebar/delete-confirmation-modal";
import { Search, Trash, Undo } from "@/components/ui/icons";
import { useDocumentViewer } from "@/hooks/use-document-viewer";
import { classifyDocType } from "@/lib/document-viewer";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  useListAtlasQuery,
  useRemoveAtlasItemMutation,
  useSetAtlasSourceTrashMutation,
  useUpdateAtlasItemMutation,
} from "@/lib/redux/api/atlasApi";
import { closeAtlasPageTab } from "@/lib/redux/slices/atlasSlice";
import { getTransport } from "@/lib/transport";
import { useAtlasOwnerKey } from "../hooks/use-atlas-tabs";
import { atlasError } from "../hooks/use-save-to-atlas";
import { requestAtlasPage } from "../lib/page-actions";
import { AtlasImagePreview } from "./atlas-image-preview";
import { AtlasFileIcon } from "./atlas-file-icon";
import { AtlasPageIcon } from "./atlas-page-icon";

export function AtlasTrashMenu({
  accountId,
  collections,
}: {
  accountId: string;
  collections: { id: string; name: string }[];
}) {
  const id = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ownerKey = useAtlasOwnerKey(accountId);
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  useLayoutEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const { open } = useDocumentViewer();
  const [position, setPosition] = useState<ArchivePosition>(null);
  const searching = position === "search";
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<AtlasListItem | null>(null);
  const [preview, setPreview] = useState<AtlasListItem | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [update] = useUpdateAtlasItemMutation();
  const [setSourceTrash] = useSetAtlasSourceTrashMutation();
  const [remove, removing] = useRemoveAtlasItemMutation();
  const items = useListAtlasQuery({ accountId, trashed: true, includeRemovedSources: true }, { skip: !position });
  const search = query.trim().toLocaleLowerCase();
  const trashed = (items.data ?? [])
    .filter((item) => item.accountId === accountId && item.trashedAt)
    .sort((a, b) => b.trashedAt!.localeCompare(a.trashedAt!));
  const matches = trashed.filter((item) =>
    item.title.toLocaleLowerCase().includes(search),
  );
  const projectLabel = (item: AtlasListItem) => collections.find(project => project.id === item.collectionId)?.name ??
    (item.kind === "page" ? "Pages" : item.kind === "image" ? "Images" : item.kind === "bookmark" ? "Bookmarks" : "Docs");
  const close = () => setPosition(null);
  const show = (item: AtlasListItem) => {
    close();
    if (item.kind === "page") requestAtlasPage({ ownerKey, id: item.id });
    else if (item.kind === "bookmark" && item.url) void window.api.shell.openExternal(item.url).catch((error: unknown) => toast.error(atlasError(error)));
    else if (item.kind === "image") setPreview(item);
    else if (item.path)
      open({
        path: item.path,
        fileName: item.fileName ?? item.title,
        docType: classifyDocType(item.path) ?? "md",
      });
  };
  const restore = async (item: AtlasListItem) => {
    if (pending.current) return;
    pending.current = true;
    setPendingId(item.id);
    try {
      if (item.sourceOnly) await setSourceTrash({ accountId, id: item.id, trashed: false }).unwrap();
      else await update({ accountId, id: item.id, trashed: false }).unwrap();
    } catch (error) {
      toast.error(atlasError(error));
    } finally {
      pending.current = false;
      setPendingId(null);
    }
  };
  const deleteItem = async () => {
    if (!deleting || pending.current) return;
    pending.current = true;
    const transport = getTransport();
    try {
      await remove({ accountId, id: deleting.id }).unwrap();
      if (getTransport() !== transport || !mounted.current) return;
      if (deleting.kind === "page")
        dispatch(closeAtlasPageTab({ ownerKey, id: deleting.id }));
      if (pathnameRef.current === `/atlas/${deleting.id}`)
        navigate("/atlas?type=page");
      setDeleting(null);
    } catch (error) {
      toast.error(atlasError(error));
    } finally {
      pending.current = false;
    }
  };

  return (
    <>
      <Button
        id={id}
        ref={triggerRef}
        variant="icon"
        iconSize="lg"
        aria-label="Trash"
        tooltip="Trash"
        aria-haspopup="menu"
        aria-expanded={!!position}
        className="ml-auto aria-expanded:bg-shell-selection"
        onClick={(event) => {
          if (position) {
            close();
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          setQuery("");
          setPosition({
            x: rect.left,
            y: rect.top - 4,
          });
        }}
      >
        <Trash aria-hidden />
      </Button>
      <ArchiveDropdown label="Trash" searchLabel="Search Trash" position={position}
        setPosition={setPosition} triggerRef={triggerRef} searchRef={searchRef}
        loading={!!items.isLoading} pending={!!pendingId} message={items.error ? atlasError(items.error) : "Trash is empty"}
        entries={!position || searching || items.error ? [] : trashed.slice(0, 30).map(item => ({
          label: item.title.trim() || "Untitled", sublabel: projectLabel(item),
          symbol: item.kind === "image" ? "photo" : item.kind === "bookmark" ? "bookmark" : "doc",
          onOpen: item.sourceOnly ? undefined : () => show(item), onRestore: () => void restore(item),
          onDelete: () => setDeleting(item), removeOnly: item.sourceOnly,
        }))}>
        <div className="relative m-1 mb-3 shrink-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-primary-500" />
          <Input
            ref={searchRef}
            aria-label="Search Trash"
            placeholder="Search in Trash"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="pl-9 glass-input not-dark:[--glass-fill-input:var(--color-primary-100)]"
          />
        </div>
        <div className="min-h-0 overflow-y-auto noscrollbar">
          {items.isLoading ? (
            <Muted className="px-3 py-8 text-center">Loading Trash…</Muted>
          ) : items.error ? (
            <Text role="alert" className="px-3 py-4">
              {atlasError(items.error)}
            </Text>
          ) : !matches.length ? (
            <Muted className="px-3 py-8 text-center">
              {search ? "No matching items" : "Trash is empty"}
            </Muted>
          ) : (
            matches.map((item) => {
              return (
                <div
                  key={item.id}
                  className="flex items-center gap-1 rounded-xl px-1 hover:bg-primary-200/40 focus-within:bg-primary-200/40 dark:hover:bg-primary/5 dark:focus-within:bg-primary/5"
                >
                  <Button
                    role={searching || item.sourceOnly ? undefined : "menuitem"}
                    tabIndex={searching ? 0 : -1}
                    aria-label={item.sourceOnly ? undefined : `Open ${item.title}`}
                    disabled={item.sourceOnly}
                    onClick={() => show(item)}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3 text-left focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    {item.kind === "page" ? (
                      <AtlasPageIcon
                        icon={item.metadata?.icon}
                        className="size-5 text-xl text-primary-500"
                      />
                    ) : (
                      <AtlasFileIcon
                        kind={item.kind}
                        fileName={item.fileName ?? item.title}
                        path={item.path}
                        className="size-5 shrink-0 text-primary-500"
                      />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-s text-primary-900 dark:text-primary-100">
                        {item.title}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-primary-500">
                        {projectLabel(item)}
                      </span>
                    </span>
                  </Button>
                  <Button
                    role={searching ? undefined : "menuitem"}
                    tabIndex={searching ? 0 : -1}
                    aria-label={`Restore ${item.title}`}
                    title="Restore"
                    disabled={!!pendingId}
                    aria-busy={pendingId === item.id}
                    onClick={() => void restore(item)}
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg text-primary-500 hover:bg-primary-200/40 hover:text-primary-900 focus-visible:ring-2 focus-visible:ring-accent/40 dark:hover:bg-primary/5 dark:hover:text-primary-100"
                  >
                    <Undo className="size-4" />
                  </Button>
                  <Button
                    role={searching ? undefined : "menuitem"}
                    tabIndex={searching ? 0 : -1}
                    aria-label={item.sourceOnly ? `Remove ${item.title} from Trash` : `Delete ${item.title} permanently`}
                    title={item.sourceOnly ? "Remove from Trash" : "Delete permanently"}
                    disabled={!!pendingId}
                    onClick={() => {
                      close();
                      setDeleting(item);
                    }}
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg text-primary-500 hover:bg-danger/10 hover:text-danger focus-visible:ring-2 focus-visible:ring-danger/40"
                  >
                    <Trash className="size-4" />
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </ArchiveDropdown>
      {preview && (
        <AtlasImagePreview
          title={preview.title}
          path={preview.path}
          onClose={() => setPreview(null)}
        />
      )}
      <DeleteConfirmationModal
        isOpen={!!deleting}
        isDeleting={removing.isLoading}
        onConfirm={() => void deleteItem()}
        onCancel={() => {
          if (!removing.isLoading) setDeleting(null);
        }}
        title={deleting?.sourceOnly ? `Remove ${deleting.title} from Trash?` : `Delete ${deleting?.title ?? "item"} permanently?`}
        description={deleting?.sourceOnly ? "It will stay hidden in Atlas. The original is still available in its conversation." : "This permanently removes the item from Atlas."}
        returnFocusRef={triggerRef}
      />
    </>
  );
}
