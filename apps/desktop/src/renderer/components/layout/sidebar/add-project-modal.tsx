import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Body, Button, Caption, Input, Modal, Text } from "@/components/ui";
import { ChevronLeft, Clone, Close, Plus, ProjectFolderOpen } from "@/components/ui/icons";
import type { AddProjectView } from "@/hooks/use-sidebar-actions";
import { useCapabilities } from "@/lib/platform";

interface AddProjectModalProps {
  view: AddProjectView;
  onViewChange: (view: AddProjectView) => void;
  isAddingLocal: boolean;
  isCreating: boolean;
  addLocalShortcut?: string;
  onAddLocal: () => void;
  onClone: (url: string, targetPath: string) => void;
  onCreate: (name: string, parentPath?: string) => void;
  onClose: () => void;
  /** A repository that exists on another device: the dialog only clones it, prefilled. */
  cloneUrl?: string;
}

const VIEW_TITLES: Record<AddProjectView, string> = {
  choose: "Add Project",
  clone: "Clone from URL",
  create: "Create new project",
};
const FORM_OPTIONS = [
  { view: "clone", Icon: Clone },
  { view: "create", Icon: Plus },
] as const;

const INVALID_NAME = /[\\/:*?"<>|]|^\.+$|^\s|\s$/;
const STEP_FADE = "motion-safe:animate-[wizardStepFade_180ms_ease-out_both]";

export default function AddProjectModal({
  view,
  onViewChange,
  isAddingLocal,
  isCreating,
  addLocalShortcut,
  onAddLocal,
  onClone,
  onCreate,
  onClose,
  cloneUrl,
}: AddProjectModalProps) {
  const { nativeDialogs } = useCapabilities();
  const titleId = useId();
  const localLabelId = useId();
  const localDescriptionId = useId();
  const primaryControlRef = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  const contentRef = useRef<HTMLDivElement>(null);
  const [contentHeight, setContentHeight] = useState<number>();
  const setPrimaryControl = useCallback((element: HTMLElement | null) => {
    primaryControlRef.current = element;
  }, []);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setContentHeight(content.offsetHeight || undefined);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [view]);

  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    primaryControlRef.current?.focus();
  }, [view]);

  const [url, setUrl] = useState(cloneUrl ?? "");
  const [clonePath, setClonePath] = useState(() =>
    nativeDialogs ? window.api.platform.homedir + "/Desktop" : "",
  );
  const [name, setName] = useState("");
  const [parentPath, setParentPath] = useState("");

  const cloneOnly = cloneUrl !== undefined;
  const isChoosing = !cloneOnly && view === "choose";
  const isClone = cloneOnly || view === "clone";
  const isBusy = isAddingLocal || isCreating;
  const trimmedName = name.trim();
  const invalidName = !trimmedName || INVALID_NAME.test(trimmedName);
  const createLocation = parentPath.trim()
    ? parentPath.trim() + "/" + (trimmedName || "<name>")
    : "~/Desktop/" + (trimmedName || "<name>");

  const browseForPath = async (setPath: (path: string) => void) => {
    try {
      const result = await window.api.workspace.selectDirectory();
      if (result?.success && result.data) setPath(result.data);
    } catch {
      // The picker was cancelled.
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (isBusy) return;
    if (isClone) {
      if (url.trim() && clonePath.trim()) onClone(url.trim(), clonePath.trim());
    } else if (!invalidName) {
      onCreate(trimmedName, parentPath.trim() || undefined);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      aria-labelledby={titleId}
      initialFocusRef={primaryControlRef}
      closeOnEscape={!isBusy}
      closeOnBackdrop={!isBusy}
      className="max-h-[calc(100dvh-3rem)]  w-full max-w-lg overflow-y-auto rounded-3xl px-5 py-4 "
    >
      <header className="flex min-h-8 shrink-0 items-center justify-between gap-3">
        <Body key={view} as="h2" id={titleId} size="base" weight="semibold" className={STEP_FADE}>
          {cloneOnly ? "Clone to this device" : VIEW_TITLES[view]}
        </Body>
        {!cloneOnly && (
          <Button variant="icon" aria-label="Close" onClick={onClose} disabled={isBusy}>
            <Close aria-hidden="true" />
          </Button>
        )}
      </header>
      {cloneOnly && (
        <Caption className="mt-1 block">
          This repository is on another device. Clone it here to work in it.
        </Caption>
      )}

      <div
        className="shrink-0 overflow-clip transition-[height] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{ height: contentHeight }}
      >
        <div key={view} ref={contentRef} className={STEP_FADE}>
          {isChoosing ? (
            <div className="space-y-3 pt-5">
              {nativeDialogs && (
                <Button
                  ref={setPrimaryControl}
                  fullWidth
                  onClick={() => {
                    if (!isBusy) onAddLocal();
                  }}
                  aria-labelledby={localLabelId}
                  aria-describedby={localDescriptionId}
                  aria-disabled={isBusy}
                  aria-busy={isAddingLocal || undefined}
                  className="flex min-h-18 items-center gap-3 rounded-2xl px-3.5 py-3 text-left glass-input min-[400px]:gap-3.5  aria-disabled:cursor-wait aria-disabled:opacity-65 aria-[disabled=false]:hover:bg-primary-200/70 dark:aria-[disabled=false]:hover:bg-primary/10"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-xl text-primary-800 min-[400px]:size-10 dark:text-primary-200">
                    <ProjectFolderOpen className="size-5" aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <Text as="span" id={localLabelId} weight="semibold" className="block">
                      {isAddingLocal ? "Adding..." : "Add from local"}
                    </Text>
                    <Caption id={localDescriptionId} className="mt-0.5 block">
                      Choose an existing folder
                    </Caption>
                  </span>
                  {addLocalShortcut && (
                    <Caption
                      as="kbd"
                      aria-hidden="true"
                      className="hidden shrink-0  px-1.5 py-0.5 font-sans leading-tight min-[400px]:inline"
                    >
                      {addLocalShortcut}
                    </Caption>
                  )}
                </Button>
              )}
              <div className="space-y-1">
                {FORM_OPTIONS.map(({ view: target, Icon }) => (
                  <Button
                    key={target}
                    ref={!nativeDialogs && target === "clone" ? setPrimaryControl : undefined}
                    variant="subtle"
                    fullWidth
                    onClick={() => onViewChange(target)}
                    disabled={isBusy}
                    className="min-h-12 justify-start gap-3 px-3.5 py-2 text-left text-primary-800 min-[400px]:gap-3.5 dark:text-primary-200"
                  >
                    <span className="grid w-8 shrink-0 place-items-center min-[400px]:w-10">
                      <Icon className="size-4.5 text-primary-600 dark:text-primary-400" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">{VIEW_TITLES[target]}</span>
                    <ChevronLeft className="size-3.5 shrink-0 rotate-180 text-primary-600 dark:text-primary-400" aria-hidden="true" />
                  </Button>
                ))}
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="pt-5">
              <div className="space-y-5">
                <div>
                  <Caption className="mb-1.5 block">
                    {isClone ? "Git URL" : "Project Name"}
                  </Caption>
                  <Input
                    ref={setPrimaryControl}
                    type="text"
                    value={isClone ? url : name}
                    onChange={(event) =>
                      isClone ? setUrl(event.target.value) : setName(event.target.value)
                    }
                    placeholder={
                      isClone
                        ? "https://github.com/user/repo.git"
                        : "my-new-project"
                    }
                    aria-label={isClone ? "Git URL" : "Project name"}
                    autoCapitalize={isClone ? "none" : undefined}
                    autoComplete={isClone ? "url" : "off"}
                    spellCheck={false}
                    disabled={isBusy}
                  />
                </div>

                <div>
                  <Caption className="mb-1.5 block">
                    {isClone ? "Clone Location" : "Project Location"}
                  </Caption>
                  <div className="flex gap-2">
                    <Input
                      type="text"
                      value={isClone ? clonePath : parentPath}
                      onChange={(event) =>
                        isClone
                          ? setClonePath(event.target.value)
                          : setParentPath(event.target.value)
                      }
                      placeholder={isClone ? "/path/to/directory" : "Desktop (default)"}
                      aria-label={isClone ? "Clone location" : "Project location"}
                      className="min-w-0 flex-1"
                      disabled={isBusy}
                    />
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void browseForPath(isClone ? setClonePath : setParentPath)
                      }
                      disabled={!nativeDialogs || isBusy}
                      tooltip={nativeDialogs ? undefined : "Type a path on the backend"}
                      className="shrink-0 rounded-xl"
                    >
                      Browse
                    </Button>
                  </div>
                  <Caption className="mt-1.5 block wrap-break-word">
                    {isClone
                      ? "The repository will be cloned here in the background."
                      : `Will be created at ${createLocation} on the main branch.`}
                  </Caption>
                </div>
              </div>

              <div className="mt-7 flex justify-end gap-2">
                {cloneOnly ? (
                  <Button variant="secondary" onClick={onClose} disabled={isBusy}>
                    Cancel
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    onClick={() => onViewChange("choose")}
                    disabled={isBusy}
                    className="mr-auto "
                  >
                    Back
                  </Button>
                )}
                <Button
                  isLoading={isCreating}
                  type="submit"
                  variant="primary"
                  disabled={
                    isBusy ||
                    (isClone ? !url.trim() || !clonePath.trim() : invalidName)
                  }
                >
                  {isClone
                    ? "Clone"
                    : isCreating ? "Creating..." : "Create"}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </Modal>
  );
}
