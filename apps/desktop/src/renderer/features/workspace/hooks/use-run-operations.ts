import { hasComposerMessage } from "../lib/composer-message";
/**
 * Conversation creation, execution, continuation, fork, review and the resume
 * probe that gates continue.
 *
 * They share one shape: validate the input, project the composer's context onto
 * a payload, call the API behind `runOperation` (which owns the in-flight flag,
 * the account lookup, and the error toast), then hand the result back to the run
 * list. That shape is why they live together, away from the loading and
 * live-sync machinery in `use-workspace-runs.ts`.
 *
 * `isLoading` / `error` belong here rather than to the caller: they describe an
 * operation in flight, and nothing outside this hook sets them.
 */

import { useCallback, useState } from "react";
import type { BackendDescriptor } from "@mains/contracts/backend";
import { CHANNELS } from "@mains/contracts/channels";
import { SIDE_CHAT_CAPABILITY } from "@mains/contracts/runs";
import { WORKTREE_CANCELED } from "@mains/contracts/workspace-intake";
import { REALTIME_CONVERSATION_MODE_CAPABILITY } from "@mains/contracts/realtime";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import { prepareChatWorktree, type ChatWorktreeTarget } from "../lib/chat-worktree";
import { onTransportChange } from "@/lib/transport/registry";
import { appApi, getTransport } from "@/lib/transport";
import { waitForConversationSettings } from "../lib/conversation-settings-writer";
import { forkConversation, type ForkTarget } from "../lib/fork-conversation";
import { toast } from "@/components/ui";
import { useAppDispatch } from "@/lib/redux/hooks";
import { workspaceApi } from "@/lib/redux/api";
import { useActiveSpace } from "@/hooks/use-active-space";
import type { Run } from "../types";
import type { ContextItem } from "../lib/composer-context";
import {
  buildRunContextPayload,
  type Attachments,
} from "../lib/run-context-payload";

/** What a native code review is pointed at. */
export interface ReviewTarget {
  type: "uncommittedChanges" | "baseBranch" | "commit" | "custom";
  branch?: string;
  sha?: string;
  title?: string;
  instructions?: string;
}

export interface RunOperationsDeps {
  /** Embedded owners may retire preparation before the native write starts. */
  operationIsCurrent?: (accountId?: string) => boolean;
  atlasImage?: true;
  sideChatParentId?: string;
  /** Pull a newly created run into the list, select it, and return its id. */
  registerNewRun: (runId: string) => Promise<string | null>;
  /** Refresh one run's transcript. */
  loadRunDetails: (runId: string) => Promise<void>;
  /** Replace one run in the list with a newer copy of it. */
  onRunUpdated: (run: Run) => void;
}

export function useRunOperations({
  registerNewRun,
  loadRunDetails,
  onRunUpdated,
  operationIsCurrent,
  atlasImage,
  sideChatParentId,
}: RunOperationsDeps) {
  const dispatch = useAppDispatch();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stamped on every run this hook opens. The column existed and the payload
  // accepted it, but nothing filled it — so every run read back as belonging to
  // no space, and anything asking "which space is this run from?" got null.
  // Forks inherit it from their source run; continues reuse the row.
  const { activeSpaceId, activeSpace, allSpaces } = useActiveSpace();
  const activeMode = activeSpace?.mode;
  const defaultVoiceMode = allSpaces?.find((space) => space.id === activeSpaceId)?.mode;

  /** Wraps async run operations with loading state, account fetch, and error handling */
  const runOperation = useCallback(async <T>(
    fn: (accountId: string, assertCurrent: () => void) => Promise<T>,
    fallback: T,
    errorLabel: string,
  ): Promise<T> => {
    if (operationIsCurrent && !operationIsCurrent()) return fallback;
    let currentAccountId: string | undefined;
    let retired = false;
    const off = onTransportChange(() => { retired = true; });
    const assertCurrent = () => {
      if (retired) throw new Error("The connected computer changed. Return to the original computer to continue.");
      if (operationIsCurrent && !operationIsCurrent(currentAccountId)) throw new Error("This conversation changed before the operation completed.");
    };
    setIsLoading(true);
    setError(null);
    try {
      const accountRes = await appApi.account.get();
      assertCurrent();
      if (!accountRes.success || !accountRes.data) {
        throw new Error("No account found");
      }
      currentAccountId = accountRes.data.id;
      assertCurrent();
      const result = await fn(accountRes.data.id, assertCurrent);
      assertCurrent();
      return result;
    } catch (err) {
      if (operationIsCurrent && !operationIsCurrent()) return fallback;
      const message = err instanceof Error ? err.message : errorLabel;
      if (message === WORKTREE_CANCELED) return fallback;
      setError(message);
      toast.error(message);
      return fallback;
    } finally {
      off();
      if (!operationIsCurrent || operationIsCurrent()) setIsLoading(false);
    }
  }, [operationIsCurrent]);

  const resolveWorkspace = useCallback(async (
    selected: string | ChatWorktreeTarget | undefined, accountId: string, assertCurrent: () => void,
    directories?: string[],
  ) => {
    if (typeof selected !== "object") return { workspaceId: selected || undefined, directories, worktree: null };
    if (activeMode !== "developer" || sideChatParentId) throw new Error("Start a new Code chat to use a worktree.");
    const worktree = await prepareChatWorktree(dispatch, selected, accountId, assertCurrent);
    return { workspaceId: worktree.workspaceId, directories: directories?.map(worktree.mapPath), worktree };
  }, [activeMode, dispatch, sideChatParentId]);

  // A new worktree owns its own run list. Let the destination page load and
  // select this run rather than briefly inserting it into the source list.
  const registerCreatedRun = useCallback((runId: string, inWorktree: boolean) => {
    if (!inWorktree) return registerNewRun(runId);
    dispatch(workspaceApi.util.invalidateTags(["Runs", "Workspaces"]));
    return runId;
  }, [dispatch, registerNewRun]);

  const createVoiceConversation = useCallback(async (
    selectedWorkspace?: string | ChatWorktreeTarget,
    collectionId?: string | null,
    additionalDirectories?: string[],
    conversationSettings?: ConversationSettings,
  ): Promise<string | null> => runOperation(async (accountId, assertCurrent) => {
    const transport = getTransport();
    if (transport.kind === "ws" && activeMode && activeMode !== defaultVoiceMode) {
      const reply = await transport.invoke(CHANNELS.backend.describe);
      const descriptor = reply.success ? reply.data as BackendDescriptor | undefined : undefined;
      if (!descriptor?.capabilities?.includes(REALTIME_CONVERSATION_MODE_CAPABILITY)) {
        throw new Error("Update Mains on the connected computer to start a voice chat in this mode.");
      }
      assertCurrent();
    }
    const { workspaceId, directories, worktree } = await resolveWorkspace(selectedWorkspace, accountId, assertCurrent, additionalDirectories);
    assertCurrent();
    const result = await appApi.runs.createRealtimeConversation({
      accountId, spaceId: activeSpaceId || undefined,
      mode: activeMode,
      workspaceId: activeMode === "developer" ? workspaceId : undefined,
      ...(worktree?.worktreeAttemptId && { worktreeAttemptId: worktree.worktreeAttemptId }),
      collectionId: activeMode === "developer" ? undefined : collectionId || undefined,
      conversationSettings,
      ...(directories !== undefined ? { additionalDirectories: directories } : {}),
    });
    if (!result.success) throw new Error(result.error || "Failed to create voice conversation");
    assertCurrent();
    return registerCreatedRun(result.data.runId, !!worktree);
  }, null, "Failed to create voice conversation"), [runOperation, registerCreatedRun, activeSpaceId, activeMode, defaultVoiceMode, resolveWorkspace]);

  const executeRun = useCallback(
    async (
      goal: string,
      selectedWorkspace: string | ChatWorktreeTarget | undefined,
      selectedProvider: string,
      model?: string,
      uploads?: Attachments,
      context?: readonly ContextItem[],
      collectionId?: string | null,
      additionalDirectories?: string[],
      conversationSettings?: ConversationSettings,
      clientPromptId?: string,
      atlasPageId?: string,
    ) => {
      if (
        !hasComposerMessage(goal, uploads?.length ?? 0, context ?? []) ||
        !selectedProvider ||
        (activeSpace?.mode === "developer" && !selectedWorkspace)
      ) {
        toast.error("Please fill in all required fields");
        return null;
      }

      return runOperation(async (accountId, assertCurrent) => {
        const { workspaceId, directories, worktree } = await resolveWorkspace(selectedWorkspace, accountId, assertCurrent, additionalDirectories);
        assertCurrent();
        const { initialContext, ...contextPayload } = buildRunContextPayload(
          worktree ? context?.map(worktree.mapContext) : context, uploads,
        );
        // An older server would ignore the parent field and launch a writable Code run.
        if (sideChatParentId && getTransport().kind === "ws") {
          const reply = await getTransport().invoke(CHANNELS.backend.describe);
          assertCurrent();
          const descriptor = reply.success ? reply.data as BackendDescriptor | undefined : undefined;
          if (!descriptor?.capabilities?.includes(SIDE_CHAT_CAPABILITY)) {
            throw new Error("Update the connected backend to use read-only side chats.");
          }
        }
        const result = await appApi.runs.execute({
          accountId,
          ...(sideChatParentId ? { sideChatParentId } : {}),
          workspaceId,
          ...(worktree?.worktreeAttemptId && { worktreeAttemptId: worktree.worktreeAttemptId }),
          collectionId:
            activeSpace?.mode === "developer"
              ? undefined
              : collectionId || undefined,
          spaceId: activeSpaceId || undefined,
          mode: activeSpace?.mode,
          providerId: selectedProvider,
          goal: goal.trim(),
          ...(atlasImage ? { atlasImage } : {}),
          ...(atlasPageId ? { atlasPageId } : {}),
          clientPromptId,
          model: model || undefined,
          conversationSettings,
          ...(directories !== undefined ? { additionalDirectories: directories } : {}),
          initialContext,
          ...contextPayload,
        });

        if (!result.success) {
          throw new Error(result.error || "Failed to start run");
        }

        assertCurrent();
        return registerCreatedRun(result.data.runId, !!worktree);
      }, null, "Failed to execute run");
    },
    [runOperation, registerCreatedRun, resolveWorkspace, activeSpaceId, activeSpace?.mode, atlasImage, sideChatParentId],
  );

  const continueRun = useCallback(async (
    runId: string,
    message: string,
    model?: string,
    uploads?: Attachments,
    context?: readonly ContextItem[],
    additionalDirectories?: string[],
    conversationSettings?: ConversationSettings,
    clientPromptId?: string,
    atlasPageId?: string,
  ) => {
    if (!hasComposerMessage(message, uploads?.length ?? 0, context ?? [])) {
      setError("Please enter a message");
      return false;
    }

    // Same projection as a fresh run; only the field the run payload calls it
    // by differs (`additionalContext` continues a transcript, `initialContext`
    // opens one).
    const { initialContext, ...contextPayload } = buildRunContextPayload(
      context,
      uploads,
    );

    return runOperation(async (accountId, assertCurrent) => {
      await waitForConversationSettings(getTransport(), runId);
      assertCurrent();
      const result = await appApi.runs.continue({
        runId,
        accountId,
        message: message.trim(),
        ...(atlasPageId ? { atlasPageId } : {}),
        clientPromptId,
        model: model || undefined,
        conversationSettings,
        ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
        additionalContext: initialContext,
        ...contextPayload,
      });
      assertCurrent();

      if (!result.success) {
        throw new Error(result.error || "Failed to continue run");
      }

      const runResult = await appApi.runs.getById(runId);
      assertCurrent();
      if (runResult.success && runResult.data) {
        onRunUpdated(runResult.data);
      }

      void loadRunDetails(runId);

      dispatch(workspaceApi.util.invalidateTags(["Workspaces"]));
      return true;
    }, false, "Failed to continue run");
  }, [runOperation, dispatch, loadRunDetails, onRunUpdated]);

  const forkRun = useCallback(
    async (sourceRunId: string, target?: ForkTarget): Promise<string | null> => {
      return runOperation(async (accountId, assertCurrent) => {
        const id = await forkConversation(sourceRunId, accountId, target, assertCurrent);
        return registerNewRun(id);
      }, null, "Failed to fork run");
    },
    [runOperation, registerNewRun],
  );

  const executeReview = useCallback(
    async (
      selectedWorkspace: string,
      selectedProvider: string,
      target: ReviewTarget,
      model?: string,
      conversationSettings?: ConversationSettings,
    ): Promise<string | null> => {
      if (!selectedWorkspace || !selectedProvider) {
        toast.error("Please select a workspace and provider");
        return null;
      }

      return runOperation(async (accountId) => {
        const result = await appApi.runs.executeReview({
          accountId,
          workspaceId: selectedWorkspace,
          spaceId: activeSpaceId || undefined,
          mode: activeSpace?.mode,
          providerId: selectedProvider,
          target,
          model: model || undefined,
          conversationSettings,
        });

        if (!result.success) {
          throw new Error(result.error || "Failed to start review");
        }

        return registerNewRun(result.data.runId);
      }, null, "Failed to execute review");
    },
    [runOperation, registerNewRun, activeSpaceId, activeSpace?.mode],
  );

  const checkCanResume = useCallback(
    async (runId: string): Promise<boolean> => {
      try {
        const result = await appApi.runs.canResume(runId);
        return result.success && result.data === true;
      } catch {
        return false;
      }
    },
    [],
  );

  return {
    isLoading,
    error,
    createVoiceConversation,
    executeRun,
    continueRun,
    forkRun,
    executeReview,
    checkCanResume,
  };
}
