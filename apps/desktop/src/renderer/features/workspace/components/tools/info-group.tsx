import {
  memo,
  useState,
  useEffect,
  useRef,
  useCallback,
  type MouseEvent,
} from "react";
import { useGetAccountQuery } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { consumePendingAppEditWelcome } from "@/lib/redux/slices/workspaceSlice";
import { useAssistantOverviewQuery } from "@/lib/redux/api/assistantsApi";
import { AssistantProfileSetupHistory, AssistantSetupMessage } from "@/features/assistants/components/assistant-profile-setup";
import { AssistantTaskCard } from "@/features/assistants/components/assistant-task-card";
import { readAssistantTaskInput, type AssistantWelcomeQuestion } from "@mains/contracts/assistants";
import { readAtlasPageMentions } from "@mains/contracts/atlas";
import { readChatMentions, readChatSelections } from "@mains/contracts/chat-mentions";
import { AgentMarkdown } from "@/components/agent-markdown";
import { getProviderVariantById } from "@/lib/provider-variants";
import type { EventGroup } from "../../lib/group-events";
import { Code, Globe } from "@/components/ui/icons/space";
import {
  Picture,
  FileIconComponent,
  Codex,
  External,
  ArrowUp,
  Finder,
  Mains,
} from "@/components/ui/icons";
import { ProviderIcon } from "../provider-icon";
import { ImagePreviewModal } from "../image-preview-modal";
import {
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Text,
  toast,
} from "@/components/ui";
import { appApi } from "@/lib/transport";
import { useAttachmentImage } from "../../lib/attachment-image";
import { AttachmentImagePreview } from "../attachment-image-preview";
import { useLazyGetAppsForFileQuery } from "@/lib/redux/api";
import { useLocalImageUrl } from "@/hooks/use-local-image-url";
import { useOpenFileInEditor } from "../../hooks/use-open-file-in-editor";
import { useDocumentViewer } from "@/hooks/use-document-viewer";
import { useCapabilities } from "@/lib/platform";
import { useSaveToAtlas } from "@/features/atlas/hooks/use-save-to-atlas";
import { DocumentArtifact } from "@/features/workspace/components/tools/document-artifact";
import { ImageGenerationLoader } from "@/features/workspace/components/tools/image-generation-loader";
import { VisualizationArtifact } from "@/features/workspace/components/tools/visualization-artifact";
import { HtmlAppArtifact } from "./html-app-artifact";
import { HTML_APP_ARTIFACT_SOURCE } from "@mains/contracts/html-apps";
import { classifyDocType, type DocType } from "@/lib/document-viewer";
import { useSmoothText } from "../../hooks/use-smooth-text";
import {
  PromptMarkdown,
  promptMessageMentionsFile,
  type PromptMarkdownSkill,
  type PromptMarkdownFile,
} from "../prompt-markdown";
import type { BrowserAnnotation } from "@mains/contracts/browser-annotations";
import { readReviewComments } from "@mains/contracts/review-comments";
import { readTerminalSelections } from "@mains/contracts/terminal";
import { ChatSelectionAttachment } from "../chat-selection-attachment";
import { TerminalSelectionAttachment } from "../terminal-selection-attachment";
import { ReviewCommentsAttachment } from "../review-comments-attachment";
import { PromptBrowserAnnotations } from "./prompt-browser-annotations";
import { readDocumentAnnotations } from "@mains/contracts/document-annotations";
import { DocumentAnnotationsAttachment } from "../document-annotations-attachment";
import { VoiceTaskCard } from "../voice-task-card";
import type { VoiceTaskLink } from "@mains/contracts/realtime";
import { AskUserQuestionDisplay } from "./ask-user-question-display";
import { CodexAsyncQuestionCard } from "./codex-async-question-card";
import { MateQuestionAnswer, MateQuestionBubble } from "./mate-question-bubble";
import { isUserQuestionTool, readQuestionReplyEvent, readQuestionToolEntries } from "../../lib/user-question-content";
import {
  readAsyncQuestionAnswer,
  readAsyncQuestionReply,
  readAsyncQuestions,
  readAsyncQuestionState,
} from "@mains/contracts/async-questions";
import { useReplicaView } from "@/hooks/use-replica-view";
import { ReplicaImage } from "../replica-image";
import { ReplicaFile } from "../replica-file";

interface PromptAttachment {
  attachmentId?: string;
  name: string;
  type: "image" | "document";
  mimeType: string;
  dataUrl?: string;
  captureName?: string;
  sourcePath?: string;
  /** The durable copy saved for this turn (absent on older prompts). */
  path?: string;
}

type PromptPreview = {
  name: string;
  dataUrl: string;
  attachmentId?: string;
  runId?: string;
};

function PromptPreviewModal({
  preview,
  onClose,
}: {
  preview: PromptPreview;
  onClose: () => void;
}) {
  return preview.attachmentId && preview.runId ? (
    <AttachmentImagePreview
      runId={preview.runId}
      attachmentId={preview.attachmentId}
      name={preview.name}
      fallbackSrc={preview.dataUrl}
      onClose={onClose}
    />
  ) : (
    <ImagePreviewModal
      name={preview.name}
      src={preview.dataUrl}
      onClose={onClose}
    />
  );
}

function PromptImageAttachment({
  attachment,
  runId,
  onPreview,
}: {
  attachment: PromptAttachment;
  runId?: string;
  onPreview: (image: PromptPreview) => void;
}) {
  const {
    observe,
    src: storedSrc,
    error: storedError,
  } = useAttachmentImage(runId, attachment.attachmentId);
  const legacy = useLocalImageUrl(
    attachment.attachmentId
      ? undefined
      : attachment.dataUrl ||
          attachment.path ||
          (attachment.captureName
            ? `mains-capture://cap/${encodeURIComponent(attachment.captureName)}`
            : attachment.sourcePath),
  );
  const src = attachment.attachmentId ? storedSrc : legacy;
  return src || (attachment.attachmentId && runId) ? (
    <Button
      ref={observe}
      type="button"
      onClick={() =>
        onPreview({
          name: attachment.name,
          dataUrl: src ?? "",
          attachmentId: attachment.attachmentId,
          runId,
        })
      }
      className="size-20 shrink-0 overflow-hidden rounded-2xl border border-primary-200 dark:border-primary-800 cursor-pointer outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent"
      title={`Click to preview · ${attachment.name}`}
      aria-label={`Preview ${attachment.name}`}
    >
      {src ? (
        <img
          src={src}
          alt={attachment.name}
          draggable={false}
          className="size-full object-cover"
        />
      ) : (
        <span
          className="flex size-full items-center justify-center bg-primary-50 dark:bg-primary-900"
          title={storedError}
        >
          <Picture className="size-5 text-primary-500" />
        </span>
      )}
    </Button>
  ) : (
    <div
      ref={observe}
      className="flex size-20 shrink-0 items-center justify-center rounded-2xl border border-primary-200 bg-primary-50 dark:border-primary-800 dark:bg-primary-900"
      title={storedError ?? attachment.name}
    >
      <Picture className="size-5 text-primary-500" />
    </div>
  );
}

interface InfoGroupProps {
  group: EventGroup;
  runId?: string;
  providerId?: string;
  floatingChat?: boolean;
  bubble?: boolean;
}

const MESSAGE_BUBBLE = "w-fit min-w-0 max-w-transcript-bubble rounded-transcript-bubble bg-primary-100/80 px-4 py-3 dark:bg-primary/8";

function PromptFileAttachment({ file }: { file: PromptMarkdownFile & { displayName: string } }) {
  const openFile = useOpenFileInEditor();
  const Chip = file.isDirectory ? "div" : Button;
  return (
    <Chip
      type={file.isDirectory ? undefined : "button"}
      onClick={file.isDirectory ? undefined : () => void openFile(file.fullPath)}
      className={`flex items-center gap-1.5 px-2 py-1 rounded-xl bg-primary-200/40 dark:bg-primary-200/20 text-xs text-primary-800 dark:text-primary-200 ${file.isDirectory ? "" : "cursor-pointer focus-visible:ring-2 focus-visible:ring-accent/40"}`}
      title={file.fullPath}
    >
      <Code className="size-3 dark:text-primary-300 text-primary-700" />
      <Text as="span" size="inherit" tone="muted">{file.displayName}</Text>
    </Chip>
  );
}

function InfoGroupImpl({
  group,
  runId,
  providerId,
  floatingChat = false,
  bubble = false,
}: InfoGroupProps) {
  const replica = useReplicaView();
  const { data: account } = useGetAccountQuery();
  const { currentData: assistantOverview } = useAssistantOverviewQuery(account?.id ?? "", { skip: !account || !group.events.some(event => Array.isArray(event.metadata?.assistantMentions) && event.metadata.assistantMentions.length > 0) });
  const event = group.events[0];
  const [previewAtt, setPreviewAtt] = useState<PromptPreview | null>(null);
  if (!event) return null;
  if (event.type === "artifact" && event.metadata?.source === HTML_APP_ARTIFACT_SOURCE &&
    typeof event.metadata.appName === "string") {
    const artifactId = Number(/^artifact-(\d+)$/.exec(event.id)?.[1]);
    return <HtmlAppArtifact name={event.metadata.appName} replica={!!replica}
      app={runId && Number.isSafeInteger(artifactId) && artifactId > 0 ? { runId, artifactId } : null} />;
  }
  if (bubble && isUserQuestionTool(event)) {
    const entries = readQuestionToolEntries(event);
    return entries.length ? <MateQuestionBubble entries={entries} /> : null;
  }
  if (replica && runId && event.type === "artifact" && event.metadata?.kind === "image") {
    return <>{group.events.map((row) => {
      const id = /^artifact-(-?\d+)$/.exec(row.id)?.[1];
      return id ? <ReplicaImage key={row.id} runId={runId} artifactId={Number(id)} name={String(row.metadata?.fileName ?? row.metadata?.title ?? "image.png")} /> : null;
    })}</>;
  }
  if (replica && runId && event.type === "artifact" && ["document", "file", "visualization"].includes(String(event.metadata?.kind))) {
    const id = /^artifact-(-?\d+)$/.exec(event.id)?.[1];
    return id ? <ReplicaFile runId={runId} artifactId={Number(id)} name={String(event.metadata?.fileName ?? event.metadata?.title ?? "file")} /> : null;
  }
  if (replica && event.type === "artifact" && ["image", "document", "file", "visualization", "image_generation"].includes(String(event.metadata?.kind))) {
    return <Text as="div" size="xs" tone="muted" className="my-3">File available on {replica.label}</Text>;
  }
  if (event.type === "artifact" && event.metadata?.source === "assistant_assignment" && typeof event.metadata.assignmentId === "string") {
    return replica ? <Text size="xs" tone="subtle">Mate task available on {replica.label}</Text> : <AssistantTaskCard assignmentId={event.metadata.assignmentId} runId={runId} />;
  }
  const taskInput = event.type === "artifact" ? readAssistantTaskInput(event.metadata?.assistantTaskInput) : null;
  if (taskInput) {
    // The canonical task card owns delivery/status activity; keep these native prompt boundaries out of user bubbles.
    if (taskInput.kind !== "request") return null;
    return replica ? <Text size="xs" tone="subtle">Mate task available on {replica.label}</Text> : <AssistantTaskCard assignmentId={taskInput.assignmentId} runId={runId} />;
  }
  if (event.type === "artifact" && event.metadata?.kind === "voice-task") {
    const task = event.metadata.voiceTask as VoiceTaskLink | undefined;
    return task && typeof task.id === "string" ? (
      <VoiceTaskCard task={task} />
    ) : null;
  }

  if (event.type === "artifact" && event.metadata?.kind === "user-prompt") {
    const questionReply = bubble ? readQuestionReplyEvent(event) : null;
    if (questionReply) return group.representedByQuestion ? null : <div className="flex min-w-0 flex-col gap-2">
      {questionReply.answers.map((answer, index) => <MateQuestionAnswer key={index}>{answer}</MateQuestionAnswer>)}
    </div>;
    const message = (event.content ?? "").trim();
    const isAsyncQuestionReply =
      readAsyncQuestionReply(event.metadata.asyncQuestionReply) !== null;
    const providerTint = providerId && getProviderVariantById(providerId)?.userBubbleTintClassName;
    const promptBubbleStyle = bubble
      ? "rounded-2xl bg-mate-user-bubble"
      : providerTint
        ? `rounded-transcript-bubble bg-provider-user-bubble ${providerTint}`
        : `rounded-2xl ${floatingChat ? "bg-primary-200/70" : "bg-primary-50"} dark:bg-primary/5`;
    const isReview = event.metadata?.isReview === true;
    const issues = (event.metadata?.issues ?? []) as Array<{
      provider: string;
      number?: number | null;
      title: string;
    }>;
    const signals = (event.metadata?.signals ?? []) as Array<{
      source: string;
      level: string;
      title: string;
    }>;
    const files = (
      (event.metadata?.files ?? []) as Array<{
        path: string;
        type?: "file" | "directory";
      }>
    ).map((f) => {
      const lastSlash = f.path.lastIndexOf("/");
      const fileName = f.path.substring(lastSlash + 1);
      const dir = f.path.substring(0, lastSlash);
      const parentSlash = dir.lastIndexOf("/");
      const parent = dir.substring(parentSlash + 1);
      return {
        fullPath: f.path,
        basename: fileName,
        isDirectory: f.type === "directory",
        displayName: parent ? `${parent}/${fileName}` : fileName,
      };
    });
    const attachments = ((event.metadata?.attachments ?? []) as PromptAttachment[]).filter((attachment) => !replica || !!attachment.attachmentId)
      .map((attachment) => replica ? { attachmentId: attachment.attachmentId, name: attachment.name, type: attachment.type, mimeType: attachment.mimeType } : attachment);
    const annotations = (
      (event.metadata?.browserAnnotations ?? []) as BrowserAnnotation[]
    ).filter(
      (annotation) =>
        Array.isArray(annotation.elements) && annotation.elements.length > 0,
    );
    const reviewComments = readReviewComments(event.metadata?.reviewComments);
    const chatSelections = readChatSelections(event.metadata?.chatSelections);
    const terminalSelections = readTerminalSelections(event.metadata?.terminalSelections);
    const documentAnnotations = [...readDocumentAnnotations(event.metadata?.documentAnnotations), ...readDocumentAnnotations(event.metadata?.presentationAnnotations)];
    const mentions = (event.metadata?.assistantMentions ?? []) as Array<{ id: string; name: string; token: string }>;
    const atlasPages = readAtlasPageMentions(event.metadata?.atlasPageMentions);
    const skills = [...((event.metadata?.skills ?? []) as PromptMarkdownSkill[]), ...mentions.map(m => ({ name: m.id, displayName: m.name, token: m.token, scope: "assistant", assistantId: m.id, assistantAvatar: assistantOverview?.assistants.find(a => a.id === m.id)?.avatar }))];

    if (isReview) {
      const reviewTarget = event.metadata?.reviewTarget as string | undefined;
      const targetLabel =
        reviewTarget === "uncommittedChanges"
          ? "Uncommitted Changes"
          : reviewTarget === "baseBranch"
            ? "Branch Diff"
            : reviewTarget === "commit"
              ? "Commit"
              : "Code";

      return (
        <div className="w-full overflow-hidden">
          <div className="w-full py-2 flex justify-end">
            {/* Tinted with the accent, which follows the app theme. */}
            <div className="px-3.5 py-2 rounded-2xl bg-accent/12 dark:bg-accent/15">
              {" "}
              <div className="px-4 py-2 rounded-2xl bg-accent/10 dark:bg-accent/10 border border-accent/60 dark:border-accent/10">
                <div className="flex items-center gap-2 text-accent">
                  <Codex className="size-3.5 shrink-0" />
                  <div className="flex items-center gap-1.5">
                    <Text as="span" size="xs" tone="inherit">
                      {targetLabel}
                    </Text>
                  </div>
                </div>
                {message && (
                  <Text size="xs" tone="inherit" className="text-accent mt-1.5" data-chat-search-text="">
                    {message}
                  </Text>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    const externalFiles = files.filter(
      (file) => !promptMessageMentionsFile(message, file.fullPath),
    );
    const imageAttachments = attachments.filter((att) => att.type === "image");
    const documentAttachments = attachments.filter(
      (att) => att.type !== "image",
    );
    return (
      <div className="w-full overflow-hidden">
        <div className="w-full py-2 flex justify-end">
          <div className={`flex min-w-0 flex-col items-end gap-2 ${bubble ? "w-fit max-w-transcript-bubble" : "max-w-[80%]"}`}>
            {!!event.metadata?.voiceDelegation && (
              <Text
                as="span"
                size="xs"
                tone="muted"
                className="flex items-center gap-1.5"
              >
                <Codex className="size-3" /> Sent from voice conversation
              </Text>
            )}
            {imageAttachments.length > 0 && (
              <div className="flex flex-wrap justify-end gap-2">
                {imageAttachments.map((attachment, index) => (
                  <PromptImageAttachment
                    key={`${attachment.name}-${index}`}
                    attachment={attachment}
                    runId={runId}
                    onPreview={setPreviewAtt}
                  />
                ))}
              </div>
            )}
            {documentAttachments.map((att, index) => (
              <AttachmentDocumentCard
                key={`${att.name}-${index}`}
                name={att.name}
                filePath={att.path}
                runId={runId}
                attachmentId={att.attachmentId}
              />
            ))}
            {annotations.length > 0 && (
              <PromptBrowserAnnotations annotations={annotations} />
            )}
            {reviewComments.length > 0 && (
              <ReviewCommentsAttachment comments={reviewComments} />
            )}
            {chatSelections.length > 0 && (
              <ChatSelectionAttachment selections={chatSelections} />
            )}
            {terminalSelections.length > 0 && (
              <TerminalSelectionAttachment selections={terminalSelections} />
            )}
            {documentAnnotations.length > 0 && (
              <DocumentAnnotationsAttachment annotations={documentAnnotations} />
            )}
            {message && (
              <Text
                as="div"
                size="inherit"
                tone={bubble ? "inherit" : "default"}
                className={`min-w-13 max-w-full ${isAsyncQuestionReply ? "px-3 py-1.5" : "px-3.5 py-2"} ${promptBubbleStyle}`}
              >
                <div
                  data-chat-search-text=""
                  className={`prose prose-sm dark:prose-invert mx-auto w-fit max-w-full text-left [&>.document-list:last-child]:mb-0 ${
                    isAsyncQuestionReply
                      ? "[&_.document-paragraph]:text-sm [&_.document-paragraph]:leading-5 [&_.document-paragraph]:my-0.5 [&_.document-divider]:my-2 [&>p:is(:first-child,hr+p)]:text-s [&>p:is(:first-child,hr+p)]:text-primary-700 dark:[&>p:is(:first-child,hr+p)]:text-primary-200"
                      : ""
                  }`}
                >
                  <PromptMarkdown
                    skills={skills}
                    atlasPages={atlasPages}
                    chats={readChatMentions(event.metadata?.chatMentions)}
                    canOpenChats={!replica}
                    files={files}
                    providerId={providerId}
                  >
                    {message}
                  </PromptMarkdown>
                </div>
              </Text>
            )}
            {typeof event.metadata?.sendError === "string" && (
              <Text size="xs" tone="secondary">
                {event.metadata.sendError}
              </Text>
            )}
            {previewAtt && (
              <PromptPreviewModal
                preview={previewAtt}
                onClose={() => setPreviewAtt(null)}
              />
            )}
            {(externalFiles.length > 0 ||
              issues.length > 0 ||
              signals.length > 0) && (
              <div className="flex flex-wrap gap-1.5 justify-end">
                {issues.map((issue) => (
                  <div
                    key={`${issue.provider}-${issue.number ?? issue.title}`}
                    className={`flex items-center gap-1.5 px-2 py-2 rounded-xl text-xs bg-primary-200/40 dark:bg-primary-200/20 text-primary-800 dark:text-primary-200`}
                  >
                    <ProviderIcon
                      provider={issue.provider}
                      className="w-3 h-3"
                      fallback="text"
                    />
                    <span className="truncate max-w-60">
                      {issue.number ? `#${issue.number} ` : ""}
                      {issue.title}
                    </span>
                  </div>
                ))}
                {signals.map((signal) => (
                  <div
                    key={`${signal.source}-${signal.title}`}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-xl text-xs bg-primary-200 dark:bg-primary-400 text-primary-600 dark:text-primary-400"
                  >
                    <ProviderIcon
                      provider={signal.source}
                      className="w-3 h-3"
                      fallback="text"
                    />
                    <span className="truncate max-w-60">{signal.title}</span>
                  </div>
                ))}
                {externalFiles.map((file) => (
                  <PromptFileAttachment key={file.fullPath} file={file} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
  //TODO: Show SDK user messages
  if (event.type === "log" && event.metadata?.level === "sdk-user") {
    return <div className="display-none" />;
  }

  if (event.type === "artifact" && event.metadata?.kind === "image") {
    // Consecutive image artifacts arrive merged into one group (see
    // `groupEvents`) — a single image keeps its usual preview, while several
    // share a selected preview and a compact thumbnail rail.
    const images = group.events
      .filter((e) => e.type === "artifact" && e.metadata?.kind === "image")
      .map((e) => {
        const absPath = (e.metadata?.path as string | undefined) ?? "";
        const hash = e.metadata?.imageContentHash;
        return {
          absPath,
          // A later turn can deliver new bytes at the same path.
          version: typeof hash === "string" ? hash : e.id,
          fileName:
            (e.metadata?.fileName as string | undefined) ??
            absPath.split("/").pop() ??
            "image",
        };
      })
      .filter((img) => img.absPath);
    if (images.length === 0) return null;
    return (
      <div className="overflow-hidden">
        {images.length === 1 ? (
          <ImageArtifact
            key={images[0].absPath}
            runId={runId}
            image={images[0]}
            onPreview={setPreviewAtt}
          />
        ) : (
          <ImageArtifactGallery
            runId={runId}
            images={images}
            onPreview={setPreviewAtt}
          />
        )}
        {previewAtt && (
          <PromptPreviewModal
            preview={previewAtt}
            onClose={() => setPreviewAtt(null)}
          />
        )}
      </div>
    );
  }

  if (
    event.type === "artifact" &&
    event.metadata?.kind === "image_generation"
  ) {
    return <ImageGenerationLoader startedAt={event.timestamp} />;
  }

  if (event.type === "artifact" && event.metadata?.kind === "document") {
    const absPath = (event.metadata?.path as string | undefined) ?? "";
    if (!absPath) return null;
    const fileName =
      (event.metadata?.fileName as string | undefined) ??
      absPath.split("/").pop() ??
      "document";
    const docType =
      (event.metadata?.docType as DocType | undefined) ??
      classifyDocType(fileName, true);
    if (!docType) return null;
    return (
      <div className="overflow-hidden">
        <DocumentArtifact
          runId={runId}
          absPath={absPath}
          fileName={fileName}
          docType={docType}
          byteSize={
            typeof event.metadata?.byteSize === "number"
              ? event.metadata.byteSize
              : undefined
          }
        />
      </div>
    );
  }

  if (event.type === "artifact" && event.metadata?.kind === "visualization") {
    const absPath = (event.metadata?.path as string | undefined) ?? "";
    if (!absPath) return null;
    const title = event.metadata?.title as string | undefined;
    const mode = event.metadata?.mode === "wide" ? "wide" : undefined;
    return (
      <VisualizationArtifact absPath={absPath} title={title} mode={mode} />
    );
  }

  if (event.type === "artifact" && event.metadata?.source === "html_app_edit_welcome" && runId && !replica) {
    return <HtmlAppEditWelcome key={event.id} runId={runId} content={event.content} bubble={bubble} />;
  }

  if (event.type === "artifact" && event.metadata?.source === "assistant_welcome") {
    const setup = (event.metadata.question as AssistantWelcomeQuestion | undefined)?.profileSetup;
    const body = <div data-chat-search-text="" className={bubble ? MESSAGE_BUBBLE : "py-3"}><AgentMarkdown>{event.content}</AgentMarkdown></div>;
    return <div className="space-y-3 text-sm text-primary-900 dark:text-primary-100">
      {setup?.saved && <AssistantProfileSetupHistory setup={setup} recordedAt={event.timestamp} showFooter={bubble} />}
      {bubble ? <AssistantSetupMessage content={event.content} receivedAt={setup?.savedAt ?? event.timestamp}>{body}</AssistantSetupMessage> : body}
    </div>;
  }

  // Codex delivers async questions on agentMessage items. Their report
  // artifacts retain the structured fields, including in saved conversations.
  if (
    event.type === "artifact" &&
    event.metadata?.source === "codex_async_questions"
  ) {
    const questions = readAsyncQuestions(event.metadata.questions);
    const artifactId = /^artifact-(\d+)$/.exec(event.id)?.[1];
    if (questions.length > 0) {
      const answer = readAsyncQuestionAnswer(event.metadata.asyncQuestionAnswer);
      if ((!replica || bubble) && runId && artifactId)
        return (
          <CodexAsyncQuestionCard
            runId={runId}
            artifactId={Number(artifactId)}
            questions={questions}
            answer={answer?.artifactId === Number(artifactId) ? answer : null}
            state={readAsyncQuestionState(event.metadata.asyncQuestionState)}
            bubble={bubble}
          />
        );
      if (bubble) return <MateQuestionBubble entries={questions.map(({ title, options }, index) => ({
        question: { question: title, options: options?.map(label => ({ label })) },
        answer: answer?.answers[index],
      }))} />;
      return (
        <AskUserQuestionDisplay
          params={{
            questions: questions.map(({ title, options }) => ({
              question: title,
              options: options?.map((label) => ({ label })),
            })),
          }}
        />
      );
    }
  }

  if (event.type === "artifact") {
    const content = event.content;
    const isStreaming = event.metadata?.streaming === true;

    return (
      <ArtifactBody
        reply={event.metadata?.kind === "report"}
        content={content}
        bubble={bubble}
        isStreaming={isStreaming}
        interrupted={event.metadata?.interrupted === true}
        previewAtt={previewAtt}
        onPreview={setPreviewAtt}
      />
    );
  }

  // A warning or an error is the one kind of log the reader has to notice, so
  // it does not wear the same recessive tone as the rest of the system chrome.
  const logLevel = event.type === "log" ? event.metadata?.level : undefined;
  const tone =
    logLevel === "error"
      ? "danger"
      : logLevel === "warn"
        ? "warning"
        : "subtle";

  return (
    <div className="py-1.5 flex items-start gap-2">
      <Text as="span" tone={tone}>
        {event.content}
      </Text>
    </div>
  );
}

/**
 * A document attached to a sent prompt: type icon, file name, and type label.
 * Opens in the document viewer when the prompt recorded its on-disk copy and
 * the viewer can render the format.
 */
function AttachmentDocumentCard({
  name,
  filePath,
  runId,
  attachmentId,
}: {
  name: string;
  filePath?: string;
  runId?: string;
  attachmentId?: string;
}) {
  const { open } = useDocumentViewer();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : undefined;
  const docType =
    filePath || (runId && attachmentId) ? classifyDocType(name) : null;
  const className =
    "flex w-60 max-w-full glass-card items-center gap-3 rounded-2xl  p-1.5 pr-3 text-primary-950 dark:text-primary";
  const content = (
    <>
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-100 dark:bg-primary-950">
        <FileIconComponent
          fileName={name}
          extension={extension}
          className="size-5"
        />
      </div>
      <div className="flex min-w-0 flex-col text-left">
        <Text as="span" size="sm" tone="contrast" className="truncate">
          {name}
        </Text>
        <Text as="span" size="xs" tone="subtle">
          {extension ? extension.toUpperCase() : "Document"}
        </Text>
      </div>
    </>
  );

  if ((!filePath && !(runId && attachmentId)) || !docType) {
    return (
      <div className={className} title={name}>
        {content}
      </div>
    );
  }
  return (
    <Button
      type="button"
      onClick={async () => {
        try {
          let resolved = filePath;
          if (!resolved && runId && attachmentId) {
            const result = await appApi.runArtifacts.resolveAttachmentPath({
              runId,
              attachmentId,
            });
            if (!result.success) throw new Error(result.error);
            resolved = result.data;
          }
          if (resolved) open({ path: resolved, fileName: name, docType });
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : "Could not open attachment",
          );
        }
      }}
      className={`${className} cursor-pointer outline-none transition-colors hover:bg-primary-100 focus-visible:ring-2 focus-visible:ring-accent dark:hover:bg-primary-800/60`}
      title={`Open ${name}`}
      aria-label={`Open ${name}`}
    >
      {content}
    </Button>
  );
}

interface GeneratedImage {
  absPath: string;
  fileName: string;
  version: string;
}

function ImageArtifactGallery({
  runId,
  images,
  onPreview,
}: {
  runId?: string;
  images: GeneratedImage[];
  onPreview: (att: { name: string; dataUrl: string }) => void;
}) {
  const [selectedPath, setSelectedPath] = useState(images[0].absPath);
  const selected =
    images.find((image) => image.absPath === selectedPath) ?? images[0];
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ top: false, bottom: false });

  const updateFade = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setFade((current) =>
      current.top === top && current.bottom === bottom
        ? current
        : { top, bottom },
    );
  }, []);

  useEffect(() => {
    updateFade();
    const observer = new ResizeObserver(updateFade);
    if (scrollRef.current) observer.observe(scrollRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [updateFade]);

  const mask = `linear-gradient(to bottom, ${
    fade.top ? "transparent, black 3rem" : "black"
  }, ${fade.bottom ? "black calc(100% - 3rem), transparent" : "black"})`;

  return (
    <div className="relative my-4 w-full max-w-165">
      <div className="mr-17 min-w-0 sm:mr-21">
        <ImageArtifact
          key={selected.absPath}
          runId={runId}
          image={selected}
          onPreview={onPreview}
          variant="gallery"
        />
      </div>
      <div
        ref={scrollRef}
        role="group"
        aria-label="Generated images"
        onScroll={updateFade}
        className="noscrollbar absolute inset-y-0 right-0 w-14 overflow-y-auto sm:w-18"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      >
        <div ref={contentRef} className="flex flex-col gap-2 p-0.5">
          {images.map((image, index) => (
            <ImageGalleryThumbnail
              key={`${image.absPath}-${index}`}
              image={image}
              index={index}
              total={images.length}
              selected={image.absPath === selected.absPath}
              onSelect={() => setSelectedPath(image.absPath)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function ImageGalleryThumbnail({
  image,
  index,
  total,
  selected,
  onSelect,
}: {
  image: GeneratedImage;
  index: number;
  total: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const url = useLocalImageUrl(image.absPath, undefined, image.version);
  const [failedUrl, setFailedUrl] = useState<string>();

  return (
    <Button
      type="button"
      onClick={onSelect}
      aria-label={`Select image ${index + 1} of ${total}: ${image.fileName}`}
      aria-pressed={selected}
      title={image.fileName}
      className={`flex aspect-square w-full shrink-0 items-center justify-center overflow-hidden rounded-2xl  transition-colors focus-visible:ring-2 focus-visible:ring-accent/20 ${
        selected ? "border border-accent/40 outline-none" : "glass-outline"
      }  `}
    >
      {url && url !== failedUrl ? (
        <img
          key={url}
          src={url}
          alt=""
          className="size-full object-contain"
          loading="lazy"
          draggable={false}
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <Picture className="size-5 text-primary-500" aria-hidden />
      )}
    </Button>
  );
}

function ImageArtifact({
  runId,
  image: { absPath, fileName, version },
  onPreview,
  variant = "preview",
}: {
  image: GeneratedImage;
  onPreview: (att: { name: string; dataUrl: string }) => void;
  runId?: string;
  /** `gallery` fills the selected-image stage; `preview` keeps the single-image size. */
  variant?: "preview" | "gallery";
}) {
  const atlas = useSaveToAtlas();
  const url = useLocalImageUrl(absPath, undefined, version);
  const { revealInFolder } = useCapabilities();
  const [failedUrl, setFailedUrl] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    x: number;
    y: number;
    anchorTop?: number;
  }>({ x: 0, y: 0 });
  const openBtnRef = useRef<HTMLButtonElement>(null);
  const [fetchApps, { data: handlerApps = [], isFetching }] =
    useLazyGetAppsForFileQuery();

  useEffect(() => {
    if (menuOpen) {
      void fetchApps(absPath, true);
    }
  }, [menuOpen, absPath, fetchApps]);

  const openInMains = () => {
    if (!url) return;
    setMenuOpen(false);
    onPreview({ name: fileName, dataUrl: url });
  };

  const openMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (openBtnRef.current) {
      const r = openBtnRef.current.getBoundingClientRect();
      const menuWidth = 288;
      setMenuPos({
        x: Math.max(8, r.right - menuWidth),
        y: r.bottom + 6,
        anchorTop: r.top - 6,
      });
    }
    setMenuOpen(true);
  };

  const openWithBundle = (bundleId: string) => {
    setMenuOpen(false);
    void window.api.shell.openFileWithBundle(absPath, bundleId);
  };

  const showInFinder = () => {
    setMenuOpen(false);
    void window.api.shell.showItemInFolder(absPath);
  };

  const menu = (
    <DropdownMenu
      isOpen={menuOpen}
      aria-label="Image actions"
      position={menuPos}
      onClose={() => setMenuOpen(false)}
      minWidth={288}
      origin="right"
      className="w-72"
      scrollable
    >
      <DropdownMenuItem onClick={openInMains}>
        <Mains className="size-4 shrink-0" />
        Show Image
      </DropdownMenuItem>
      {runId && (
        <DropdownMenuItem
          disabled={atlas.saving}
          onClick={() => {
            setMenuOpen(false);
            void atlas.save(runId, absPath);
          }}
        >
          <Globe className="size-4 shrink-0" />
          Save to Atlas
        </DropdownMenuItem>
      )}
      {revealInFolder && (
        <DropdownMenuItem onClick={showInFinder}>
          <Finder className="size-4 shrink-0" />
          Show in Finder
        </DropdownMenuItem>
      )}
      {isFetching ? (
        <Text as="div" size="xs" tone="subtle" className="px-3 py-2">
          Loading applications…
        </Text>
      ) : (
        handlerApps.map((app) => (
          <DropdownMenuItem
            key={app.bundleId}
            onClick={() => openWithBundle(app.bundleId)}
          >
            {app.icon ? (
              <img
                src={app.icon}
                alt=""
                draggable={false}
                className="size-4 shrink-0 rounded-sm"
              />
            ) : (
              <External className="size-4 shrink-0 opacity-70" />
            )}
            <span
              className="min-w-0 flex-1 truncate text-left"
              title={app.name}
            >
              {app.name}
            </span>
          </DropdownMenuItem>
        ))
      )}
    </DropdownMenu>
  );

  return (
    <div
      className={`group/image-preview relative ${variant === "gallery" ? "w-full" : "my-4 w-fit max-w-full"}`}
      title={absPath}
    >
      <Button
        type="button"
        onClick={openInMains}
        className={`block max-w-full overflow-hidden rounded-3xl outline-none focus-visible:ring-2 focus-visible:ring-accent ${variant === "gallery" ? "w-full bg-primary-50 dark:bg-primary-900/85" : ""}`}
        aria-label={`Preview ${fileName} in Mains`}
      >
        <div
          className={`flex items-center justify-center overflow-hidden ${variant === "gallery" ? "aspect-square w-full max-h-144" : "max-h-144 max-w-[24rem]"}`}
        >
          {url && url !== failedUrl ? (
            <img
              key={url}
              src={url}
              alt={fileName}
              className={
                variant === "gallery"
                  ? "block size-full object-contain"
                  : "block h-auto max-h-144 w-auto max-w-full object-contain"
              }
              loading="lazy"
              draggable={false}
              onError={() => setFailedUrl(url)}
            />
          ) : (
            <div
              className={`flex items-center justify-center rounded-2xl bg-primary-100/70 dark:bg-primary-900/70 ${variant === "gallery" ? "size-full" : "h-44 w-72"}`}
            >
              <Picture className="size-7 text-primary-500" />
            </div>
          )}
        </div>
      </Button>
      <Button
        ref={openBtnRef}
        type="button"
        onClick={openMenu}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`Open actions for ${fileName}`}
        className="absolute right-2 top-2 flex items-center gap-1 rounded-lg bg-primary-950 px-2.5 py-1.5 text-xs font-medium text-action-foreground opacity-0 hover:bg-primary-800 group-hover/image-preview:opacity-100 group-focus-within/image-preview:opacity-100 focus-visible:opacity-100"
      >
        Open
        <ArrowUp className="size-3.5  rotate-180" />
      </Button>
      {menu}
    </div>
  );
}

function HtmlAppEditWelcome({ runId, content, bubble }: { runId: string; content: string; bubble: boolean }) {
  const dispatch = useAppDispatch();
  const pending = useAppSelector((state) => state.workspace.pendingAppEditWelcomeRunId === runId);
  const [animateIntro] = useState(pending);
  const displayed = useSmoothText(content, animateIntro);
  const revealing = displayed !== content;

  useEffect(() => {
    if (animateIntro) dispatch(consumePendingAppEditWelcome(runId));
  }, [animateIntro, dispatch, runId]);

  return <div className={`overflow-hidden ${bubble ? MESSAGE_BUBBLE : ""}`}>
    <div className="prose prose-sm dark:prose-invert max-w-none relative grid">
      {revealing && <div aria-hidden className="invisible select-none col-start-1 row-start-1">
        <AgentMarkdown>{content}</AgentMarkdown>
      </div>}
      <div aria-hidden={revealing || undefined} className="col-start-1 row-start-1 self-start">
        <AgentMarkdown isStreaming={revealing} className={revealing ? "streaming-text" : undefined}>{displayed}</AgentMarkdown>
      </div>
    </div>
  </div>;
}

function ArtifactBody({
  reply,
  content,
  bubble,
  isStreaming,
  interrupted,
  previewAtt,
  onPreview,
}: {
  reply: boolean;
  content: string;
  bubble: boolean;
  isStreaming: boolean;
  interrupted: boolean;
  previewAtt: { name: string; dataUrl: string } | null;
  onPreview: (att: { name: string; dataUrl: string } | null) => void;
}) {
  // Bursty SDK chunks are revealed a few characters per frame so the text
  // flows instead of popping in chunk-sized jumps, including the final buffer.
  const displayContent = useSmoothText(content, isStreaming);
  const isRevealing = isStreaming || displayContent !== content;

  return (
    <div className={`overflow-hidden ${bubble ? MESSAGE_BUBBLE : ""}`}>
      <div data-chat-reply={reply || undefined} data-chat-search-text="" className="prose prose-sm dark:prose-invert max-w-none relative">
        <AgentMarkdown
          className={isRevealing ? "streaming-text" : undefined}
          isStreaming={isRevealing || interrupted}
          onImagePreview={onPreview}
        >
          {displayContent}
        </AgentMarkdown>
      </div>
      {previewAtt && (
        <ImagePreviewModal
          name={previewAtt.name}
          src={previewAtt.dataUrl}
          onClose={() => onPreview(null)}
        />
      )}
    </div>
  );
}

/**
 * Memoized so a streamed token re-renders only the changed message, not every
 * historical one. Relies on `reconcileEventGroups` keeping `group` referentially
 * stable for unchanged groups (see `group-events.ts`).
 */
export const InfoGroup = memo(InfoGroupImpl);
