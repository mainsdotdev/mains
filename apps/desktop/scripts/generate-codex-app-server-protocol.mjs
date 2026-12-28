#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = path.join(
  desktopRoot,
  "../../packages/backend/src/modules/providers/adapters/codex/codex-app-server-protocol/generated",
);
const codexBinary = process.env.CODEX_BINARY || "codex";
const temporaryRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "mains-codex-protocol-"),
);

// Keep this list focused on the protocol surfaces consumed as typed data by
// the Codex adapter. Transitive imports are discovered automatically.
const roots = [
  "InitializeParams.ts",
  "InitializeResponse.ts",
  "v2/CommandExecutionRequestApprovalParams.ts",
  "v2/CommandExecutionRequestApprovalResponse.ts",
  "v2/FileChangeRequestApprovalParams.ts",
  "v2/FileChangeRequestApprovalResponse.ts",
  "v2/FileChangePatchUpdatedNotification.ts",
  "v2/ModelSafetyBufferingUpdatedNotification.ts",
  "v2/ModelVerificationNotification.ts",
  "v2/ItemGuardianApprovalReviewStartedNotification.ts",
  "v2/ItemGuardianApprovalReviewCompletedNotification.ts",
  "v2/StrictReviewRequiredNotification.ts",
  "v2/HookStartedNotification.ts",
  "v2/HookCompletedNotification.ts",
  "v2/HooksListParams.ts",
  "v2/HooksListResponse.ts",
  "v2/ConfigBatchWriteParams.ts",
  "v2/ConfigReadParams.ts",
  "v2/ConfigValueWriteParams.ts",
  "v2/ConfigWriteResponse.ts",
  "v2/PermissionProfileListParams.ts",
  "v2/PermissionProfileListResponse.ts",
  "v2/ConfigRequirementsReadResponse.ts",
  "v2/AppsInstalledParams.ts",
  "v2/AppsInstalledResponse.ts",
  "v2/AppsListParams.ts",
  "v2/AppsListResponse.ts",
  "v2/AppsReadParams.ts",
  "v2/AppsReadResponse.ts",
  "v2/AccountVoiceSettingsReadParams.ts",
  "v2/AccountVoiceSettingsReadResponse.ts",
  "v2/AccountVoiceSettingsWriteParams.ts",
  "v2/AccountVoiceSettingsWriteResponse.ts",
  "v2/ConsumeAccountRateLimitResetCreditParams.ts",
  "v2/ConsumeAccountRateLimitResetCreditResponse.ts",
  "v2/ExperimentalFeatureListParams.ts",
  "v2/ExperimentalFeatureListResponse.ts",
  "v2/GetAccountParams.ts",
  "v2/GetAccountResponse.ts",
  "v2/GetAccountRateLimitsParams.ts",
  "v2/GetAccountRateLimitsResponse.ts",
  "v2/ModelListParams.ts",
  "v2/ModelListResponse.ts",
  "v2/ListMcpServerStatusParams.ts",
  "v2/ListMcpServerStatusResponse.ts",
  "v2/McpServerOauthLoginParams.ts",
  "v2/McpServerOauthLoginResponse.ts",
  "v2/McpServerOauthLoginCompletedNotification.ts",
  "v2/McpResourceReadParams.ts",
  "v2/McpResourceReadResponse.ts",
  "v2/McpServerToolCallParams.ts",
  "v2/McpServerToolCallResponse.ts",
  "v2/McpToolCallProgressNotification.ts",
  "v2/PluginInstallParams.ts",
  "v2/PluginInstallResponse.ts",
  "v2/PluginInstalledParams.ts",
  "v2/PluginInstalledResponse.ts",
  "v2/PluginListParams.ts",
  "v2/PluginListResponse.ts",
  "v2/PluginReadParams.ts",
  "v2/PluginReadResponse.ts",
  "v2/PluginUninstallParams.ts",
  "v2/PluginUninstallResponse.ts",
  "v2/ReviewStartParams.ts",
  "v2/ReviewStartResponse.ts",
  "v2/SkillsListParams.ts",
  "v2/SkillsListResponse.ts",
  "v2/ThreadForkParams.ts",
  "v2/ThreadForkResponse.ts",
  "v2/ThreadArchiveParams.ts",
  "v2/ThreadArchiveResponse.ts",
  "v2/ThreadCompactStartParams.ts",
  "v2/ThreadCompactStartResponse.ts",
  "v2/ThreadDeleteParams.ts",
  "v2/ThreadDeleteResponse.ts",
  "v2/ThreadGoalClearParams.ts",
  "v2/ThreadGoalClearResponse.ts",
  "v2/ThreadGoalGetParams.ts",
  "v2/ThreadGoalGetResponse.ts",
  "v2/ThreadGoalSetParams.ts",
  "v2/ThreadGoalSetResponse.ts",
  "v2/ThreadItemsListParams.ts",
  "v2/ThreadItemsListResponse.ts",
  "v2/ThreadMetadataListParams.ts",
  "v2/ThreadMetadataListResponse.ts",
  "v2/ThreadReadParams.ts",
  "v2/ThreadReadResponse.ts",
  "v2/ThreadTurnsListParams.ts",
  "v2/ThreadTurnsListResponse.ts",
  "v2/ThreadRealtimeStartParams.ts",
  "v2/ThreadRealtimeStartResponse.ts",
  "v2/ThreadRealtimeStopParams.ts",
  "v2/ThreadRealtimeStopResponse.ts",
  "v2/ThreadRealtimeListParams.ts",
  "v2/ThreadRealtimeListResponse.ts",
  "v2/ThreadRealtimeListVoicesParams.ts",
  "v2/ThreadRealtimeListVoicesResponse.ts",
  "v2/ThreadRealtimeStartedNotification.ts",
  "v2/ThreadRealtimeSdpNotification.ts",
  "v2/ThreadRealtimeErrorNotification.ts",
  "v2/ThreadRealtimeClosedNotification.ts",
  "v2/ThreadRealtimeItemAddedNotification.ts",
  "v2/ThreadRealtimeItemStartedNotification.ts",
  "v2/ThreadRealtimeItemTranscriptDeltaNotification.ts",
  "v2/ThreadRealtimeItemCompletedNotification.ts",
  "v2/ThreadRealtimeTranscriptDeltaNotification.ts",
  "v2/ThreadRealtimeTranscriptDoneNotification.ts",
  "v2/ThreadResumeParams.ts",
  "v2/ThreadResumeResponse.ts",
  "v2/ThreadSampleParams.ts",
  "v2/ThreadSampleResponse.ts",
  "v2/ThreadStartParams.ts",
  "v2/ThreadStartResponse.ts",
  "v2/ThreadUnarchiveParams.ts",
  "v2/ThreadUnarchiveResponse.ts",
  "v2/ThreadUnsubscribeParams.ts",
  "v2/ThreadUnsubscribeResponse.ts",
  "v2/TurnInterruptParams.ts",
  "v2/TurnInterruptResponse.ts",
  "v2/TurnStartParams.ts",
  "v2/TurnStartResponse.ts",
  "v2/TurnSteerParams.ts",
  "v2/TurnSteerResponse.ts",
];

function normalizeVersion(rawVersion) {
  return rawVersion.match(/\d+\.\d+\.\d+(?:-[^\s]+)?/)?.[0] ?? rawVersion.trim();
}

function importedFiles(relativePath) {
  const absolutePath = path.join(temporaryRoot, relativePath);
  const source = fs.readFileSync(absolutePath, "utf8");
  const directory = path.posix.dirname(relativePath);
  const dependencies = [];
  for (const match of source.matchAll(/from\s+"(\.[^"]+)"/g)) {
    const dependency = path.posix.normalize(
      path.posix.join(directory, `${match[1]}.ts`),
    );
    dependencies.push(dependency);
  }
  return dependencies;
}

try {
  execFileSync(
    codexBinary,
    // `--experimental` is required: `collaborationMode` (turn/start) and
    // `dynamicTools` (thread/start) are experimental fields, absent from the
    // stable schema. The driver declares `experimentalApi: true` at
    // initialize and sends both, so it must be typed against the same
    // surface it negotiates.
    ["app-server", "generate-ts", "--experimental", "--out", temporaryRoot],
    { stdio: "inherit" },
  );

  const pending = [...roots];
  const selected = new Set();
  while (pending.length > 0) {
    const relativePath = pending.pop();
    if (!relativePath || selected.has(relativePath)) continue;
    if (!fs.existsSync(path.join(temporaryRoot, relativePath))) {
      throw new Error(`Generated protocol file is missing: ${relativePath}`);
    }
    selected.add(relativePath);
    pending.push(...importedFiles(relativePath));
  }

  fs.rmSync(outputRoot, { recursive: true, force: true });
  for (const relativePath of [...selected].sort()) {
    const source = path.join(temporaryRoot, relativePath);
    const destination = path.join(outputRoot, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }

  const cliVersion = normalizeVersion(
    execFileSync(codexBinary, ["--version"], { encoding: "utf8" }),
  );
  const files = [...selected].sort().map((relativePath) => {
    const contents = fs.readFileSync(path.join(outputRoot, relativePath));
    return {
      path: relativePath,
      sha256: crypto.createHash("sha256").update(contents).digest("hex"),
    };
  });
  fs.writeFileSync(
    path.join(outputRoot, "manifest.json"),
    `${JSON.stringify({ cliVersion, files }, null, 2)}\n`,
  );
  process.stdout.write(
    `Generated ${files.length} Codex app-server protocol files from CLI ${cliVersion}.\n`,
  );
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
