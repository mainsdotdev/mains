import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { eq } from "drizzle-orm";
import { createTestDb } from "../../../test/setup-db";
import { createAccount, createProject, createProvider, createSpace, createRun, createWorkspace } from "../../../test/factories";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import type { DatabaseInstance } from "../../db/types";
import { spaces, providers, appSettings, assistants as assistantProfiles, runs, runArtifacts, pulses, pulseWebhookReceipts, pulseWebhooks, workspaces } from "../../db/schema";
let db: DatabaseInstance;
vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("../providers/adapters", async () => ({
    createWorkAdapter: vi.fn(), couldModifyFiles: () => false,
    emitUserPromptArtifact: (await import("../providers/adapters/adapter.shared")).emitUserPromptArtifact,
}));
import { assistantsService } from "./assistants.service";
import { assistantsRepo } from "./assistants.repo";
import { readLocalSkill } from "./assistant-skills";
import { assistantsMobile } from "./assistants-mobile";
import { assistantWelcome } from "./assistant-welcome";
import { assistantWork } from "./assistant-work";
import { playbooksService } from "../playbooks/playbooks.service";
import { providersService } from "../providers";
import { runsService, runSessionRegistry, listPendingApprovals, handleToolApprovalResponse } from "../runs";
import { clearAllPendingRequests } from "../runs/user-input-broker";
import { insertRunInputArtifact } from "../runs/run-input-artifact";
import { createWorkAdapter } from "../providers/adapters";
import { createFakeDriver } from "../providers/adapters/fake.driver";
import { createWorkRunAdapter } from "../providers/adapters/work-run-core";
import { auditBridgeSchema } from "../bridge/bridge.records";
import { ASSISTANT_ROBOT_AVATARS, type Assistant, type AssistantAssignment } from "@mains/contracts/assistants";
import { PR_REVIEWER_PROFILE, makeMatePackage } from "@mains/contracts/mate-packages";
import { createCodexRequestBroker } from "../providers/adapters/codex/codex-request-broker";
import { pulseService } from "../pulse";
import { pulseWebhookService } from "../pulse/pulse-webhooks";
import { makePulseWebhookKey, sealPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";
import { PULSE_WEBHOOK_TTL_MS, type PulseWebhookDelivery } from "@mains/contracts/pulse-webhooks";
import { pullRequestsService } from "../pullRequests";
import { dispatchMainsTool, toClaudeTools } from "../providers/adapters/mains-tools.registry";
import type { WorkRunRealtimeRequest } from "../../../shared/adapter.types";
import type { RunRealtimeEvent } from "@mains/contracts/realtime";
let cleanup: () => void, restore: () => void, root: string;
let driver: ReturnType<typeof createFakeDriver>;
let teamId: string;
async function makeAssistant(name: string, providerId: "codex" | "claude_code" = "codex") {
    return assistantsService.create({ accountId: "default", teamId, name, description: `${name} responsibility`, instructions: `Own ${name}.`, spaceId: providerId, model: "test-model", effort: "high" });
}
function makeIndependentAssistant(name: string) {
    return assistantsService.create({ accountId: "default", name, instructions: `Own ${name}.`, spaceId: "codex", model: "test-model", effort: "high" });
}
async function settled(runId: string) {
    await vi.waitFor(async () => expect((await runsService.getRunById(runId))?.status).toBe("succeeded"));
}
function workspace(id: string, accountId = "default") {
    const rootPath = join(root, id); mkdirSync(rootPath, { recursive: true });
    return createWorkspace(db, { id, accountId, rootPath });
}
beforeEach(() => {
    ({ db, cleanup } = createTestDb());
    root = mkdtempSync(join(tmpdir(), "mains-assistants-"));
    restore = installTestBackendRuntime({ getPath: name => join(root, name) });
    createAccount(db);
    for (const id of ["codex", "claude_code"] as const) {
        createProvider(db, { id, isEnabled: true, config: JSON.stringify({ defaultModel: "provider-default", permissionMode: "default" }) });
        createSpace(db, { id, providerId: id, mode: "work", systemPrompt: "Original Space instructions" });
    }
    vi.spyOn(providersService, "getModels").mockResolvedValue([{ id: "test-model", displayName: "Test model", supportedEffortLevels: ["low", "high"] }]);
    driver = createFakeDriver();
    driver.enable("resumeSession");
    driver.enable("forkSession");
    driver.enable("canResumeSession");
    const resume = driver.driver.resumeSession!;
    driver.driver.resumeSession = async (request) => {
        const acquired = await resume(request);
        if (request.clientUserMessageId) {
            await insertRunInputArtifact(request.runId, { type: "artifact", kind: "user-prompt", content: request.message, metadata: { clientUserMessageId: request.clientUserMessageId } });
            await request.onInputAccepted?.(`accepted-${request.clientUserMessageId}`);
        }
        return acquired;
    };
    // Native Claude/Codex acknowledge and persist queued input themselves.
    driver.driver.steerRun = async () => ({ turnId: "fake-steer" });
    vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
    teamId = assistantsService.createTeam({ accountId: "default", name: "Release team" }).id;
});
afterEach(async () => {
    clearAllPendingRequests();
    await pulseService.stop();
    await assistantWork.stop();
    restore();
    cleanup();
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe("Mate voice conversations", () => {
    it.each(["desktop", "iOS", "Mate Chats"])("starts voice with the Mate profile and keeps delegated work in the same Mate on %s", async (client) => {
        db.update(providers).set({ config: JSON.stringify({ sandboxMode: "read-only" }) }).where(eq(providers.id, "codex")).run();
        const mate = await makeAssistant("Kitchen Mate");
        assistantsService.saveMemory({ accountId: mate.accountId, teamId, assistantId: mate.id,
            title: "Kitchen preference", content: "Use metric measurements", pinned: true });
        db.update(spaces).set({ mode: "chat", systemPrompt: "Unrelated new Space instructions" }).where(eq(spaces.id, mate.spaceId)).run();
        const create = { accountId: mate.accountId, assistantId: mate.id };
        let runId: string;
        if (client === "Mate Chats") {
            await expect(runsService.createRealtimeConversation({ ...create, accountId: "other-account" })).rejects.toThrow("Assistant is unavailable");
            const voiceChat = await runsService.createRealtimeConversation(create);
            expect(voiceChat.assistantId).toBe(mate.id);
            runId = voiceChat.runId;
            expect(await runsService.getRunById(runId)).toMatchObject({ assistantId: mate.id, spaceId: mate.spaceId, mode: "work",
                model: mate.model, status: "succeeded", goal: null, sessionId: null, collectionId: null, workspaceId: null });
            expect(assistantsService.conversations(mate.id, mate.accountId)).toContainEqual(expect.objectContaining({ id: runId }));
        } else {
            runId = createRun(db, { ...create, spaceId: mate.spaceId, providerId: "codex",
                mode: "work", status: "succeeded", sessionId: "native-thread" }).id;
        }
        const payload = { runId, accountId: mate.accountId, connectionId: "mate-voice", sdp: "v=0\r\n" };
        const startRealtime = vi.fn(async (_request: WorkRunRealtimeRequest, _publish: (event: RunRealtimeEvent) => void) => {});
        const stopRealtime = vi.fn(async () => {
            startRealtime.mock.calls[0][1]({ ...payload, type: "closed", reason: "ended" });
        });
        vi.mocked(createWorkAdapter).mockReturnValue({ ...createWorkRunAdapter(driver.driver), startRealtime, stopRealtime });

        const owner = client === "desktop" ? undefined : { deviceId: "iphone" };
        try {
            await runsService.startRealtime({ ...payload, conversationSettings: { model: "other-model", config: { sandboxMode: "danger-full-access" } } }, owner);
            const request = startRealtime.mock.calls[0][0];
            expect(request).toMatchObject({ model: mate.model, mode: "work",
                configSnapshot: { assistantId: mate.id, modelReasoningEffort: "high", sandboxMode: "read-only" } });
            expect(request.voiceInitialInstructions).toContain("Own Kitchen Mate.");
            expect(request.extraInstructions).toContain("Original Space instructions");
            expect(request.extraInstructions).toContain("Use metric measurements");
            expect(() => assistantsService.archive(mate.id, mate.accountId, true)).toThrow("End this Mate’s voice chat");
            expect(() => assistantsService.changeTeam({ id: mate.id, accountId: mate.accountId, teamId: null })).toThrow("End this Mate’s voice chat");

            const { runId } = await request.voiceTools!.start({ taskKey: "recipe", title: "Recipe", prompt: "Write a recipe in metric units" }) as { runId: string };
            await settled(runId);
            expect(await runsService.getRunById(runId)).toMatchObject({ assistantId: mate.id, mode: "work", spaceId: mate.spaceId });
            expect(driver.calls.createSession.find(call => call.runId === runId)).toMatchObject({ model: mate.model,
                configSnapshot: { assistantId: mate.id, sandboxMode: "read-only" } });
        } finally {
            await runsService.stopRealtime(payload, owner?.deviceId);
        }
        assistantsService.archive(mate.id, mate.accountId, true);
        await expect(runsService.startRealtime(payload)).rejects.toThrow("Assistant is unavailable");
        if (client === "Mate Chats") await expect(runsService.createRealtimeConversation(create)).rejects.toThrow("Assistant is unavailable");
    });
});

describe("Mate runtime settings", () => {
    it.each([["codex", "github"], ["claude_code", "linear"]] as const)(
        "validates and saves initial access for created and imported %s Mates",
        async (providerId, integration) => {
            vi.spyOn(providersService, "getSkills").mockResolvedValue([]);
            const other = await makeAssistant("Unassigned Mate", providerId);
            const accountId = other.accountId;
            const skill = await assistantsService.saveSkill(other.id, accountId, { draft: {
                name: "check-summary", title: "Check summary", description: "Check coverage",
                markdown: "Summarize the available evidence.",
            } }, false, () => {});
            const document = join(root, "SKILL.md");
            writeFileSync(document, "Summarize the plugin results.");
            const pluginId = `${providerId}:reports@fixture` as const;
            driver.driver.listMateMcpServers = async () => ["analytics"];
            driver.driver.listMateIntegrations = async () => [
                { id: integration, status: "connected", tools: ["read_fixture"] },
                { id: pluginId, status: "noTools", tools: [] },
            ];
            driver.driver.listMatePluginSkills = async () => [{ integrationId: pluginId, skills: [
                { name: "review-report", path: document, enabled: true },
            ] }];
            vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
            const catalog = await assistantsService.creationCatalog(accountId, other.spaceId);
            expect(catalog).toMatchObject({ skills: [skill], tools: {
                available: ["analytics"], integrations: [{ id: integration }, { id: pluginId, skills: [{ name: "Review report" }] }],
            } });
            expect(JSON.stringify(catalog)).not.toContain(document);
            await expect(assistantsService.creationCatalog("other-account", other.spaceId)).rejects.toThrow("Space is unavailable");

            const access = { skillIds: [skill.id], servers: ["analytics"], integrations: [integration], skillPlugins: [pluginId] };
            const target = { accountId, spaceId: other.spaceId, model: other.model, effort: other.effort };
            const fresh = { ...target, name: "Selected Mate", profileSetup: true };
            await expect(assistantsService.create({ ...fresh, access: { ...access, servers: ["missing"] } })).rejects.toThrow("MCP server is unavailable");
            await expect(assistantsService.create({ ...fresh, access: { ...access, integrations: [integration === "github" ? "linear" : "github"] } }))
                .rejects.toThrow("provider does not support");
            expect(assistantsService.overview(accountId).assistants.map(mate => mate.id)).toEqual([other.id]);

            const mate = await assistantsService.create({ ...fresh, access });
            const savedAccess = { skills: [skill], mcpServers: ["analytics"], integrationIds: [integration], skillPluginIds: [pluginId] };
            expect(assistantsService.get(mate.id, accountId)).toMatchObject(savedAccess);
            expect(assistantsService.welcome(mate.id, accountId)).not.toBeNull();
            expect(assistantsService.get(other.id, accountId)?.integrationIds).toBeUndefined();
            expect(assistantsService.get(other.id, accountId)?.skills).toBeUndefined();

            const payload = { ...target, access, requestId: randomUUID(), package: makeMatePackage(PR_REVIEWER_PROFILE, [integration]) };
            const imported = await assistantsService.importPackage(payload);
            expect(imported).toMatchObject({ ...savedAccess, requiredIntegrations: [integration] });
            expect((await assistantsService.importPackage(payload)).id).toBe(imported.id);
            assistantWork.start();
            const { runId } = await assistantWork.sendChat(accountId, imported.id, "Summarize the review", "initial-access");
            await settled(runId);
            expect(driver.calls.createSession.find(call => call.runId === runId)).toMatchObject({
                mateMcpServers: ["analytics"], mateIntegrations: [integration], extraInstructions: expect.stringContaining(skill.id),
            });
        },
    );

    it.each(["codex", "claude_code"] as const)("saves and revokes integration and MCP access for only the selected %s Mate", async providerId => {
        assistantWork.start();
        const mate = await makeAssistant("GitHub reviewer", providerId);
        const other = await makeAssistant("Other reviewer", providerId);
        driver.driver.listMateMcpServers = async () => ["github", "analytics"];
        const integration = { id: providerId === "codex" ? "codex:fixture@catalog" : "claude_code:fixture@catalog", status: "connected", tools: ["read_fixture"] } as const;
        driver.driver.listMateIntegrations = async () => [{ ...integration, tools: [...integration.tools] }];
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const { id, accountId, name, description, instructions, avatar } = mate;
        const selection = { id, accountId, servers: ["github"], expectedServers: [], integrationChange: { ids: [integration.id], expectedIds: [] } };
        const guard = assistantWork.guard();
        await expect(assistantsService.setMcpServers({ ...selection, servers: ["missing"] }, guard)).rejects.toThrow("unavailable");
        await expect(assistantsService.setMcpServers({ ...selection,
            integrationChange: { ids: [`${providerId}:missing@catalog`], expectedIds: [] } }, guard)).rejects.toThrow("Connect the selected integration");
        await expect(assistantsService.setMcpServers(selection, guard)).resolves.toEqual(["github"]);
        await expect(assistantsService.setMcpServers(selection, guard)).resolves.toEqual(["github"]);
        await expect(assistantsService.mcpCatalog(id, accountId)).resolves.toEqual({ available: ["analytics", "github"], selected: ["github"], integrations: [integration], assignedIntegrations: [integration.id], assignedSkillPlugins: [] });
        await expect(assistantsService.mcpCatalog(other.id, accountId)).resolves.toEqual({ available: ["analytics", "github"], selected: [], integrations: [integration], assignedIntegrations: [], assignedSkillPlugins: [] });
        const profile = { name, description, instructions, avatar };
        await assistantsService.updateProfile({ id, accountId, profile, expectedProfile: profile,
            modelChange: { model: mate.model, effort: "low", expectedModel: mate.model, expectedEffort: mate.effort } });
        const first = await assistantWork.sendChat(accountId, id, "Review the PR", "github-allowed");
        await settled(first.runId);
        const second = await assistantWork.sendChat(accountId, other.id, "Review the PR", "github-unassigned");
        await settled(second.runId);
        expect(driver.calls.createSession.map(call => call.mateMcpServers)).toEqual([["github"], []]);
        expect(driver.calls.createSession.map(call => call.mateIntegrations)).toEqual([[integration.id], []]);
        await expect(assistantsService.setMcpServers({ ...selection, servers: [], expectedServers: ["github"],
            integrationChange: { ids: [], expectedIds: [integration.id] } }, guard)).resolves.toEqual([]);
        await assistantWork.sendChat(accountId, id, "Check again", "github-revoked", first.runId);
        await settled(first.runId);
        expect(driver.calls.resumeSession[0]).toMatchObject({ runId: first.runId, mateMcpServers: [], mateIntegrations: [] });
    });

    it.each(["codex", "claude_code"] as const)("assigns a skill-only plugin independently to one %s Mate", async providerId => {
        assistantWork.start();
        const mate = await makeAssistant("Computer helper", providerId);
        const other = await makeAssistant("Unassigned helper", providerId);
        const document = join(root, "SKILL.md");
        const body = "Verify the result with the user’s assigned tools.\n" + "Check the selected scope.\n".repeat(2700);
        writeFileSync(document, body);
        const integrationId = `${providerId}:computer-use@fixture` as const;
        const option = { id: integrationId, status: "noTools" as const, tools: [] };
        driver.driver.listMateMcpServers = async () => [];
        driver.driver.listMateIntegrations = async () => [option];
        driver.driver.listMatePluginSkills = async () => [{ integrationId, skills: [
            { name: "computer-use", displayName: "Computer Use", path: document, enabled: true },
            { name: "disabled-skill", path: document, enabled: false },
        ] }];
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const { id, accountId, name, description, instructions, avatar } = mate;
        const catalog = await assistantsService.mcpCatalog(id, accountId);
        const [skill] = catalog.integrations[0].skills!;
        expect(catalog.integrations[0].skills).toEqual([{ id: skill.id, name: "Computer Use", description: "" }]);
        expect(JSON.stringify(catalog)).not.toContain(document);
        const data = { id, accountId, servers: [], expectedServers: [] };
        const guard = assistantWork.guard();
        await expect(assistantsService.setMcpServers({ ...data,
            integrationChange: { ids: [integrationId], expectedIds: [] } }, guard)).rejects.toThrow("Connect the selected integration");
        await expect(assistantsService.setMcpServers({ ...data,
            skillPluginChange: { ids: [`${providerId}:missing@fixture`], expectedIds: [] } }, guard)).rejects.toThrow("no available skills");
        await assistantsService.setMcpServers({ ...data, skillPluginChange: { ids: [integrationId], expectedIds: [] } }, guard);
        const profile = { name, description, instructions, avatar };
        await assistantsService.updateProfile({ id, accountId, profile, expectedProfile: profile,
            modelChange: { model: mate.model, effort: "low", expectedModel: mate.model, expectedEffort: mate.effort } });
        expect(assistantsService.require(id, accountId)).toMatchObject({ integrationIds: [], skillPluginIds: [integrationId] });
        expect((await assistantsService.mcpCatalog(id, accountId)).assignedSkillPlugins).toEqual([integrationId]);
        await expect(assistantsService.readSkill(other.id, accountId, skill.id)).rejects.toThrow("not assigned");
        const skillDocument = await assistantsService.readSkill(id, accountId, skill.id);
        expect(skillDocument.instructions).toHaveLength(body.length);
        expect(skillDocument.instructions.startsWith("Verify the result")).toBe(true);
        const first = await assistantWork.sendChat(accountId, id, "Check the result", "plugin-skill-assigned");
        await settled(first.runId);
        expect(driver.calls.createSession[0]).toMatchObject({ mateIntegrations: [], mateMcpServers: [], extraInstructions: expect.stringContaining(skill.id) });
        await assistantsService.setMcpServers({ ...data, skillPluginChange: { ids: [], expectedIds: [integrationId] } }, guard);
        await assistantWork.sendChat(accountId, id, "Check again", "plugin-skill-revoked", first.runId);
        await settled(first.runId);
        expect(driver.calls.resumeSession[0].extraInstructions).not.toContain(skill.id);
        await expect(assistantsService.readSkill(id, accountId, skill.id)).rejects.toThrow("not assigned");
    });

    it("applies saved instructions, assigned skills and Codex permissions when resuming a chat", async () => {
        assistantWork.start();
        const mate = await makeAssistant("Travel");
        const other = await makeAssistant("Other");
        const document = join(root, "SKILL.md");
        writeFileSync(document, "Compare fares with luggage included.");
        vi.spyOn(providersService, "getSkills").mockResolvedValue([
            { name: "travel", path: document, description: "Compare fares" },
            { name: "disabled", path: document, modelInvocable: false },
        ]);
        const { skills: [skill] } = await assistantsService.skillCatalog(mate.id, mate.accountId);
        expect(skill).toEqual({ id: expect.stringMatching(/^[a-f0-9]{64}$/), name: "Travel", description: "Compare fares" });
        expect((await assistantsService.skillCatalog(mate.id, mate.accountId)).skills).toHaveLength(1);
        vi.spyOn(providersService, "getCodexPermissions").mockResolvedValue({ profilesSupported: true,
            profiles: [], allowedSandboxModes: ["workspace-write", "read-only"], allowedApprovalPolicies: ["on-request", "untrusted"], requiresNamedProfile: false });
        const { runId } = await assistantWork.sendChat(mate.accountId, mate.id, "Plan a trip", "settings-initial");
        await settled(runId);
        const { name, description, instructions, avatar } = mate;
        const expectedProfile = { name, description, instructions, avatar };
        const input = { id: mate.id, accountId: mate.accountId, expectedProfile, profile: { ...expectedProfile, instructions: "Use trains first." },
            skillChange: { ids: [skill.id], expectedIds: [] }, permissionChange: { mode: "read-only", expectedMode: "workspace-write", approvalMode: "untrusted", expectedApprovalMode: null } } as const;
        await expect(assistantsService.updateProfile({ ...input, permissionChange: { ...input.permissionChange, approvalMode: "never" } })).rejects.toThrow("managed Codex policy");
        const saved = await assistantsService.updateProfile(input);
        expect(saved).toMatchObject({ skills: [skill], codexApprovalMode: "untrusted", conversationSettings: { config: { sandboxMode: "read-only" } } });
        await expect(assistantsService.updateProfile(input)).resolves.toEqual(saved);
        await expect(assistantsService.readSkill(other.id, other.accountId, skill.id)).rejects.toThrow("not assigned");
        expect((await assistantsService.readSkill(mate.id, mate.accountId, skill.id)).instructions).toContain("luggage included");
        const result = await dispatchMainsTool("ReadAssistantSkill", { skillId: skill.id }, { runId, workspaceId: null, rootPath: null });
        expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("luggage included") });

        await assistantWork.sendChat(mate.accountId, mate.id, "Compare the fares", "settings-resume", runId);
        await settled(runId);
        const resumed = driver.calls.resumeSession[0];
        expect(resumed).toMatchObject({ mateApprovalMode: "untrusted", configSnapshot: { sandboxMode: "read-only" } });
        expect(resumed.extraInstructions).toContain("Use trains first.");
        expect(resumed.extraInstructions).toContain(skill.id);
        expect(resumed.extraInstructions).not.toContain("luggage included");
        expect(await assistantsService.runInstructions(mate.id, mate.accountId, "Compare fares", false)).toContain("SKILL.md");
        await assistantsService.updateProfile({ ...input, skillChange: { ids: [], expectedIds: [skill.id] } });
        await expect(assistantsService.readSkill(mate.id, mate.accountId, skill.id)).rejects.toThrow("not assigned");
    });

    it("creates one persistent SKILL.md through chat, keeps it local to the account, and reads it on resume", async () => {
        assistantWork.start();
        const mate = await makeAssistant("Travel");
        const other = await makeAssistant("Weather");
        vi.spyOn(providersService, "getSkills").mockResolvedValue([]);
        const { runId } = await assistantWork.sendChat(mate.accountId, mate.id, "Create a cheap flight finder skill", "create-flight-skill");
        await settled(runId);
        const ctx = { runId, workspaceId: null, rootPath: null };
        expect(driver.calls.createSession[0].extraInstructions).toContain("mains-skill-creator");
        const guide = await dispatchMainsTool("ReadAssistantSkill", { skillId: "mains-skill-creator" }, ctx);
        expect(JSON.stringify(guide.content)).toContain("another suitable authorized source");
        const draft = { name: "cheap-flight-finder", title: "Cheap flight finder", description: "Compare fares.",
            markdown: "Prefer Skyscanner when available. Otherwise use another flight source and name it." };
        const generateText = vi.fn().mockResolvedValue(JSON.stringify(draft));
        vi.mocked(createWorkAdapter).mockReturnValue({ ...createWorkRunAdapter(driver.driver), generateText });
        expect(await assistantsService.generateSkill(mate.id, mate.accountId, "Compare low fares", () => {})).toEqual(draft);
        expect(generateText).toHaveBeenCalledWith(expect.stringContaining("Compare low fares"), expect.objectContaining({ isolated: true, model: mate.model }));
        const first = await dispatchMainsTool("CreateAssistantSkill", draft, ctx);
        expect(await dispatchMainsTool("CreateAssistantSkill", draft, ctx)).toEqual(first);
        const [skill] = assistantsService.require(mate.id, mate.accountId).skills ?? [];
        expect(skill).toMatchObject({ name: draft.title, storage: "local" });
        const stored = await assistantsService.readSkill(mate.id, mate.accountId, skill.id);
        expect(readFileSync(stored.documentPath!, "utf8")).toContain(draft.markdown);
        await expect(assistantsService.readSkill(other.id, other.accountId, skill.id)).rejects.toThrow("not assigned");
        await expect(assistantsService.saveSkill(mate.id, mate.accountId, { draft: { ...draft, markdown: "Changed" } }, false, () => {})).rejects.toThrow("already uses this name");
        await assistantWork.sendChat(mate.accountId, mate.id, "Find a flight", "use-flight-skill", runId);
        await settled(runId);
        expect(driver.calls.resumeSession[0].extraInstructions).toContain(skill.id);
        expect(driver.calls.resumeSession[0].extraInstructions).not.toContain(draft.markdown);

        const imported = await assistantsService.saveSkill(mate.id, mate.accountId, { document: "---\nname: compare-trains\ndescription: >\n  Compare rail fares\n  and transfer times.\n---\n# Compare trains\n\nCheck the route." }, false, () => {});
        expect(imported).toMatchObject({ name: "Compare trains", description: "Compare rail fares and transfer times.", storage: "local" });
        expect((await assistantsService.skillCatalog(other.id, other.accountId)).skills).toContainEqual(imported);
        await expect(readLocalSkill("separate", skill.id)).resolves.toBeNull();
    });

    it("excludes plugin-owned skills from the Mate skill catalog", async () => {
        const mate = await makeAssistant("Meetings");
        const document = join(root, "SKILL.md");
        writeFileSync(document, "Write a meeting agenda.");
        const providerSkills = vi.spyOn(providersService, "getSkills").mockResolvedValue([
            { name: "notion:meeting-prep", path: document, pluginId: "notion@marketplace" },
        ]);
        expect(await assistantsService.skillCatalog(mate.id, mate.accountId)).toEqual({ skills: [], pluginSkillIds: [expect.any(String)] });
        providerSkills.mockResolvedValue([]);
        expect(await assistantsService.skillCatalog(mate.id, mate.accountId)).toEqual({ skills: [], pluginSkillIds: [] });
    });

    it("uses each Claude Mate’s permission mode and retains the Work tool restrictions", async () => {
        const mate = await makeAssistant("Writing", "claude_code");
        const other = await makeAssistant("Reading", "claude_code");
        const { name, description, instructions, avatar } = mate;
        const profile = { name, description, instructions, avatar };
        await assistantsService.updateProfile({ id: mate.id, accountId: mate.accountId, profile, expectedProfile: profile,
            permissionChange: { mode: "acceptEdits", expectedMode: "default" } });
        const { runId } = await assistantWork.sendChat(mate.accountId, mate.id, "Write a note", "claude-mate-settings");
        await settled(runId);
        expect(driver.calls.createSession.find(call => call.runId === runId)).toMatchObject({
            configSnapshot: { permissionMode: "acceptEdits" }, toolPolicy: { disallowedTools: ["Bash"] },
        });
        expect(assistantsService.require(other.id, other.accountId).conversationSettings.config.permissionMode).toBe("default");
    });
});

describe("Mate pull request reviews", () => {
    const pr = { owner: "Acme", repo: "Widget", number: 12 };
    const revision = { baseOid: "a".repeat(40), headOid: "b".repeat(40) };
    const diffText = "diff --git a/index.ts b/index.ts\n+export const answer = 42;\n";

    it("imports a ready PR Reviewer once and runs one Work assignment per revision", async () => {
        const imported = { accountId: "default", spaceId: "codex", teamId, model: "test-model", effort: "high",
            requestId: randomUUID(), package: makeMatePackage(PR_REVIEWER_PROFILE, ["github"]) };
        const [mate, repeatedImport] = await Promise.all([
            assistantsService.importPackage(imported), assistantsService.importPackage(imported),
        ]);
        expect(repeatedImport.id).toBe(mate.id);
        expect(assistantsService.overview("default").assistants).toHaveLength(1);
        expect(assistantsService.welcome(mate.id, mate.accountId)).toBeNull();
        expect(assistantsService.requireForWork(mate.id, "default")).toMatchObject({ ...PR_REVIEWER_PROFILE, teamId, model: "test-model", requiredIntegrations: ["github"] });
        expect(mate.integrationIds).toBeUndefined();
        const readSnapshot = vi.spyOn(pullRequestsService, "getReviewSnapshot").mockImplementation(async (_pr, requested) =>
            ({ title: "Check changes", body: "Context about the change", state: "open", revision: requested, diffText, truncated: true }));
        assistantWork.start();
        const input = { accountId: "default", assistantId: mate.id, pr, revision };
        const [assignment, concurrent] = await Promise.all([
            assistantWork.reviewPullRequest({ ...input, focus: "Check defaults" }),
            assistantWork.reviewPullRequest(input),
        ]);
        expect(concurrent.id).toBe(assignment.id);
        expect(assignment.execution).toEqual({ mode: "work" });
        expect(assignment.prompt).toContain("Only part of the diff");
        expect(assignment.prompt).toContain("Keep commit IDs, assignment IDs, and local attachment paths out of the report");
        expect(assignment.prompt).not.toContain("Context about the change");
        expect(assistantsService.pullRequestReviews("default", pr)).toMatchObject([{ assignment: { id: assignment.id }, revision, truncated: true }]);
        expect(assistantsService.pullRequestReviews("other-account", pr)).toEqual([]);
        expect(assistantsService.pullRequestReviews("default", { ...pr, number: 13 })).toEqual([]);
        await settled(assignment.workerRunId!);
        expect(driver.calls.createSession[0].extraInstructions).toContain(PR_REVIEWER_PROFILE.instructions);
        const attachments = driver.calls.createSession[0].attachments!;
        expect(attachments.map(attachment => attachment.name)).toEqual(["pr-12.diff", "pr-12-description.md"]);
        expect(readFileSync(attachments[0].sourcePath!, "utf8")).toBe(diffText);
        expect(readFileSync(attachments[1].sourcePath!, "utf8")).toContain("Context about the change");
        expect(assistantsRepo.assignmentContext(assignment.id)?.attachments).toBeUndefined();
        await assistantWork.report(assignment.workerRunId!, { assignmentId: assignment.id, status: "completed", result: "Check the default", evidence: ["index.ts:1"] });
        expect(assistantsService.pullRequestReviews("default", pr)).toMatchObject([{ assignment: { status: "completed", result: "Check the default", workerRunId: assignment.workerRunId } }]);
        const card = assistantsService.assignment("default", assignment.id);
        expect(card?.pullRequestReview).toEqual({ key: "github:acme/widget#12", revision, truncated: true, focus: "Check defaults" });
        expect(card?.activity?.find(event => event.kind === "request")?.content).toBe(assignment.prompt);

        const calls = readSnapshot.mock.calls.length;
        expect(await assistantWork.reviewPullRequest({ ...input, pr: { ...pr, owner: "acme" }, focus: "Check another area" })).toMatchObject({ id: assignment.id });
        expect(readSnapshot).toHaveBeenCalledTimes(calls);
        const nextRevision = { ...revision, headOid: "c".repeat(40) };
        const next = await assistantWork.reviewPullRequest({ ...input, revision: nextRevision });
        expect(next.id).not.toBe(assignment.id);
        await settled(next.workerRunId!);
        expect(assistantsService.pullRequestReviews("default", pr).map(review => review.revision)).toEqual([nextRevision, revision]);
        expect(assistantsService.pullRequestReviews("default", pr, assignment.id)[0].assignment.id).toBe(assignment.id);
    });

    it("rejects package runtime settings and another account's space before creating a Mate", async () => {
        const input = { accountId: "default", spaceId: "codex", model: "test-model", effort: "high", requestId: randomUUID() };
        const matePackage = makeMatePackage(PR_REVIEWER_PROFILE);
        await expect(assistantsService.importPackage({ ...input, package: {
            ...matePackage, profile: { ...matePackage.profile, conversationSettings: { config: { sandboxMode: "danger-full-access" } } },
        } })).rejects.toThrow("invalid profile");
        createAccount(db, { id: "other-account" });
        await expect(assistantsService.importPackage({ ...input, accountId: "other-account", package: matePackage })).rejects.toThrow("Space is unavailable");
        expect(assistantsService.overview("default").assistants).toEqual([]);
        expect(assistantsService.overview("other-account").assistants).toEqual([]);
    });

    it("leaves the queue unchanged when PR preparation fails or the Mate belongs to another account", async () => {
        const mate = await makeIndependentAssistant("Reviewer");
        assistantWork.start();
        const readSnapshot = vi.spyOn(pullRequestsService, "getReviewSnapshot").mockRejectedValue(new Error("The pull request changed"));
        const input = { accountId: "default", assistantId: mate.id, pr, revision };
        await expect(assistantWork.reviewPullRequest({ ...input, accountId: "other-account" })).rejects.toThrow("Assistant is unavailable");
        expect(readSnapshot).not.toHaveBeenCalled();
        await expect(assistantWork.reviewPullRequest(input)).rejects.toThrow("pull request changed");
        expect(assistantsService.pullRequestReviews("default", pr)).toEqual([]);
    });
});

describe("blocking assistant questions", () => {
    const input = { question: "Where and when would you like to travel?", header: "Trip details" };
    const conversation = async (assistant: Assistant) => {
        const { runId } = await assistantWork.sendChat("default", assistant.id, "Plan a trip", `question-${randomUUID()}`);
        await vi.waitFor(() => expect(driver.calls.executePrompt.some(call => (call.session as { id: string }).id === runId)).toBe(true));
        return { id: runId };
    };
    beforeEach(() => { driver.script({ awaitAbort: true }); assistantWork.start(); });
    afterEach(async () => {
        clearAllPendingRequests();
        await Promise.all((await runsService.listActiveRuns()).map(run => runsService.abortRun(run.id)));
        await vi.waitFor(async () => expect(await runsService.listActiveRuns()).toEqual([]));
    });

    it.each(["codex", "claude_code"] as const)("waits for an actual answer through the %s tool seam", async providerId => {
        const assistant = await makeAssistant("Gezici", providerId), source = await conversation(assistant);
        const ctx = { runId: source.id, workspaceId: null, rootPath: null };
        const responded = vi.fn(), respondToRequestError = vi.fn();
        let result: Promise<unknown>;
        if (providerId === "codex") {
            const broker = createCodexRequestBroker({ getRunState: () => ({ mode: "work", assistantId: assistant.id, fileChangeItems: new Map() }), getMainsToolContext: () => ctx });
            result = broker.handleRequest({ runId: source.id, runIsDead: false, id: 42, method: "item/tool/call", params: {
                tool: "AskAssistantQuestion", arguments: JSON.stringify(input),
            }, server: { respondToRequest: responded, respondToRequestError } }).then(() => {
                expect(respondToRequestError).not.toHaveBeenCalled();
                expect(responded).toHaveBeenCalledWith(42, expect.objectContaining({ success: true }));
                return JSON.parse(responded.mock.calls[0][1].contentItems[0].text);
            });
        } else {
            const tool = toClaudeTools(ctx, "work", true).find(tool => tool.name === "AskAssistantQuestion")!;
            result = tool.handler(input).then(reply => JSON.parse(reply.content[0].text));
        }
        const finished = vi.fn();
        void result.then(finished, finished);
        await vi.waitFor(() => expect(listPendingApprovals(source.id)).toHaveLength(1));
        const request = listPendingApprovals(source.id)[0];
        expect(request).toMatchObject({ runId: source.id, kind: "ask_user", toolName: "AskAssistantQuestion", question: input.question, isOther: true });
        expect(finished).not.toHaveBeenCalled();
        expect(responded).not.toHaveBeenCalled();
        const answer = "İstanbul → Tokyo, yılbaşı haftası\n2 kişi, toplam 1.000 €";
        handleToolApprovalResponse({ requestId: request.requestId, approvalToken: request.approvalToken, approved: true, answer });
        await expect(result).resolves.toEqual({ status: "answered", question: input.question, answer });
        expect(listPendingApprovals(source.id)).toEqual([]);
        expect(assistantsService.context(assistant.id, "default", "trip")).toContain("use AskAssistantQuestion and wait for its result");
    });

    it("returns a selected option and keeps questions in other runs pending when one is stopped", async () => {
        const assistant = await makeAssistant("Gezici"), first = await conversation(assistant), second = await conversation(assistant);
        const ask = (runId: string) => assistantWork.tool(runId, "AskAssistantQuestion", { ...input, options: [{ label: "Tokyo", description: "A week in Japan" }, { label: "Paris" }] });
        const canceled = ask(first.id), answered = ask(second.id);
        await vi.waitFor(() => expect(listPendingApprovals().filter(request => [first.id, second.id].includes(request.runId))).toHaveLength(2));
        await runsService.abortRun(first.id);
        await expect(canceled).resolves.toMatchObject({ status: "canceled", message: expect.stringContaining("Do not assume an answer") });
        const remaining = listPendingApprovals(second.id)[0];
        expect(remaining.options).toEqual([{ label: "Tokyo", description: "A week in Japan" }, { label: "Paris" }]);
        handleToolApprovalResponse({ requestId: remaining.requestId, approvalToken: remaining.approvalToken, approved: true, answer: "Tokyo" });
        await expect(answered).resolves.toMatchObject({ status: "answered", answer: "Tokyo" });
    });

    it.each([{ approved: false }, { approved: true }, { approved: true, answer: "  " }])("never substitutes a default answer after %j", async response => {
        const assistant = await makeAssistant("Gezici"), source = await conversation(assistant);
        const result = assistantWork.tool(source.id, "AskAssistantQuestion", { ...input, options: [{ label: "Tokyo" }, { label: "Paris" }] });
        await vi.waitFor(() => expect(listPendingApprovals(source.id)).toHaveLength(1));
        const request = listPendingApprovals(source.id)[0];
        handleToolApprovalResponse({ ...response, requestId: request.requestId, approvalToken: request.approvalToken });
        const reply = await result;
        expect(reply).toMatchObject({ status: "canceled", question: input.question });
        expect(reply).not.toHaveProperty("answer");
    });

    it("returns an unanswered outcome at the broker deadline without inventing an answer", async () => {
        const assistant = await makeAssistant("Gezici"), source = await conversation(assistant);
        vi.useFakeTimers();
        try {
            const result = assistantWork.tool(source.id, "AskAssistantQuestion", input);
            await vi.waitFor(() => expect(listPendingApprovals(source.id)).toHaveLength(1));
            const finished = vi.fn();
            void result.then(finished, finished);
            await vi.advanceTimersByTimeAsync(299_000);
            expect(finished).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            const reply = await result;
            expect(reply).toMatchObject({ status: "canceled", message: expect.stringContaining("expired") });
            expect(reply).not.toHaveProperty("answer");
            expect(listPendingApprovals(source.id)).toEqual([]);
        } finally { vi.useRealTimers(); }
    });

    it("rejects malformed choices, missing questions and unavailable conversations before opening a form", async () => {
        const assistant = await makeAssistant("Gezici"), source = await conversation(assistant);
        for (const invalid of [{ question: "  " }, { ...input, options: [] }, { ...input, options: [{ label: "Tokyo" }, { label: "Tokyo" }] }, { ...input, options: [{ label: "" }, { label: "Paris" }] }]) {
            await expect(dispatchMainsTool("AskAssistantQuestion", invalid, { runId: source.id, workspaceId: null, rootPath: null })).rejects.toThrow();
        }
        for (const overrides of [{ assistantId: null }, { isArchived: true }, { ownerBackendId: "another-backend" }, { mode: "chat" as const }, { status: "succeeded" as const }]) {
            const unavailable = createRun(db, { assistantId: assistant.id, providerId: "codex", mode: "work", status: "succeeded", ...overrides });
            await expect(assistantWork.tool(unavailable.id, "AskAssistantQuestion", input)).rejects.toThrow();
        }
        expect(listPendingApprovals(source.id)).toEqual([]);
    });
});

describe("scheduled assistant routines", () => {
    beforeEach(() => pulseService.start());
    const routine = (assistant: Assistant, input: Record<string, unknown> = {}) => pulseService.createRoutine("default", assistant.id, {
        title: "Morning release check", prompt: "Check the release and report findings with evidence.",
        frequency: "daily", hour: 9, minute: 0, timezone: "Europe/Istanbul", ...input,
    });

    it("persists and edits calendar recurrences beside legacy routines", async () => {
        const mate = await makeAssistant("Release");
        const legacy = routine(mate);
        const rule = { startDate: "2090-01-03", interval: 2, daysOfWeek: [1, 5] };
        const saved = routine(mate, { frequency: "weekly", dayOfWeek: 1, schedule: rule });
        expect(pulseService.getById(saved.id)).toMatchObject({ schedule: rule, nextRunAt: new Date("2090-01-06T06:00:00Z") });
        expect(pulseService.getById(legacy.id)).toMatchObject({ schedule: null, nextRunAt: legacy.nextRunAt });
        expect(() => pulseService.update(saved.id, { schedule: { ...rule, startDate: "2090-02-30" } })).toThrow("valid start date");
        expect(() => pulseService.update(saved.id, { schedule: { ...rule, interval: 0 } })).toThrow("positive whole number");
        expect(() => pulseService.update(saved.id, { schedule: { ...rule, daysOfWeek: [] } })).toThrow("weekly day");
        const changed = pulseService.update(saved.id, { schedule: { ...rule, startDate: "2090-01-07" } });
        expect(changed?.nextRunAt).toEqual(new Date("2090-01-16T06:00:00Z"));
        // An editor that sends the legacy day still keeps the full rule on a metadata edit.
        expect(pulseService.update(saved.id, { title: "Renamed", dayOfWeek: 1 })).toMatchObject({
            schedule: changed?.schedule, nextRunAt: changed?.nextRunAt,
        });
    });

    it("preserves the full calendar across legacy edits and checks scheduling state on save", async () => {
        const mate = await makeAssistant("Calendar");
        const schedule = { startDate: "2090-01-03", interval: 2, daysOfWeek: [1, 5] };
        const { id } = routine(mate, { frequency: "weekly", dayOfWeek: 1, schedule });
        const legacy = await assistantsMobile.routines("default", mate.id, id);
        if (!("revision" in legacy)) throw new Error("Expected detail");
        expect(legacy).not.toHaveProperty("schedule");
        const { title, prompt, frequency, dayOfWeek, hour, minute, timezone, revision } = legacy;
        const edit = { action: "updateRoutine", id, revision, schedule: { title, prompt, frequency, dayOfWeek, hour, minute, timezone } };
        await expect(assistantsMobile.manage("default", mate.id, { ...edit, schedule: { ...edit.schedule, dayOfWeek: 2 } }, "day"))
            .rejects.toThrow("full calendar");
        await assistantsMobile.manage("default", mate.id, { ...edit, schedule: { ...edit.schedule, title: "Renamed" } }, "rename");
        const full = await assistantsMobile.routines("default", mate.id, id, true);
        expect(full).toMatchObject({ schedule, title: "Renamed", scheduleEnabled: true, canEditSchedule: false, hasWebhook: false });
        if (!("revision" in full)) throw new Error("Expected detail");
        pulseService.update(id, { scheduleEnabled: false });
        await expect(assistantsMobile.manage("default", mate.id, { ...edit, revision: full.revision }, "stale"))
            .rejects.toThrow("routine changed");
        expect(await assistantsMobile.routines("default", mate.id, 0, true)).toMatchObject({
            items: [{ schedule, scheduleEnabled: false, canEditSchedule: false, nextRunAt: null }],
        });
    });

    it("creates and edits calendar rules through the scoped phone command", async () => {
        const mate = await makeAssistant("Calendar");
        const recurrence = { startDate: "2090-01-03", interval: 2, daysOfWeek: [1, 5] };
        const schedule = {
            title: "Release review", prompt: "Check the release.", frequency: "weekly",
            dayOfWeek: 1, hour: 9, minute: 0, timezone: "Europe/Istanbul", recurrence,
        };
        const create = { action: "createRoutine", schedule, workspaceId: null };
        await expect(assistantsMobile.manage("default", mate.id, {
            ...create, schedule: { ...schedule, recurrence: { ...recurrence, interval: 0 } },
        }, "bad-interval")).rejects.toThrow("positive whole number");
        await assistantsMobile.manage("default", mate.id, create, "create-calendar");
        await assistantsMobile.manage("default", mate.id, create, "create-calendar");
        const list = await assistantsMobile.routines("default", mate.id, 0, true);
        if (!("items" in list)) throw new Error("Expected list");
        expect(list.items).toHaveLength(1);
        const { id, revision } = list.items[0];
        expect(list.items[0]).toMatchObject({ schedule: recurrence, nextRunAt: new Date("2090-01-06T06:00:00Z") });

        const monthly = { ...recurrence, startDate: "2090-01-31", daysOfWeek: [] };
        const update = {
            action: "updateRoutine", id, revision,
            schedule: { ...schedule, frequency: "monthly", dayOfWeek: null, recurrence: monthly },
        };
        await assistantsMobile.manage("default", mate.id, update, "monthly");
        await expect(assistantsMobile.manage("default", mate.id, update, "stale")).rejects.toThrow("routine changed");
        const saved = await assistantsMobile.routines("default", mate.id, id, true);
        if (!("revision" in saved)) throw new Error("Expected detail");
        expect(saved).toMatchObject({ frequency: "monthly", schedule: monthly, nextRunAt: new Date("2090-01-31T06:00:00Z") });
        await assistantsMobile.manage("default", mate.id, {
            ...update, revision: saved.revision, schedule: { ...schedule, frequency: "daily", dayOfWeek: null, recurrence: null },
        }, "clear-calendar");
        expect(pulseService.getById(id)).toMatchObject({ frequency: "daily", schedule: null, timezone: "Europe/Istanbul" });

        pulseService.update(id, { scheduleEnabled: false });
        const disabled = await assistantsMobile.routines("default", mate.id, id, true);
        if (!("revision" in disabled)) throw new Error("Expected detail");
        await expect(assistantsMobile.manage("default", mate.id, {
            ...update, revision: disabled.revision,
        }, "disabled-calendar")).rejects.toThrow("keep its triggers");
        expect(pulseService.getById(id)).toMatchObject({ scheduleEnabled: false, schedule: null, nextRunAt: null });
    });

    it("dispatches the last day of leap-year February and preserves the monthly anchor for March", async () => {
        const mate = await makeAssistant("Release");
        const daily = routine(mate, { scheduleEnabled: false });
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2028-02-01T00:00:00Z"));
            const schedule = { startDate: "2028-01-30", interval: 1, daysOfWeek: [] };
            expect(() => routine(mate, { frequency: "monthly" })).toThrow("Choose a start date");
            const monthly = routine(mate, { frequency: "monthly", schedule });
            const due = new Date("2028-02-29T06:00:00Z");
            expect(pulseService.getById(monthly.id)).toMatchObject({ frequency: "monthly", schedule, nextRunAt: due });
            expect(() => pulseService.update(monthly.id, { schedule: null })).toThrow("Choose a start date");
            expect(await assistantsMobile.routines("default", mate.id)).toMatchObject({ items: [{ id: daily.id, frequency: "daily" }] });
            await expect(assistantsMobile.routines("default", mate.id, monthly.id)).rejects.toThrow("Routine is unavailable");
            expect(await assistantsMobile.routines("default", mate.id, monthly.id, true)).toMatchObject({
                frequency: "monthly", schedule, canEditSchedule: false,
            });
            expect(await assistantsMobile.routines("default", mate.id, 0, true)).toMatchObject({
                items: expect.arrayContaining([expect.objectContaining({ id: monthly.id, schedule })]),
            });

            vi.setSystemTime(due);
            expect(await pulseService.executePulse(monthly.id)).toMatchObject({
                schedule, lastAssignmentId: expect.any(String), nextRunAt: new Date("2028-03-30T06:00:00Z"),
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it("coalesces webhook registrations completed while a delivery poll is in flight", async () => {
        const mate = await makeAssistant("Webhook Mate");
        const ids = Array.from({ length: 3 }, () => routine(mate, { scheduleEnabled: false }).id);
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
        let release!: () => void;
        const hold = new Promise<void>(resolve => { release = resolve; });
        let reads = 0;
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            if (String(input).endsWith("/deliveries") && init?.method === "GET") {
                if (++reads === 1) await hold;
                return Response.json({ deliveries: [] });
            }
            return Response.json({ ok: true });
        });
        try {
            await pulseWebhookService.configure(ids[0], true);
            await vi.waitFor(() => expect(reads).toBe(1));
            await Promise.all(ids.slice(1).map(id => pulseWebhookService.configure(id, true)));
            expect(reads).toBe(1);
        } finally { release(); }
        await vi.waitFor(() => expect(reads).toBe(2));
        await pulseService.stop();
        expect(reads).toBe(2);
    });

    it("registers and dispatches Pulse and Mate webhooks without signing in to Bridge", async () => {
        const mate = await makeAssistant("Webhook Mate");
        const mateRoutine = routine(mate, { scheduleEnabled: false });
        const pulse = pulseService.create("default", { mode: "work", providerId: "codex", model: "test-model",
            title: "Webhook Pulse", prompt: "Check the deployment", frequency: "daily", hour: 9, minute: 0, timezone: "UTC" });
        const queued: PulseWebhookDelivery[] = [];
        const endpoints = new Map<string, { publicKey: string; secretHash: string }>();
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
        const request = vi.fn<typeof fetch>(async (input, init) => {
            const url = new URL(String(input)), path = url.pathname.split("/").at(-1)!;
            expect(url.origin).toBe("https://hooks.example.test");
            if (init?.method === "PUT") {
                const body = JSON.parse(String(init.body)) as { publicKey: string; secretHash: string };
                endpoints.set(path, body);
                const receivedAt = Date.now();
                const delivery = { id: randomUUID(), hookId: path, receivedAt, expiresAt: receivedAt + PULSE_WEBHOOK_TTL_MS };
                const hook = db.select().from(pulseWebhooks).where(eq(pulseWebhooks.id, path)).get();
                const event = hook?.pulseId === pulse.id
                    ? { eventId: `mains-test-${randomUUID()}.${"A".repeat(43)}`, event: "mains.test", data: { test: true } }
                    : { eventId: "external-42", event: "release.ready", data: { build: 42 } };
                queued.push({ ...delivery, ciphertext: await sealPulseWebhook(body.publicKey, delivery,
                    JSON.stringify(event)) });
            }
            if (url.pathname.startsWith("/hooks/pulse/")) {
                const endpoint = endpoints.get(path)!;
                const token = new Headers(init?.headers).get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
                expect(init?.method).toBe("POST");
                expect(createHash("sha256").update(token ?? "").digest("hex")).toBe(endpoint.secretHash);
                const body = String(init?.body);
                expect(JSON.parse(body)).toEqual({ eventId: expect.stringMatching(/^mains-test-/), event: "mains.test", data: { test: true } });
                const receivedAt = Date.now();
                const delivery = { id: randomUUID(), hookId: path, receivedAt, expiresAt: receivedAt + PULSE_WEBHOOK_TTL_MS };
                queued.push({ ...delivery, ciphertext: await sealPulseWebhook(endpoint.publicKey, delivery, body) });
                return Response.json({ deliveryId: delivery.id }, { status: 202 });
            }
            // Keep returning the same event, as if the first acknowledgment was lost.
            return Response.json(path === "deliveries" && init?.method === "GET" ? { deliveries: [...queued] } : { ok: true });
        });
        vi.spyOn(globalThis, "fetch").mockImplementation(request);
        assistantWork.start();
        expect(await pulseWebhookService.settings(pulse.id)).toMatchObject({ available: true, webhook: null });
        expect(pulseService.getAll().find(routine => routine.id === mateRoutine.id)?.hasWebhook).toBe(false);
        await expect(pulseWebhookService.sendTestEvent(pulse.id)).rejects.toThrow("Register the webhook");
        const [normalSettings, mateSettings] = await Promise.all([pulseWebhookService.configure(pulse.id, true), pulseWebhookService.configure(mateRoutine.id, true)]);
        expect(pulseService.getAll().find(routine => routine.id === mateRoutine.id)?.hasWebhook).toBe(true);
        expect(normalSettings.webhook).toMatchObject({ url: expect.stringMatching(/^https:\/\/hooks\.example\.test\/hooks\/pulse\//), secret: expect.stringMatching(/^[\w-]{43}$/), registered: true });
        expect(mateSettings.webhook?.secret).not.toBe(normalSettings.webhook?.secret);
        const deviceHeaders = request.mock.calls.filter(([, init]) => init?.method === "PUT")
            .map(([, init]) => new Headers(init?.headers).get("Authorization"));
        expect(deviceHeaders).toHaveLength(2);
        expect(deviceHeaders[0]).toMatch(/^Bearer [\w-]{43}$/);
        expect(new Set(deviceHeaders).size).toBe(1);
        expect(deviceHeaders).not.toContain(`Bearer ${normalSettings.webhook?.secret}`);
        expect(deviceHeaders).not.toContain(`Bearer ${mateSettings.webhook?.secret}`);
        await vi.waitFor(async () => {
            expect((await pulseWebhookService.settings(pulse.id)).lastDelivery?.status).toBe("started");
            expect((await pulseWebhookService.settings(mateRoutine.id)).lastDelivery?.status).toBe("started");
        }, { timeout: 5_000 });
        const pulseRun = (await pulseWebhookService.settings(pulse.id)).lastDelivery!.runId!;
        const mateRun = (await pulseWebhookService.settings(mateRoutine.id)).lastDelivery!.runId!;
        await Promise.all([settled(pulseRun), settled(mateRun)]);
        expect(pulseService.getById(pulse.id)?.nextRunAt).toEqual(pulse.nextRunAt);
        expect(pulseService.getById(mateRoutine.id)?.nextRunAt).toBeNull();
        expect(await runsService.getRunById(pulseRun)).toMatchObject({ goal: pulse.prompt, model: pulse.model });
        expect(await runsService.getRunById(mateRun)).toMatchObject({ assistantId: mate.id, model: mate.model });
        for (const [id, event] of [[pulseRun, "mains.test"], [mateRun, "release.ready"]]) {
            expect(driver.calls.createSession.find((call) => call.runId === id)?.context).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: "note", content: expect.stringContaining(`"event": "${event}"`),
                    metadata: expect.objectContaining({ source: "pulse-webhook" }) }),
            ]));
        }
        const acknowledgements = () => request.mock.calls.filter(([url, init]) => String(url).endsWith("/deliveries") && init?.method === "POST");
        await vi.waitFor(() => expect(acknowledgements().length).toBeGreaterThan(0));
        await pulseWebhookService.configure(pulse.id, true);
        await vi.waitFor(() => expect(acknowledgements().length).toBeGreaterThan(1));
        expect(driver.calls.createSession.filter((call) => [pulseRun, mateRun].includes(call.runId))).toHaveLength(2);
        expect(assistantsRepo.assignments("default").filter((item) => item.toAssistantId === mate.id)).toHaveLength(1);

        const external = (await pulseWebhookService.settings(pulse.id)).recentDeliveries![0];
        expect(external.isTest).toBe(false);
        const hookId = new URL(normalSettings.webhook!.url).pathname.split("/").at(-1)!;
        db.insert(pulseWebhookReceipts).values(Array.from({ length: 10 }, (_, offset) => ({
            id: `older-${offset}`, hookId, status: "skipped" as const, receivedAt: external.receivedAt - offset - 1,
        }))).run();
        const { deliveryId } = await pulseWebhookService.sendTestEvent(pulse.id);
        await vi.waitFor(async () => expect((await pulseWebhookService.settings(pulse.id)).recentDeliveries?.[0])
            .toMatchObject({ id: deliveryId, status: "started", isTest: true, runId: expect.any(String) }), { timeout: 5_000 });
        const history = (await pulseWebhookService.settings(pulse.id)).recentDeliveries!;
        expect(history).toHaveLength(10);
        expect(history.slice(1).map(({ id }) => id)).toEqual([external.id, ...Array.from({ length: 8 }, (_, offset) => `older-${offset}`)]);
        expect((await pulseWebhookService.settings(mateRoutine.id)).recentDeliveries).toHaveLength(1);
        const testRun = history[0].runId!;
        await settled(testRun);
        expect(await runsService.getRunById(testRun)).toMatchObject({ goal: expect.stringContaining("webhook test to verify delivery") });
        expect(driver.calls.createSession.find((call) => call.runId === testRun)?.context).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: "note", content: expect.stringContaining('"event": "mains.test"'),
                metadata: expect.objectContaining({ source: "pulse-webhook-test" }) }),
        ]));
        expect(pulseService.getById(pulse.id)).toMatchObject({ nextRunAt: pulse.nextRunAt, lastRunId: pulseRun });

        const priorMateRun = pulseService.getById(mateRoutine.id)!;
        assistantsRepo.patchAssignment(priorMateRun.lastAssignmentId!, { status: "blocked", error: "The saved task needs app details" });
        const mateTest = await pulseWebhookService.sendTestEvent(mateRoutine.id);
        await vi.waitFor(async () => expect((await pulseWebhookService.settings(mateRoutine.id)).recentDeliveries?.[0])
            .toMatchObject({ id: mateTest.deliveryId, status: "started", isTest: true, runId: expect.any(String) }), { timeout: 5_000 });
        const mateTestRun = (await pulseWebhookService.settings(mateRoutine.id)).recentDeliveries![0].runId!;
        await settled(mateTestRun);
        const diagnostic = assistantsRepo.assignments("default").find(task => task.workerRunId === mateTestRun);
        expect(diagnostic).toMatchObject({ title: `Webhook test · ${mateRoutine.title}`, prompt: expect.stringContaining("confirming receipt") });
        expect(diagnostic?.prompt).not.toContain(mateRoutine.prompt);
        expect(pulseService.getById(mateRoutine.id)).toMatchObject({
            nextRunAt: null, lastAssignmentId: priorMateRun.lastAssignmentId, lastRunAt: priorMateRun.lastRunAt, lastAssignmentStatus: "blocked",
        });
        pulseService.toggle(pulse.id, false);
        expect((await pulseWebhookService.settings(pulse.id)).canSendTest).toBe(false);
        await expect(pulseWebhookService.sendTestEvent(pulse.id)).rejects.toThrow("Resume the automation");
        expect(request.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith("/hooks/pulse/"))).toHaveLength(2);
    }, 15_000);

    it("registers an earlier webhook on the current relay with separate device credentials for each origin", async () => {
        const mate = await makeAssistant("Migrated webhook");
        const pulse = routine(mate, { scheduleEnabled: false });
        const legacyOrigin = "https://bridge.example.test";
        const { publicKey, privateKey } = await makePulseWebhookKey();
        const secret = "a".repeat(43), hookId = "b".repeat(22);
        db.insert(pulseWebhooks).values({ pulseId: pulse.id, id: hookId, relayUrl: legacyOrigin, registered: false,
            publicKey, credentials: Buffer.from(JSON.stringify({ secret, privateKey })), acceptAfter: Date.now() }).run();
        const request = vi.fn<typeof fetch>(async (input, init) => {
            expect(String(input)).not.toContain(legacyOrigin);
            return Response.json(init?.method === "GET" ? { deliveries: [] } : { ok: true });
        });
        vi.spyOn(globalThis, "fetch").mockImplementation(request);
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
        expect((await pulseWebhookService.settings(pulse.id)).webhook?.registered).toBe(false);
        const first = await pulseWebhookService.configure(pulse.id, true);
        expect(first.webhook).toEqual({ url: `https://hooks.example.test/hooks/pulse/${hookId}`, secret, registered: true });
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://self-hosted.example.test");
        const second = await pulseWebhookService.configure(pulse.id, true);
        expect(second.webhook).toEqual({ url: `https://self-hosted.example.test/hooks/pulse/${hookId}`, secret, registered: true });
        const tokens = request.mock.calls.filter(([, init]) => init?.method === "PUT")
            .map(([, init]) => new Headers(init?.headers).get("Authorization"));
        expect(tokens).toHaveLength(2);
        expect(tokens[0]).not.toBe(tokens[1]);
    });

    it("revokes Pulse and Mate routine URLs as part of deleting their local records", async () => {
        const mate = await makeAssistant("Webhook cleanup");
        const mateRoutine = routine(mate, { scheduleEnabled: false });
        const pulse = pulseService.create("default", { mode: "work", providerId: "codex", model: "test-model",
            title: "Webhook Pulse", prompt: "Check the deployment", frequency: "daily", hour: 9, minute: 0, timezone: "UTC", scheduleEnabled: false });
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
        const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
            Response.json(init?.method === "GET" ? { deliveries: [] } : { ok: true }));
        const [normal, assistant] = await Promise.all([pulseWebhookService.configure(pulse.id, true), pulseWebhookService.configure(mateRoutine.id, true)]);

        await pulseService.delete(pulse.id);
        await pulseService.delete(mateRoutine.id);

        for (const [record, settings] of [[pulse, normal], [mateRoutine, assistant]] as const) {
            const url = settings.webhook!.url.replace("/hooks/pulse/", "/v1/pulse-webhooks/");
            expect(pulseService.getById(record.id)).toBeNull();
            expect(request.mock.calls.filter(([input, init]) => String(input) === url && init?.method === "DELETE")).toHaveLength(1);
        }
        expect(db.select().from(pulseWebhooks).all()).toEqual([]);
    });

    it("retries deleting a removed Mate's webhook on the issuing relay after restart", async () => {
        const mate = await makeAssistant("Webhook retry");
        const saved = routine(mate, { scheduleEnabled: false });
        const issuer = "https://hooks.example.test";
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", issuer);
        let reachable = false;
        const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
            if (init?.method === "DELETE" && !reachable) throw new Error("Offline");
            return Response.json(init?.method === "GET" ? { deliveries: [] } : { ok: true });
        });
        vi.useFakeTimers();
        try {
            const settings = await pulseWebhookService.configure(saved.id, true);
            const endpoint = settings.webhook!.url.replace("/hooks/pulse/", "/v1/pulse-webhooks/");
            const attempts = () => request.mock.calls.filter(([input, init]) => String(input) === endpoint && init?.method === "DELETE");
            vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://new-relay.example.test");
            assistantsService.archive(mate.id, "default", true);
            await assistantsService.remove(mate.id, "default");
            expect(pulseService.getById(saved.id)).toBeNull();
            expect(attempts()).toHaveLength(1);
            expect(db.select().from(pulseWebhooks).all()).toMatchObject([{ pulseId: saved.id, relayUrl: issuer }]);

            await pulseService.stop();
            reachable = true;
            pulseService.start();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(attempts()).toHaveLength(2);
            expect(db.select().from(pulseWebhooks).all()).toEqual([]);
        } finally { vi.useRealTimers(); }
    });

    it("revokes a webhook after a registration already in flight completes", async () => {
        const mate = await makeAssistant("Webhook registration race");
        const saved = routine(mate, { scheduleEnabled: false });
        vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
        let acceptRegistration!: () => void;
        const registration = new Promise<void>(resolve => { acceptRegistration = resolve; });
        const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
            if (init?.method === "PUT") await registration;
            return Response.json(init?.method === "GET" ? { deliveries: [] } : { ok: true });
        });
        const methods = () => request.mock.calls.map(([, init]) => init?.method);
        const configuring = pulseWebhookService.configure(saved.id, true).catch((error: unknown) => error);
        let deleting: Promise<void> | undefined;
        try {
            await vi.waitFor(() => expect(methods()).toEqual(["PUT"]));
            deleting = pulseService.delete(saved.id);
            expect(pulseService.getById(saved.id)).toBeNull();
            await Promise.resolve();
            expect(methods()).toEqual(["PUT"]);
        } finally {
            acceptRegistration();
            await configuring;
            await deleting;
        }
        expect(methods()).toEqual(["PUT", "DELETE"]);
        expect(db.select().from(pulseWebhooks).all()).toEqual([]);
    });

    it("creates a scheduled assignment through the assistant's frozen profile and exposes its chat and report", async () => {
        const assistant = await makeAssistant("Release");
        const pulse = routine(assistant, { providerId: "claude_code", model: "ignored-model" });
        expect(pulse).toMatchObject({ assistantId: assistant.id, mode: "work", workspaceId: null, providerId: "codex", model: "test-model", effortLevel: "high" });
        const due = new Date(Date.now() - 60_000);
        db.update(pulses).set({ nextRunAt: due }).where(eq(pulses.id, pulse.id)).run();
        assistantWork.start();
        await Promise.all([pulseService.tick(), pulseService.tick()]);
        const fired = pulseService.getById(pulse.id)!;
        expect(fired.lastAssignmentId).toBeTruthy();
        const task = assistantsRepo.assignment(fired.lastAssignmentId!)!;
        await settled(task.workerRunId!);
        expect(driver.calls.createSession.filter(call => call.runId === task.workerRunId)).toHaveLength(1);
        expect(driver.calls.createSession.find(call => call.runId === task.workerRunId)).toMatchObject({ mode: "work", model: "test-model", configSnapshot: { modelReasoningEffort: "high", assistantId: assistant.id } });
        await assistantWork.tool(task.workerRunId!, "ReportAssistantTask", { assignmentId: task.id, status: "completed", result: "Release checked", evidence: ["release-check.log"] });
        expect(pulseService.getById(pulse.id)).toMatchObject({ lastRunId: task.workerRunId, lastAssignmentStatus: "completed" });
        expect(assistantsService.conversations(assistant.id, "default").some(chat => chat.id === task.workerRunId)).toBe(true);
        await pulseService.stop(); pulseService.start(); await pulseService.tick();
        expect(assistantsRepo.assignments("default").filter(item => item.toAssistantId === assistant.id)).toHaveLength(1);
    });

    it("keeps Run now distinct from the next scheduled occurrence and prevents accumulating open tasks", async () => {
        const assistant = await makeAssistant("Release"), pulse = routine(assistant);
        const first = await pulseService.runNow(pulse.id);
        const task = assistantsRepo.assignment(first!.lastAssignmentId!)!;
        await expect(pulseService.runNow(pulse.id)).rejects.toThrow("previous routine task is still open");
        expect(assistantsRepo.assignments("default")).toHaveLength(1);
        assistantWork.start();
        await settled(task.workerRunId!);
        await assistantWork.tool(task.workerRunId!, "ReportAssistantTask", { assignmentId: task.id, status: "completed", result: "Done", evidence: ["routine-check.log"] });
        // Simulate firing the original schedule slot after an earlier manual run.
        db.update(pulses).set({ nextRunAt: pulse.nextRunAt }).where(eq(pulses.id, pulse.id)).run();
        const second = await pulseService.executePulse(pulse.id);
        expect(second?.lastAssignmentId).not.toBe(task.id);
        expect(assistantsRepo.assignments("default")).toHaveLength(2);
        await settled(assistantsRepo.assignment(second!.lastAssignmentId!)!.workerRunId!);
    });

    it("runs a repository routine as Developer while keeping its conversation under the assistant", async () => {
        const assistant = await makeAssistant("Release"), repo = workspace("routine-code");
        const pulse = routine(assistant, { mode: "developer", workspaceId: repo.id });
        assistantWork.start();
        const fired = await pulseService.runNow(pulse.id);
        const task = assistantsRepo.assignment(fired!.lastAssignmentId!)!;
        await settled(task.workerRunId!);
        expect(driver.calls.createSession.find(call => call.runId === task.workerRunId)).toMatchObject({ mode: "developer", execution: { workspaceId: repo.id, cwd: repo.rootPath } });
        expect(await runsService.getRunsByWorkspace(repo.id)).toEqual([]);
        expect(assistantsService.conversations(assistant.id, "default").some(chat => chat.id === task.workerRunId)).toBe(true);
    });

    it("validates ownership, profile edits, schedule settings and immutable assistant identity", async () => {
        const assistant = await makeAssistant("Release"), pulse = routine(assistant);
        const foreign = workspace("foreign-routine", "other-account");
        expect(() => routine(assistant, { mode: "developer", workspaceId: foreign.id })).toThrow("Workspace is unavailable");
        expect(() => routine(assistant, { timezone: "Mars/Olympus" })).toThrow("valid routine timezone");
        expect(() => routine(assistant, { hour: 9.5 })).toThrow("valid routine time");
        expect(() => pulseService.create("other-account", { ...pulse, assistantId: assistant.id })).toThrow("unavailable");
        expect(() => pulseService.update(pulse.id, { model: "another-model" })).toThrow("fixed profile");
        expect(() => pulseService.update(pulse.id, { assistantId: "other" } as never)).toThrow("original assistant");
        expect(() => pulseService.update(pulse.id, { lastAssignmentId: "forged" } as never)).toThrow("Unknown pulse setting");
        expect(() => pulseService.update(pulse.id, { frequency: "weekly", dayOfWeek: null })).toThrow("dayOfWeek");
        const changed = pulseService.update(pulse.id, { title: "Evening check", hour: 18, minute: 30, timezone: "UTC" });
        expect(changed).toMatchObject({ title: "Evening check", hour: 18, minute: 30, assistantId: assistant.id });
        const later = changed!.nextRunAt!.getTime();
        pulseService.toggle(pulse.id, false);
        expect(pulseService.toggle(pulse.id, true)?.nextRunAt!.getTime()).toBeGreaterThanOrEqual(later);
    });

    it("pauses routines when the assistant is archived and preserves accepted tasks when a routine is deleted", async () => {
        const assistant = await makeAssistant("Release"), pulse = routine(assistant);
        assistantsService.archive(assistant.id, "default", true);
        expect(pulseService.getById(pulse.id)?.isActive).toBe(false);
        await expect(pulseService.runNow(pulse.id)).rejects.toThrow("unavailable");
        assistantsService.archive(assistant.id, "default", false);
        const fired = await pulseService.runNow(pulse.id);
        const taskId = fired!.lastAssignmentId!;
        await pulseService.delete(pulse.id);
        expect(pulseService.getById(pulse.id)).toBeNull();
        expect(assistantsRepo.assignment(taskId)).toBeTruthy();
    });

    it("retires a paused repository routine before its asynchronous task admission commits", async () => {
        const assistant = await makeAssistant("Release"), repo = workspace("routine-repo");
        const pulse = routine(assistant, { mode: "developer", workspaceId: repo.id });
        const { workspaceService } = await import("../workspace");
        let release!: () => void;
        const original = workspaceService.get.bind(workspaceService);
        const gate = new Promise<void>(resolve => { release = resolve; });
        const lookup = vi.spyOn(workspaceService, "get").mockImplementation(async id => { await gate; return original(id); });
        const pending = pulseService.runNow(pulse.id);
        await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
        pulseService.toggle(pulse.id, false);
        release();
        expect(await pending).toBeNull();
        expect(assistantsRepo.assignments("default")).toHaveLength(0);
    });
});
describe("conversational assistant routines", () => {
    const input = { requestId: "morning-check", title: "Morning check", prompt: "Review the release checklist and report findings with evidence.", frequency: "daily", hour: 9, minute: 0, timezone: "Europe/Istanbul" };
    const conversation = (assistant: Assistant, overrides: Record<string, unknown> = {}) => createRun(db, { assistantId: assistant.id, providerId: assistant.providerId, mode: "work", status: "succeeded", ...overrides });
    beforeEach(() => { pulseService.start(); assistantWork.start(); });

    it("creates a teamless routine through the Codex tool broker, deduplicates retries, and runs it through Pulse", async () => {
        const assistant = await makeIndependentAssistant("Release"), source = conversation(assistant);
        const call = async () => {
            const broker = createCodexRequestBroker({ getRunState: () => ({ mode: "work", assistantId: assistant.id, fileChangeItems: new Map() }),
                getMainsToolContext: () => ({ runId: source.id, workspaceId: null, rootPath: null }) });
            const respondToRequest = vi.fn(), respondToRequestError = vi.fn();
            await broker.handleRequest({ runId: source.id, runIsDead: false, id: 42, method: "item/tool/call", params: { tool: "CreateAssistantRoutine", arguments: JSON.stringify(input) }, server: { respondToRequest, respondToRequestError } });
            expect(respondToRequestError).not.toHaveBeenCalled();
            const reply = respondToRequest.mock.calls[0][1];
            expect(reply.success).toBe(true);
            return JSON.parse(reply.contentItems[0].text);
        };
        const saved = await call();
        expect(saved).toMatchObject({ title: "Morning check", hour: 9, timezone: "Europe/Istanbul", mode: "work", workspaceId: null, isActive: true });
        await pulseService.stop(); await assistantWork.stop(); assistantWork.start(); pulseService.start();
        expect((await call()).id).toBe(saved.id);
        expect(pulseService.getAll()).toHaveLength(1);
        const fired = await pulseService.runNow(saved.id);
        const task = assistantsRepo.assignment(fired!.lastAssignmentId!)!;
        expect(task).toMatchObject({ teamId: null, toAssistantId: assistant.id });
        await settled(task.workerRunId!);
        await assistantWork.tool(task.workerRunId!, "ReportAssistantTask", { assignmentId: task.id, status: "completed", result: "Checklist reviewed", evidence: ["checklist.log"] });
        expect(await assistantWork.tool(source.id, "ReadAssistantRoutine", { routineId: saved.id })).toMatchObject({ lastAssignmentStatus: "completed", lastRunId: task.workerRunId });
        expect(driver.calls.createSession.find(call => call.runId === task.workerRunId)).toMatchObject({ mode: "work", model: "test-model", configSnapshot: { assistantId: assistant.id, modelReasoningEffort: "high" } });
    });

    it("reads, reschedules, pauses, resumes and deletes the same panel-visible record without changing its execution", async () => {
        const assistant = await makeAssistant("Release"), repo = workspace("scheduled-repo"), source = conversation(assistant, { mode: "developer", workspaceId: repo.id });
        const saved = await assistantWork.tool(source.id, "CreateAssistantRoutine", { ...input, frequency: "weekly", dayOfWeek: 1 }) as { id: string };
        expect(pulseService.getAll()[0]).toMatchObject({ id: saved.id, assistantId: assistant.id, mode: "developer", workspaceId: repo.id });
        const changed = await assistantWork.tool(source.id, "UpdateAssistantRoutine", { routineId: saved.id, frequency: "daily", hour: 10, minute: 30 }) as { nextRunAt: Date };
        expect(changed).toMatchObject({ frequency: "daily", dayOfWeek: null, hour: 10, minute: 30, timezone: input.timezone, prompt: input.prompt, mode: "developer", workspaceId: repo.id });
        expect(await assistantWork.tool(source.id, "UpdateAssistantRoutine", { routineId: saved.id, isActive: false })).toMatchObject({ isActive: false });
        expect(await assistantWork.tool(source.id, "UpdateAssistantRoutine", { routineId: saved.id, isActive: true })).toMatchObject({ isActive: true });
        expect(await assistantWork.tool(source.id, "DeleteAssistantRoutine", { routineId: saved.id })).toMatchObject({ deleted: true, id: saved.id });
        expect(pulseService.getById(saved.id)).toBeNull();
    });

    it("keeps other assistants, accounts, generic pulses and replicas outside this assistant's management scope", async () => {
        const assistant = await makeAssistant("Release"), colleague = await makeAssistant("Other"), source = conversation(assistant);
        const saved = await assistantWork.tool(source.id, "CreateAssistantRoutine", input) as { id: string };
        const base = pulseService.getById(saved.id)!;
        createAccount(db, { id: "foreign" });
        db.insert(pulses).values([
            { ...base, id: "colleague-routine", assistantId: colleague.id },
            { ...base, id: "foreign-routine", accountId: "foreign" },
            { ...base, id: "generic-pulse", assistantId: null },
            { ...base, id: "replica-routine", ownerBackendId: "another-backend" },
        ]).run();
        const listed = await assistantWork.tool(source.id, "ListAssistantRoutines", {}) as { routines: Array<{ id: string }> };
        expect(listed.routines.map(r => r.id)).toEqual([saved.id]);
        for (const routineId of ["colleague-routine", "foreign-routine", "generic-pulse", "replica-routine"]) {
            await expect(assistantWork.tool(source.id, "ReadAssistantRoutine", { routineId })).rejects.toThrow();
            await expect(assistantWork.tool(source.id, "UpdateAssistantRoutine", { routineId, isActive: false })).rejects.toThrow();
            await expect(assistantWork.tool(source.id, "DeleteAssistantRoutine", { routineId })).rejects.toThrow();
        }
        const ordinary = createRun(db, { mode: "developer", workspaceId: workspace("ordinary-code").id });
        await expect(assistantWork.tool(ordinary.id, "CreateAssistantRoutine", input)).rejects.toThrow("assistant conversation");
        db.update(assistantProfiles).set({ isArchived: true }).where(eq(assistantProfiles.id, assistant.id)).run();
        await expect(assistantWork.tool(source.id, "ListAssistantRoutines", {})).rejects.toThrow("unavailable");
    });

    it("keeps retry keys scoped to the conversation and rejects conflicting or forged settings", async () => {
        const assistant = await makeAssistant("Release"), first = conversation(assistant), second = conversation(assistant);
        const created = await assistantWork.tool(first.id, "CreateAssistantRoutine", input) as { id: string };
        await expect(assistantWork.tool(first.id, "CreateAssistantRoutine", { ...input, hour: 12 })).rejects.toThrow("different settings");
        expect((await assistantWork.tool(second.id, "CreateAssistantRoutine", input) as { id: string }).id).not.toBe(created.id);
        await expect(assistantWork.tool(first.id, "CreateAssistantRoutine", { ...input, assistantId: "forged" })).rejects.toThrow("Unknown assistant field");
        await expect(assistantWork.tool(first.id, "UpdateAssistantRoutine", { routineId: created.id, workspaceId: "forged" })).rejects.toThrow("Unknown assistant field");
        await expect(assistantWork.tool(first.id, "UpdateAssistantRoutine", { routineId: created.id })).rejects.toThrow("setting to update");
        for (const extra of [{ timezone: "Mars/Olympus" }, { hour: 9.5 }, { isActive: "yes" }, { frequency: "weekly" }]) {
            await expect(assistantWork.tool(first.id, "CreateAssistantRoutine", { ...input, ...extra, requestId: "invalid" })).rejects.toThrow();
        }
        const ctx = { workspaceId: null, rootPath: null, runId: first.id };
        await expect(dispatchMainsTool("CreateAssistantRoutine", { ...input, accountId: "forged" }, ctx)).rejects.toThrow("Invalid arguments");
        await expect(dispatchMainsTool("CreateAssistantRoutine", { ...input, minute: 80 }, ctx)).rejects.toThrow("Invalid arguments");
    });

    it("returns bounded paged summaries and an explicit timezone while preserving full prompts for reads", async () => {
        const assistant = await makeAssistant("Release"), source = conversation(assistant);
        const created = await assistantWork.tool(source.id, "CreateAssistantRoutine", { ...input, prompt: "a".repeat(1000), timezone: undefined }) as { id: string; timezone: string };
        expect(created.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
        const base = pulseService.getById(created.id)!;
        db.insert(pulses).values(Array.from({ length: 101 }, (_, index) => ({ ...base, id: `extra-${String(index).padStart(3, "0")}` }))).run();
        const first = await assistantWork.tool(source.id, "ListAssistantRoutines", {}) as { nextOffset: number; routines: Array<{ id: string; prompt: string }> };
        expect(first.routines).toHaveLength(100);
        expect(first.routines.every(r => r.prompt.length === 600)).toBe(true);
        expect(first.nextOffset).toBe(100);
        expect(await assistantWork.tool(source.id, "ListAssistantRoutines", { offset: first.nextOffset })).toMatchObject({ nextOffset: null, routines: expect.any(Array) });
        expect(await assistantWork.tool(source.id, "ReadAssistantRoutine", { routineId: created.id })).toMatchObject({ prompt: "a".repeat(1000) });
        await assistantWork.stop();
        await expect(assistantWork.tool(source.id, "DeleteAssistantRoutine", { routineId: created.id })).rejects.toThrow("shutting down");
        expect(pulseService.getById(created.id)).not.toBeNull();
    });
});

describe("archived Mate history", () => {
    it("keeps owned chats and task identity readable without admitting archived work", async () => {
        const mate = await makeAssistant("Release");
        const accountId = mate.accountId;
        const pin = { accountId, id: mate.id, pinned: true };
        expect(mate.pinnedAt).toBeNull();
        assistantsService.setPinned(pin);
        const pinnedAt = assistantsService.get(mate.id, accountId)?.pinnedAt;
        expect(pinnedAt).toBeInstanceOf(Date);
        expect(() => assistantsService.setPinned({ ...pin, pinned: "true" })).toThrow("Choose a valid pin state");
        const source = createRun(db, { status: "succeeded" });
        const worker = createRun(db, { assistantId: mate.id, status: "succeeded", mode: "work", title: "Release check" });
        assistantsRepo.enqueue({
            id: "historical", accountId, teamId, fromRunId: source.id, toAssistantId: mate.id,
            taskKey: "historical", dedupeKey: "historical", title: "Check release", prompt: "Check release", status: "completed",
            workerRunId: worker.id, result: "Release checked",
        }, { id: "historical-request", assignmentId: "historical", kind: "request", content: "Check release", status: "delivered" });
        assistantsService.archive(mate.id, accountId, true);
        expect(() => assistantsService.setPinned({ ...pin, pinned: false })).toThrow("Assistant is unavailable");

        expect((await assistantsMobile.directory(accountId)).mates).toEqual([]);
        const identity = { id: mate.id, name: mate.name, avatar: mate.avatar, isArchived: true };
        const { mates: [archived] } = await assistantsMobile.directory(accountId, mate.id);
        expect(archived).toMatchObject({ ...identity, needsSetup: false, welcome: null });
        expect(archived).not.toHaveProperty("details");
        expect(await assistantsMobile.chats(accountId, mate.id)).toMatchObject([{ id: worker.id, title: "Release check" }]);
        expect(await assistantsMobile.assignment(accountId, source.id, "historical")).toMatchObject({
            assignee: identity, workerRunId: worker.id, result: "Release checked", status: "completed",
        });
        await expect(assistantsMobile.assignment(accountId, "unrelated", "historical")).rejects.toThrow("unavailable");
        await expect(assistantsMobile.directory("foreign", mate.id)).rejects.toThrow("Account is unavailable");
        expect(() => assistantsService.require(mate.id, accountId)).toThrow("Assistant is unavailable");
        assistantsService.archive(mate.id, accountId, false);
        expect((await assistantsMobile.directory(accountId)).mates).toMatchObject([{ ...identity, isArchived: false, pinnedAt }]);
    });
});

describe("mobile Mate assignments", () => {
    it("filters and counts by assignee before paging, including work from a prior team", async () => {
        const mate = await makeAssistant("Release"), teammate = await makeAssistant("Build");
        const previousTeam = assistantsService.createTeam({ accountId: mate.accountId, name: "Previous team" });
        const base = {
            accountId: mate.accountId, taskKey: "release", title: "Review release", prompt: "Check the build.",
        };
        const add = (id: string, assignee: string, team: string, status: "queued" | "completed") => assistantsRepo.enqueue(
            { ...base, id, dedupeKey: id, toAssistantId: assignee, teamId: team, status },
            { id: `request-${id}`, assignmentId: id, kind: "request", content: base.prompt },
        );
        add("old-review", mate.id, previousTeam.id, "completed");
        add("new-review", mate.id, teamId, "queued");
        add("teammate-open", teammate.id, teamId, "queued");
        for (let index = 0; index < 100; index++) add(`teammate-${index}`, teammate.id, teamId, "completed");

        expect(await assistantsMobile.assignments(mate.accountId, mate.id, 0)).toMatchObject({
            items: [{ id: "new-review", assignee: { id: mate.id } }, { id: "old-review", assignee: { id: mate.id } }],
            activeCount: 1, hasMore: false,
        });
        expect(await assistantsMobile.assignments(mate.accountId, mate.id, "old-review")).toMatchObject({ id: "old-review" });
        expect(await assistantsMobile.assignments(mate.accountId, mate.id, "teammate-open")).toMatchObject({
            id: "teammate-open", assignee: { id: teammate.id },
        });
    });
});

describe("archived Mate deletion", () => {
    it("removes owned data and leaves shared memories and a teammate's delegated work in place", async () => {
        const mate = await makeAssistant("Release");
        const colleague = await makeAssistant("Build");
        const accountId = "default";
        const privateNote = assistantsService.saveMemory({ accountId, teamId, assistantId: mate.id, title: "Preference", content: "Private note" });
        const sharedNote = assistantsService.saveMemory({ accountId, teamId, title: "Team notes", content: "Shared note" });
        const routine = pulseService.createRoutine(accountId, mate.id, {
            title: "Daily check", prompt: "Check builds", frequency: "daily", hour: 9, minute: 0, timezone: "UTC",
        });
        createRun(db, { id: "mate-run", assistantId: mate.id, mode: "work", status: "succeeded" });
        createRun(db, { id: "archived-mate-run", assistantId: mate.id, isArchived: true, status: "succeeded" });
        createRun(db, { id: "colleague-run", assistantId: colleague.id, status: "succeeded" });
        assistantsRepo.enqueue({
            id: "received", accountId, teamId, fromAssistantId: colleague.id, fromRunId: "colleague-run", toAssistantId: mate.id,
            taskKey: "received", dedupeKey: "received", title: "Release check", prompt: "Check release", status: "completed", workerRunId: "mate-run",
        }, { id: "received-message", assignmentId: "received", kind: "request", content: "Check release", status: "delivered" });
        assistantsRepo.enqueue({
            id: "sent", accountId, teamId, fromAssistantId: mate.id, fromRunId: "mate-run", toAssistantId: colleague.id,
            taskKey: "sent", dedupeKey: "sent", title: "Build check", prompt: "Check build", status: "completed", parentId: "received",
        }, { id: "sent-message", assignmentId: "sent", kind: "request", content: "Check build", status: "delivered" });

        assistantsService.archive(mate.id, accountId, true);
        await assistantsService.remove(mate.id, accountId);

        expect(assistantsService.get(mate.id, accountId)).toBeNull();
        expect(assistantsRepo.welcome(mate.id)).toBeNull();
        expect(assistantsRepo.memory(privateNote.id)).toBeNull();
        expect(assistantsRepo.memory(sharedNote.id)?.content).toBe("Shared note");
        expect(pulseService.getById(routine.id)).toBeNull();
        expect(await runsService.getRunById("mate-run")).toBeNull();
        expect(await runsService.getRunById("archived-mate-run")).toBeNull();
        expect(await runsService.getRunById("colleague-run")).toBeTruthy();
        expect(assistantsRepo.assignment("received")).toBeNull();
        expect(assistantsRepo.message("received-message")).toBeNull();
        expect(assistantsRepo.assignment("sent")).toMatchObject({ toAssistantId: colleague.id, fromAssistantId: null, fromRunId: null, parentId: null });
        expect(assistantsRepo.message("sent-message")).toBeTruthy();
    });

    it("checks ownership, archive state, and pending work before deleting any conversations", async () => {
        const mate = await makeAssistant("Release");
        createAccount(db, { id: "other" });
        await expect(assistantsService.remove(mate.id, "other")).rejects.toThrow("not found");
        await expect(assistantsService.remove(mate.id, "default")).rejects.toThrow("Archive this Mate");
        assistantsService.archive(mate.id, "default", true);
        createRun(db, { id: "old-mate-run", assistantId: mate.id, status: "succeeded" });
        createRun(db, { id: "pending-mate-run", assistantId: mate.id, status: "running" });

        await expect(assistantsService.remove(mate.id, "default")).rejects.toThrow("running conversations");
        expect(await runsService.getRunById("old-mate-run")).toBeTruthy();
        expect(assistantsService.get(mate.id, "default")?.isArchived).toBe(true);
    });

    it("keeps an interrupted deletion archived and retries the remaining conversations", async () => {
        const mate = await makeAssistant("Release");
        createRun(db, { id: "mate-run-1", assistantId: mate.id, status: "succeeded" });
        createRun(db, { id: "mate-run-2", assistantId: mate.id, status: "succeeded" });
        assistantsService.archive(mate.id, "default", true);
        const deleteRun = runsService.deleteRun.bind(runsService);
        vi.spyOn(runsService, "deleteRun").mockImplementationOnce(deleteRun).mockRejectedValueOnce(new Error("Storage unavailable"));

        const removing = assistantsService.remove(mate.id, "default");
        expect(() => assistantsService.archive(mate.id, "default", false)).toThrow("being archived, restored or deleted");
        await expect(removing).rejects.toThrow("Storage unavailable");
        expect(assistantsService.get(mate.id, "default")?.isArchived).toBe(true);
        await assistantsService.remove(mate.id, "default");
        expect(assistantsService.get(mate.id, "default")).toBeNull();
        expect(await runsService.getRunById("mate-run-1")).toBeNull();
        expect(await runsService.getRunById("mate-run-2")).toBeNull();
    });
});

describe("assistant profiles and shared knowledge", () => {
    it("finds the latest sidebar reply for each Mate by message time", async () => {
        const release = await makeAssistant("Release manager");
        const trip = await makeAssistant("Trip planner");
        const recentTurn = createRun(db, { assistantId: release.id, updatedAt: new Date(3000) });
        const laterActivity = createRun(db, { assistantId: release.id, updatedAt: new Date(8000) });
        const otherMate = createRun(db, { assistantId: trip.id });
        const archived = createRun(db, { assistantId: release.id, isArchived: true });
        const foreign = createRun(db, { assistantId: release.id, accountId: "other" });
        const reply = (runId: string, content: string, time: number, metadata?: object) => ({
            runId, kind: "report" as const, content, createdAt: new Date(time), metadata: metadata && JSON.stringify(metadata),
        });
        const longReply = `Release ready. ${"a".repeat(250)}`;
        db.insert(runArtifacts).values([
            reply(laterActivity.id, "Older response", 1000),
            reply(recentTurn.id, "First response in the same second", 3000),
            reply(recentTurn.id, `\n ${longReply}`, 3000, { messagePhase: "final_answer" }),
            reply(laterActivity.id, "Still working", 4000, { messagePhase: "commentary" }),
            reply(laterActivity.id, "Partial answer", 5000, { messagePhase: "partial_answer" }),
            reply(laterActivity.id, "Child response", 6000, { isFromSubagent: true }),
            reply(recentTurn.id, "Set up this Mate", 7000, { source: "assistant_welcome" }),
            reply(recentTurn.id, "\n\t ", 8000),
            reply(archived.id, "Archived answer", 9000),
            reply(foreign.id, "Other account answer", 10000),
            reply(otherMate.id, "Found two routes", 2000),
        ]).run();

        expect(assistantsService.overview("default").lastReplyByAssistantId).toEqual({
            [release.id]: longReply.slice(0, 240),
            [trip.id]: "Found two routes",
        });
        expect(assistantsService.overview("other").lastReplyByAssistantId).toEqual({});
    });

    it("keeps insertion order for assistants created in the same second across teams", async () => {
        const first = await makeAssistant("Release manager");
        const second = await makeIndependentAssistant("Trip planner");
        db.update(assistantProfiles).set({ createdAt: new Date(0) }).run();

        expect(assistantsService.overview("default").assistants.map(assistant => assistant.id)).toEqual([first.id, second.id]);
    });
    it("lists an assistant’s latest activity first across repositories and Work without exposing archived or foreign chats", async () => {
        const assistant = await makeAssistant("History"), other = await makeAssistant("Other");
        assistantsRepo.patchWelcome(assistant.id, { state: "started" });
        const project = createProject(db, { id: "history-project", name: "mains" });
        const repo = createWorkspace(db, { id: "history-workspace", projectId: project.id, name: "feat/ios" });
        const createdAt = new Date("2026-11-01T00:00:00Z"), updatedAt = new Date("2026-11-14T12:00:00Z");
        createRun(db, { id: "older-code-chat", assistantId: assistant.id, workspaceId: repo.id, mode: "developer", title: "TestFlight check", createdAt, updatedAt });
        createRun(db, { id: "newer-work-chat", assistantId: assistant.id, mode: "work", createdAt: new Date("2026-11-12T00:00:00Z"), updatedAt: new Date("2026-11-13T00:00:00Z") });
        createRun(db, { id: "archived-chat", assistantId: assistant.id, isArchived: true });
        createRun(db, { id: "other-assistant-chat", assistantId: other.id });
        createRun(db, { id: "foreign-chat", assistantId: assistant.id, accountId: "foreign-account" });

        const chats = assistantsService.conversations(assistant.id, "default");
        expect(chats.map(chat => chat.id)).toEqual(["older-code-chat", "newer-work-chat"]);
        expect(chats[0]).toMatchObject({ workspaceId: repo.id, workspaceName: "feat/ios", projectName: "mains", mode: "developer", title: "TestFlight check", createdAt, updatedAt });
        expect(chats[1]).toMatchObject({ workspaceId: null, workspaceName: null, projectName: null, mode: "work" });
        expect(() => assistantsService.conversations(assistant.id, "foreign-account")).toThrow("unavailable");
    });
    it("saves each avatar family and reads legacy shapes without rewriting stored settings", async () => {
        const input = { accountId: "default", teamId, name: "Release assistant", instructions: "Help with releases", spaceId: "codex", model: "test-model", effort: "high" };
        const assistant = await assistantsService.create({ ...input, avatar: { shape: "mains", color: "rose" } });
        expect(assistant.avatar).toEqual({ shape: "mains", color: "rose" });
        expect(assistantsService.get(assistant.id, "default")?.avatar).toEqual(assistant.avatar);
        for (const avatar of [{ shape: "badge-ticket", color: "violet" }, { shape: "felt-sprout", color: "mint" }]) {
            const material = await assistantsService.create({ ...input, name: avatar.shape, avatar });
            expect(assistantsService.get(material.id, "default")?.avatar).toEqual(avatar);
        }
        for (const [shape, color] of Object.entries(ASSISTANT_ROBOT_AVATARS)) {
            const robot = await assistantsService.create({ ...input, name: shape, avatar: { shape, color } });
            expect(assistantsService.get(robot.id, "default")?.avatar).toEqual({ shape, color });
        }
        const legacyClient = await assistantsService.create({ ...input, name: "Legacy client", avatar: { shape: "cross", color: "amber" } });
        expect(legacyClient.avatar).toEqual({ shape: "arch", color: "amber" });
        for (const [legacy, current] of [["circle", "sphere"], ["square", "cube"], ["cross", "arch"]]) {
            db.update(assistantProfiles).set({ avatar: JSON.stringify({ shape: legacy, color: "mint" }) }).where(eq(assistantProfiles.id, assistant.id)).run();
            expect(assistantsService.get(assistant.id, "default")?.avatar).toEqual({ shape: current, color: "mint" });
            expect(JSON.parse(db.select().from(assistantProfiles).where(eq(assistantProfiles.id, assistant.id)).get()!.avatar).shape).toBe(legacy);
        }
        await expect(assistantsService.create({ ...input, name: "Invalid", avatar: { shape: "cube", color: "unknown" } })).rejects.toThrow("available avatar");
    });
    it("updates the profile for the next turn of an existing chat without changing the frozen execution profile", async () => {
        const assistant = await makeAssistant("Coordinator");
        const { name, description, instructions, avatar } = assistant;
        const expectedProfile = { name, description, instructions, avatar };
        const profile = { name: "Release bot", description: "Checks beta releases", instructions: "Verify signing before every release.", avatar: { shape: "metal-silver", color: "mint" } } as const;
        const input = { id: assistant.id, accountId: "default", expectedProfile, profile };
        const { runId } = await assistantWork.sendChat("default", assistant.id, "Prepare release", "profile-first-turn");
        await settled(runId);

        await expect(assistantsService.updateProfile({ ...input, accountId: "another-account" })).rejects.toThrow("unavailable");
        await expect(assistantsService.updateProfile({ ...input, profile: { ...profile, model: "different" } })).rejects.toThrow("Unknown assistant field: model");
        const updated = await assistantsService.updateProfile(input);
        expect(updated).toEqual({ ...assistant, ...profile, updatedAt: expect.any(Date) });
        await expect(assistantsService.updateProfile(input)).resolves.toEqual(updated);
        await expect(assistantsService.updateProfile({ ...input, profile: { ...profile, instructions: "Stale instructions." } })).rejects.toThrow("profile changed");

        await assistantWork.sendChat("default", assistant.id, "Check the release again", "profile-next-turn", runId);
        await settled(runId);
        expect(driver.calls.resumeSession[0]).toMatchObject({ model: assistant.model, configSnapshot: { modelReasoningEffort: assistant.effort } });
        expect(driver.calls.resumeSession[0].extraInstructions).toContain(profile.instructions);
        expect(driver.calls.resumeSession[0].extraInstructions).not.toContain(assistant.instructions);
        expect(assistantsService.conversations(assistant.id, "default").map(chat => chat.id)).toContain(runId);
    });
    it("saves the profile and membership together after validating the team change", async () => {
        const assistant = await makeAssistant("Build");
        const { id, accountId, name, description, instructions, avatar } = assistant;
        const destination = assistantsService.createTeam({ accountId, name: "Releases" });
        const note = assistantsService.saveMemory({ accountId, teamId, assistantId: id, title: "Preference", content: "Private preference" });
        const expectedProfile = { name, description, instructions, avatar };
        const profile = { ...expectedProfile, instructions: "Verify signing first." };
        const input = { id, accountId, expectedProfile, profile, teamChange: { teamId: destination.id, expectedTeamId: teamId } };

        await expect(assistantsService.updateProfile({ ...input, teamChange: { ...input.teamChange, teamId: "missing" } })).rejects.toThrow("Team not found");
        await expect(assistantsService.updateProfile({ ...input, teamChange: { ...input.teamChange, expectedTeamId: null } })).rejects.toThrow("team changed");
        createRun(db, { id: "active-edit-chat", assistantId: id, status: "running" });
        await expect(assistantsService.updateProfile(input)).rejects.toThrow("running conversations");
        expect(assistantsService.get(id, accountId)).toEqual(assistant);
        expect(assistantsRepo.memory(note.id)).toMatchObject({ teamId, revision: note.revision });

        db.update(runs).set({ status: "succeeded" }).where(eq(runs.id, "active-edit-chat")).run();
        const saved = await assistantsService.updateProfile(input);
        expect(saved).toEqual({ ...assistant, ...profile, teamId: destination.id, updatedAt: expect.any(Date) });
        await expect(assistantsService.updateProfile(input)).resolves.toEqual(saved);
        expect(assistantsRepo.memory(note.id)).toMatchObject({ teamId: destination.id, revision: note.revision + 1 });
    });
    it("saves validated model and effort changes with the profile and uses them for new Mate chats", async () => {
        assistantWork.start();
        const mate = await makeAssistant("Release");
        const { id, accountId, name, description, instructions, avatar } = mate;
        const expectedProfile = { name, description, instructions, avatar };
        const { runId } = await assistantWork.sendChat(accountId, id, "Initial review", "before-model-edit");
        await settled(runId);
        vi.mocked(providersService.getModels).mockResolvedValue([{ id: "next-model", displayName: "Next model", supportedEffortLevels: ["low"] }]);
        const change = {
            action: "updateProfile", expectedProfile, profile: { ...expectedProfile, description: "Release review" },
            modelChange: { model: "next-model", effort: "low", expectedModel: mate.model, expectedEffort: mate.effort },
        };
        await expect(assistantsMobile.manage(accountId, id, {
            ...change, modelChange: { ...change.modelChange, effort: "high" },
        }, "invalid-mate-effort")).rejects.toThrow("does not support");
        await expect(assistantsMobile.manage(accountId, id, {
            ...change, modelChange: { ...change.modelChange, expectedEffort: "medium" },
        }, "stale-mate-settings")).rejects.toThrow("model or effort changed");
        expect(assistantsService.get(id, accountId)).toEqual(mate);

        await assistantsMobile.manage(accountId, id, change, "mate-settings");
        expect(assistantsService.get(id, accountId)).toMatchObject({
            description: "Release review", model: "next-model", effort: "low",
            conversationSettings: { model: "next-model", config: { ...mate.conversationSettings.config, modelReasoningEffort: "low" } },
        });
        const next = await assistantWork.sendChat(accountId, id, "Next review", "after-model-edit");
        await settled(next.runId);
        expect(await runsService.getRunById(next.runId)).toMatchObject({ model: "next-model", configSnapshot: { modelReasoningEffort: "low" } });
        expect(await runsService.getRunById(runId)).toMatchObject({ model: mate.model, configSnapshot: { modelReasoningEffort: mate.effort } });
    });
    it("projects direct and delegated running conversations into account-scoped avatar activity", async () => {
        const assistant = await makeAssistant("Coordinator"), idle = await makeAssistant("Idle");
        createAccount(db, { id: "another-account" });
        createRun(db, { id: "active-chat", accountId: "default", assistantId: assistant.id, status: "running" });
        createRun(db, { id: "queued-chat", accountId: "default", assistantId: assistant.id, status: "queued" });
        createRun(db, { id: "finished-chat", accountId: "default", assistantId: idle.id, status: "succeeded" });
        createRun(db, { id: "foreign-chat", accountId: "another-account", assistantId: idle.id, status: "running" });
        expect(assistantsService.overview("default").activeAssistantIds).toEqual([assistant.id]);
        db.update(runs).set({ status: "succeeded" }).where(eq(runs.accountId, "default")).run();
        expect(assistantsService.overview("default").activeAssistantIds).toEqual([]);
    });
    it("pins Space, model and effort across starts, continuations and forks", async () => {
        const assistant = await makeAssistant("Coordinator");
        db.update(spaces).set({ systemPrompt: "Changed globally", mode: "chat", providerId: "claude_code" }).where(eq(spaces.id, assistant.spaceId)).run();
        db.update(providers).set({ config: JSON.stringify({ defaultModel: "different", modelReasoningEffort: "low" }) }).where(eq(providers.id, "codex")).run();
        db.insert(appSettings).values({ id: "default", accountId: "default", activeSpaceId: "claude_code" }).run();
        const { runId } = await runsService.executeRun({ accountId: "default", assistantId: assistant.id, providerId: "claude_code", goal: "Prepare release", model: "different", conversationSettings: { model: "different", config: { modelReasoningEffort: "low" } } });
        await settled(runId);
        const request = driver.calls.createSession[0];
        expect(request.model).toBe("test-model");
        expect(request.mode).toBe("work");
        expect(request.configSnapshot?.modelReasoningEffort).toBe("high");
        expect(request.extraInstructions).toContain("Original Space instructions");
        expect(request.extraInstructions).not.toContain("Changed globally");
        await runsService.continueRun({ runId, accountId: "default", message: "Next step", model: "different", conversationSettings: { model: "different", config: { modelReasoningEffort: "low" } } });
        await settled(runId);
        expect(driver.calls.resumeSession[0].model).toBe("test-model");
        expect(driver.calls.resumeSession[0].configSnapshot?.modelReasoningEffort).toBe("high");
        const fork = await runsService.forkRun({ sourceRunId: runId, accountId: "default", message: "Explore a variant" });
        await settled(fork.runId);
        expect((await runsService.getRunById(fork.runId))?.assistantId).toBe(assistant.id);
        expect(driver.calls.forkSession[0].configSnapshot?.modelReasoningEffort).toBe("high");
        await expect(runsService.updateConversationSettings(runId, { model: "different", config: {} })).rejects.toThrow("fixed");
        await expect(runsService.updateRun(runId, { model: "different" })).rejects.toThrow("fixed");
        await expect(runsService.createRun({ id: "forged", accountId: "default", providerId: "claude_code", assistantId: assistant.id })).rejects.toThrow("assistant conversation endpoint");
        expect(assistantsService.conversations(assistant.id, "default").filter(chat => chat.id !== `assistant-welcome-${assistant.id}`)).toHaveLength(2);
        expect(await runsService.listRecentRuns({ accountId: "default", providerId: "codex", mode: "work" })).toHaveLength(0);
    });
    it("sends ordinary composer context and attachments through the frozen assistant profile", async () => {
        const assistant = await makeAssistant("Release");
        const { runId } = await assistantWork.sendChat("default", assistant.id, "Use this release brief", "composer-context-start", undefined, undefined, {
            initialContext: [{ kind: "note", content: "Ship the verified commit" }],
            attachments: [{ name: "brief.txt", type: "document", mimeType: "text/plain", data: "cmVsZWFzZQ==" }],
        });
        await settled(runId);
        expect((await runsService.getContextByRun(runId)).some(row => row.content === "Ship the verified commit")).toBe(true);
        expect(driver.calls.createSession[0].model).toBe("test-model");
        await assistantWork.sendChat("default", assistant.id, "Add the checklist", "composer-context-next", runId, undefined, {
            initialContext: [{ kind: "note", content: "Verify signing before distribution" }],
        });
        await settled(runId);
        expect((await runsService.getContextByRun(runId)).some(row => row.content === "Verify signing before distribution")).toBe(true);
        expect(driver.calls.resumeSession[0].model).toBe("test-model");
    });
    it("rejects unsupported model/effort and execution-profile edits", async () => {
        await expect(assistantsService.create({ accountId: "default", teamId, name: "No", instructions: "Work", spaceId: "codex", model: "test-model", effort: "unsupported" })).rejects.toThrow("effort");
        await expect(assistantsService.create({ accountId: "default", teamId, name: "No", instructions: "Work", spaceId: "codex", model: "missing", effort: "high" })).rejects.toThrow("model");
        await expect(assistantsService.create({ accountId: "default", teamId, name: "No", instructions: "Work", spaceId: "codex", model: "test-model", effort: "high", sandboxMode: "danger-full-access" })).rejects.toThrow("Unknown assistant field");
    });
    it("shares team facts, isolates private notes and rejects stale writes", async () => {
        const a = await makeAssistant("Build"), b = await makeAssistant("Website");
        const shared = assistantsService.saveMemory({ accountId: "default", teamId, title: "Release policy", content: "Use internal TestFlight first", pinned: true });
        assistantsService.saveMemory({ accountId: "default", teamId, assistantId: a.id, title: "Private", content: "Private build preference" });
        expect(assistantsService.context(b.id, "default", "release")).toContain("internal TestFlight");
        expect(assistantsService.context(b.id, "default", "release")).not.toContain("Private build preference");
        expect(shared.revision).toBe(1);
    });
    it("keeps immutable source/revision evidence and enforces account boundaries", async () => {
        const a = await makeAssistant("Build");
        const row = assistantsService.saveMemory({ accountId: "default", teamId, assistantId: a.id, title: "Decision", content: "First" }, "source-run");
        const next = assistantsService.saveMemory({ accountId: "default", teamId, assistantId: a.id, id: row.id, title: "Decision", content: "Second", expectedRevision: row.revision }, "next-run");
        expect(next.revision).toBe(2);
        expect(next.sourceRunId).toBe("next-run");
        expect(() => assistantsService.saveMemory({ accountId: "default", teamId, assistantId: a.id, id: row.id, title: "Decision", content: "Stale", expectedRevision: row.revision })).toThrow("changed");
        createAccount(db, { id: "other" });
        expect(assistantsService.get(a.id, "other")).toBeNull();
        expect(() => assistantsService.removeMemory("other", row.id, next.revision)).toThrow("not found");
    });
    it("keeps independent assistants isolated and carries private memory through joining and leaving", async () => {
        const assistant = await makeIndependentAssistant("Build"), other = await makeIndependentAssistant("Website");
        const chat = createRun(db, { assistantId: assistant.id, status: "succeeded" });
        const otherChat = createRun(db, { assistantId: other.id, status: "succeeded" });
        const sharedNote = assistantsService.saveMemory({ accountId: "default", teamId, title: "Release policy", content: "Use the internal track.", pinned: true });
        assistantWork.start();
        const privateNote = await assistantWork.tool(chat.id, "SaveAssistantMemory", { scope: "assistant", title: "Preference", content: "Check the build logs.", pinned: true }) as { id: string };
        await expect(assistantWork.tool(chat.id, "SaveAssistantMemory", { scope: "team", title: "Preference", content: "Check the build logs." })).rejects.toThrow("Join a team");
        expect(assistantsService.overview("default").memories).toContainEqual(expect.objectContaining({ id: privateNote.id, teamId: null, assistantId: assistant.id }));
        expect(await assistantWork.tool(otherChat.id, "RecallAssistantMemory", {})).toEqual([]);
        expect(assistantsService.context(assistant.id, "default", "")).not.toContain("Use the internal track.");
        expect(assistantsService.context(assistant.id, "default", "")).not.toContain("Website");
        expect(await assistantWork.tool(chat.id, "ListAssistants", {})).toEqual([]);
        const request = { toAssistantId: other.id, taskKey: "task", title: "Check", prompt: "Check the build." };
        await expect(assistantWork.tool(chat.id, "AssignAssistantTask", request)).rejects.toThrow("Delegate only");
        const task = await assistantWork.assign({ ...request, accountId: "default" });
        expect(task.teamId).toBeNull();
        await expect(assistantWork.tool(chat.id, "ReadAssistantTask", { assignmentId: task.id })).rejects.toThrow("unavailable");
        await expect(assistantWork.tool(chat.id, "SendAssistantTaskMessage", { assignmentId: task.id, messageId: "foreign", message: "Different task" })).rejects.toThrow("unavailable");
        expect(await assistantWork.tool(chat.id, "ListAssistantTasks", {})).toEqual([]);
        expect(await assistantWork.tool(otherChat.id, "ListAssistantTasks", {})).toContainEqual(expect.objectContaining({ id: task.id }));

        const membership = { accountId: "default", id: assistant.id };
        expect(assistantsService.changeTeam({ ...membership, teamId }).teamId).toBe(teamId);
        expect(assistantsService.memories(assistant.id, "default").map(note => note.id)).toEqual(expect.arrayContaining([privateNote.id, sharedNote.id]));
        expect(assistantsService.changeTeam({ ...membership, teamId: null }).teamId).toBeNull();
        expect(assistantsService.memories(assistant.id, "default").map(note => note.id)).toEqual([privateNote.id]);
        expect(assistantsRepo.memory(sharedNote.id)?.teamId).toBe(teamId);
        expect(assistantsService.conversations(assistant.id, "default").map(run => run.id)).toContain(chat.id);
    });
    it("changes team with private notes while retaining shared knowledge, history and profile settings", async () => {
        const assistant = await makeAssistant("Build"), teammate = await makeAssistant("Website");
        const destination = assistantsService.createTeam({ accountId: "default", name: "New team" });
        const shared = assistantsService.saveMemory({ accountId: "default", teamId, title: "Old policy", content: "Old team knowledge", pinned: true });
        const privateNote = assistantsService.saveMemory({ accountId: "default", teamId, assistantId: assistant.id, title: "Preference", content: "Private build preference", pinned: true });
        assistantsService.saveMemory({ accountId: "default", teamId: destination.id, title: "New policy", content: "New team knowledge", pinned: true });
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "old-task", title: "Build", prompt: "Build" });
        assistantsRepo.patchAssignment(task.id, { status: "completed", result: "Built" });
        assistantsRepo.cancelMessages(task.id);
        createRun(db, { id: "old-chat", assistantId: assistant.id, status: "succeeded" });

        const updated = assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId: destination.id });

        expect(updated).toEqual({ ...assistant, teamId: destination.id, updatedAt: expect.any(Date) });
        expect(assistantsRepo.memory(privateNote.id)).toMatchObject({ teamId: destination.id, assistantId: assistant.id, revision: privateNote.revision + 1, pinned: true });
        expect(assistantsRepo.memory(shared.id)?.teamId).toBe(teamId);
        expect(assistantsRepo.assignment(task.id)).toMatchObject({ teamId, status: "completed", result: "Built" });
        expect(assistantsService.conversations(assistant.id, "default").some(chat => chat.id === "old-chat")).toBe(true);
        expect(assistantsService.context(assistant.id, "default", "knowledge")).toContain("New team knowledge");
        expect(assistantsService.context(assistant.id, "default", "knowledge")).not.toContain("Old team knowledge");
        expect(assistantsService.context(teammate.id, "default", "knowledge")).not.toContain("Private build preference");
        expect(() => assistantsService.saveMemory({ accountId: "default", teamId: destination.id, assistantId: assistant.id, id: privateNote.id, title: "Preference", content: "Stale", expectedRevision: privateNote.revision })).toThrow("changed");
    });
    it("validates both team and assistant account before changing membership", async () => {
        const assistant = await makeAssistant("Build");
        createAccount(db, { id: "other" });
        const foreign = assistantsService.createTeam({ accountId: "other", name: "Other" });
        expect(() => assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId: foreign.id })).toThrow("Team not found");
        expect(() => assistantsService.changeTeam({ accountId: "other", id: assistant.id, teamId: foreign.id })).toThrow("unavailable");
        expect(() => assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId: "missing" })).toThrow("Team not found");
        assistantsService.archive(assistant.id, "default", true);
        expect(() => assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId })).toThrow("unavailable");
        expect(assistantsService.get(assistant.id, "default")?.teamId).toBe(teamId);
    });
    it("keeps membership stable while conversations, assignments or deliveries are pending", async () => {
        const assistant = await makeAssistant("Build"), requester = await makeAssistant("Coordinator");
        const destination = assistantsService.createTeam({ accountId: "default", name: "New team" });
        const move = (id = assistant.id) => assistantsService.changeTeam({ accountId: "default", id, teamId: destination.id });
        createRun(db, { id: "active-chat", assistantId: assistant.id, status: "queued" });
        for (const status of ["queued", "running"] as const) {
            db.update(runs).set({ status }).where(eq(runs.id, "active-chat")).run();
            expect(() => move()).toThrow("running conversations");
        }
        db.update(runs).set({ status: "succeeded" }).where(eq(runs.id, "active-chat")).run();
        assistantsRepo.enqueue({ id: "task", accountId: "default", teamId, fromAssistantId: requester.id, toAssistantId: assistant.id, taskKey: "test", dedupeKey: "test", title: "Build", prompt: "Build" },
            { id: "delivery", assignmentId: "task", kind: "result", targetRunId: "active-chat", content: "Result" });
        for (const status of ["queued", "running", "blocked", "uncertain"] satisfies AssistantAssignment["status"][]) {
            assistantsRepo.patchAssignment("task", { status });
            expect(() => move()).toThrow("assignments");
            expect(() => move(requester.id)).toThrow("assignments");
        }
        assistantsRepo.patchAssignment("task", { status: "completed" });
        for (const status of ["queued", "dispatching", "uncertain"] as const) {
            assistantsRepo.patchMessage("delivery", { status });
            expect(() => move()).toThrow("deliveries");
            expect(() => move(requester.id)).toThrow("deliveries");
        }
        expect(assistantsService.get(assistant.id, "default")?.teamId).toBe(teamId);
        assistantsRepo.patchMessage("delivery", { status: "delivered" });
        expect(move().teamId).toBe(destination.id);
    });
    it.each(["generating", "starting"] as const)("waits for a %s welcome before changing teams", async state => {
        const assistant = await makeAssistant("Build"), destination = assistantsService.createTeam({ accountId: "default", name: "New team" });
        assistantsRepo.patchWelcome(assistant.id, { state });
        expect(() => assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId: destination.id })).toThrow("welcome");
    });
    it("rejects an assignment if its target moves teams while resolving execution", async () => {
        const assistant = await makeAssistant("Build"), destination = assistantsService.createTeam({ accountId: "default", name: "New team" });
        vi.spyOn(assistantsService, "execution").mockImplementation(async () => {
            assistantsService.changeTeam({ accountId: "default", id: assistant.id, teamId: destination.id });
            return { mode: "work" };
        });
        await expect(assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "race", title: "Build", prompt: "Build" })).rejects.toThrow("team changed");
        expect(assistantsRepo.assignments("default")).toHaveLength(0);
    });
    it("classifies assistant tables and identity as local in Bridge", () => { expect(() => auditBridgeSchema()).not.toThrow(); });
});
describe("durable assistant delegation", () => {
    it("hands saved Playbook files to the provider as ordinary run attachments", async () => {
        const mate = await makeIndependentAssistant("Reader");
        const data = Buffer.from("Compare this brief").toString("base64");
        const file = playbooksService.uploadFile({ name: "brief.txt", data });
        const book = playbooksService.create({ title: "Review", steps: [
            { ...file, id: "file", x: 0, y: 0, links: [{ port: "next", to: "task" }] },
            { id: "task", x: 300, y: 0, kind: "mate", assistantId: mate.id, instructions: "Review", workspaceId: null, links: [] },
        ] });
        assistantWork.start();
        playbooksService.start();
        try {
            const run = playbooksService.runNow({ id: book.id, revision: book.revision, requestId: "test", test: { stepId: "task", input: "" } });
            await playbooksService.tick();
            const attempt = playbooksService.getRun(run.id)!.attempts[0];
            await settled(assistantsRepo.assignment(attempt.assignmentId!)!.workerRunId!);
            const [attachment] = driver.calls.createSession[0].attachments!;
            expect(attachment).toMatchObject({ name: "brief.txt", type: "document", mimeType: "text/plain" });
            expect(readFileSync(attachment.sourcePath!, "base64")).toBe(data);
            expect(assistantsRepo.assignmentContext(attempt.assignmentId!)?.attachments).toBeUndefined();
            expect(await playbooksService.readFile(file.fileId)).toEqual({ mimeType: "text/plain", data });
        } finally {
            await playbooksService.stop();
        }
    });

    it("only admits a new team assignment while the target belongs to the selected team", async () => {
        const mate = await makeAssistant("Reviewer");
        const otherTeam = assistantsService.createTeam({ accountId: mate.accountId, name: "Other team" });
        const task = { accountId: mate.accountId, toAssistantId: mate.id, taskKey: "team-assignment", title: "Review release", prompt: "Check the build." };
        await expect(assistantWork.assign({ ...task, expectedTeamId: otherTeam.id })).rejects.toThrow("Assistant team changed");
        expect(assistantsRepo.assignments(mate.accountId)).toEqual([]);
        const assigned = await assistantWork.assign({ ...task, expectedTeamId: teamId });
        expect(assigned.teamId).toBe(teamId);
        await expect(assistantWork.assign({ ...task, expectedTeamId: teamId })).resolves.toMatchObject({ id: assigned.id });
    });

    async function parentAndWorker(): Promise<{
        parent: Assistant;
        worker: Assistant;
        runId: string;
    }> {
        const parent = await makeAssistant("Coordinator"), worker = await makeAssistant("Website", "claude_code");
        const { runId } = await assistantWork.sendChat("default", parent.id, "Prepare release", "initial-message-key");
        await settled(runId);
        return { parent, worker, runId };
    }
    it("deduplicates delegation and executes the target's own profile", async () => {
        const { worker, runId } = await parentAndWorker();
        const input = { accountId: "default", toAssistantId: worker.id, taskKey: "website", title: "Update website", prompt: "Prepare the release page" };
        const task = await assistantWork.assign(input, runId);
        expect((await assistantWork.assign(input, runId)).id).toBe(task.id);
        await expect(assistantWork.assign({ ...input, prompt: "Different work" }, runId)).rejects.toThrow("new task key");
        assistantWork.start();
        await vi.waitFor(() => expect(driver.calls.createSession).toHaveLength(2));
        await settled(task.workerRunId!);
        const child = await runsService.getRunById(task.workerRunId!);
        expect(child?.providerId).toBe("claude_code");
        expect(child?.assistantId).toBe(worker.id);
        expect(driver.calls.createSession[1].configSnapshot?.effortLevel).toBe("high");
        await vi.waitFor(() => expect(assistantsRepo.assignment(task.id)?.status).toBe("blocked"));
    });
    it("reports evidence back to the requesting conversation exactly once", async () => {
        const { worker, runId } = await parentAndWorker();
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "page", title: "Page", prompt: "Prepare page" }, runId);
        assistantWork.start();
        await vi.waitFor(async () => expect(await runsService.getRunById(task.workerRunId!)).not.toBeNull());
        await settled(task.workerRunId!);
        await expect(assistantWork.report(task.workerRunId!, { assignmentId: task.id, status: "completed", result: "Prepared", evidence: [] })).rejects.toThrow("evidence");
        const report = { assignmentId: task.id, status: "completed", result: "Prepared", evidence: ["preview:release-page"] };
        await assistantWork.report(task.workerRunId!, report);
        await assistantWork.report(task.workerRunId!, report);
        await vi.waitFor(() => expect(driver.calls.resumeSession.filter(r => r.message.includes("preview:release-page"))).toHaveLength(1));
        await settled(runId);
        expect(assistantsRepo.assignment(task.id)?.status).toBe("completed");
    });
    it("rejects team crossings and cycles in delegated work", async () => {
        const { parent, worker, runId } = await parentAndWorker();
        const foreignTeam = assistantsService.createTeam({ accountId: "default", name: "Other team" }).id;
        const other = await assistantsService.create({ accountId: "default", teamId: foreignTeam, name: "Other", instructions: "Other work", spaceId: "codex", model: "test-model", effort: "low" });
        await expect(assistantWork.assign({ accountId: "default", toAssistantId: other.id, taskKey: "other", title: "Other", prompt: "Other" }, runId)).rejects.toThrow("own team");
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "page", title: "Page", prompt: "Prepare" }, runId);
        createRun(db, { id: task.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "succeeded" });
        await expect(assistantWork.assign({ accountId: "default", toAssistantId: parent.id, taskKey: "back", title: "Back", prompt: "Do it" }, task.workerRunId!)).rejects.toThrow("cycle");
        assistantWork.start();
    await expect(assistantWork.tool(task.workerRunId!, "ReadAssistantHistory", { runId })).rejects.toThrow("only this assistant");
    });
    it("recovers pre-dispatch requests and reconciles existing worker identities", async () => {
        const { worker, runId } = await parentAndWorker();
        const first = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "first", title: "First", prompt: "First" }, runId);
        const second = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "second", title: "Second", prompt: "Second" }, runId);
        assistantsRepo.patchMessage(`request-${first.id}`, { status: "dispatching" });
        assistantsRepo.patchMessage(`request-${second.id}`, { status: "dispatching" });
        createRun(db, { id: second.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "succeeded" });
        await assistantWork.recover();
        expect(assistantsRepo.message(`request-${first.id}`)?.status).toBe("queued");
        expect(assistantsRepo.message(`request-${second.id}`)?.status).toBe("delivered");
        expect(driver.calls.createSession).toHaveLength(1);
    });
    it("does not automatically resend uncertain follow-ups after restart", async () => {
        const { worker, runId } = await parentAndWorker();
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "once", title: "Once", prompt: "Once" }, runId);
        createRun(db, { id: task.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "succeeded" });
        assistantsRepo.addMessage({ id: "uncertain-message", assignmentId: task.id, targetRunId: task.workerRunId, kind: "followup", content: "Publish", status: "dispatching" });
        vi.spyOn(runsService, "getInputStatus").mockResolvedValue({ accepted: false });
        await assistantWork.recover();
        expect(assistantsRepo.message("uncertain-message")?.status).toBe("uncertain");
        expect(assistantsRepo.assignment(task.id)?.status).toBe("uncertain");
        expect(driver.calls.resumeSession).toHaveLength(0);
    });
    it.each(["blocked", "completed"] as const)("retains the delivery failure and an explicit %s task report during reconciliation", async status => {
        const { worker, runId } = await parentAndWorker();
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "writer-lock", title: "Check", prompt: "Check the release" }, runId);
        createRun(db, { id: task.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "failed" });
        assistantsRepo.patchAssignment(task.id, { status, result: status === "completed" ? "Readiness check complete" : null });
        const error = "This conversation is open in another Codex application. Release that session before continuing.";
        assistantsRepo.addMessage({ id: "locked-delivery", assignmentId: task.id, targetRunId: task.workerRunId, kind: "followup", content: "Continue", status: "uncertain", error });
        vi.spyOn(runsService, "getInputStatus").mockResolvedValue({ accepted: false });

        await assistantWork.recover(task.id);
        await assistantWork.recover(task.id);

        expect(assistantsRepo.message("locked-delivery")).toMatchObject({ status: "uncertain", error });
        expect(assistantsRepo.assignment(task.id)).toMatchObject({ status: status === "completed" ? "completed" : "uncertain", result: status === "completed" ? "Readiness check complete" : null, error: expect.stringContaining(error) });
        expect(driver.calls.resumeSession).toHaveLength(0);
    });
    it("exposes the last conversation error for older generic uncertain deliveries without replaying them", async () => {
        const { worker, runId } = await parentAndWorker();
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "legacy-writer-lock", title: "Check", prompt: "Check the release" }, runId);
        const lastError = "thread existing-thread already has an active writer (code: -32600)";
        createRun(db, { id: task.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "failed", lastError });
        assistantsRepo.addMessage({ id: "legacy-locked-delivery", assignmentId: task.id, targetRunId: task.workerRunId, kind: "followup", content: "Continue", status: "uncertain", error: "Delivery could not be confirmed. Inspect the conversation before sending again." });
        vi.spyOn(runsService, "getInputStatus").mockResolvedValue({ accepted: false });
        await assistantWork.recover(task.id);
        const error = assistantsRepo.message("legacy-locked-delivery")?.error;
        expect(error).toContain(`Last conversation error: ${lastError}`);
        await assistantWork.recover(task.id);
        expect(assistantsRepo.message("legacy-locked-delivery")?.error).toBe(error);
        expect(driver.calls.resumeSession).toHaveLength(0);
    });
    it("cancels queued work before it reaches a provider", async () => {
        const worker = await makeAssistant("Release");
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "cancel", title: "Canceled", prompt: "Do not run" });
        await assistantWork.cancel("default", task.id);
        expect(assistantsRepo.assignment(task.id)?.status).toBe("canceled");
        expect(assistantsRepo.message(`request-${task.id}`)?.status).toBe("canceled");
        expect(driver.calls.createSession).toHaveLength(0);
    });
});
describe("assistant shutdown and restart boundaries", () => {
    it("retires profile creation before a delayed model catalog can write", async () => {
        assistantWork.start();
        let release!: (value: never[]) => void;
        vi.mocked(providersService.getModels).mockReturnValue(new Promise(resolve => { release = resolve as typeof release; }));
        const creating = assistantsService.create({ accountId: "default", teamId, name: "Delayed", instructions: "Work", spaceId: "codex", model: "test-model", effort: "high" }, assistantWork.guard());
        await vi.waitFor(() => expect(release).toBeTypeOf("function"));
        await assistantWork.stop();
        release([{ id: "test-model", displayName: "Test", supportedEffortLevels: ["high"] }] as never[]);
        await expect(creating).rejects.toThrow("shutting down");
        expect(assistantsService.overview("default").assistants).toHaveLength(0);
    });
    it("marks an orphaned native turn interrupted without replaying it", async () => {
        const assistant = await makeAssistant("Interrupted");
        const old = createRun(db, { assistantId: assistant.id, providerId: assistant.providerId, mode: "work", status: "running" });
        await assistantWork.recover();
        const restored = await runsService.getRunById(old.id);
        expect(restored?.status).toBe("failed");
        expect(restored?.lastError).toContain("interrupted");
        expect(driver.calls.createSession).toHaveLength(0);
    });
});


describe("assignment message ordering", () => {
  it("keeps a request before a follow-up created in the same second", async () => {
    const assistant = await makeAssistant("Release");
    const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "ordered", title: "Release", prompt: "Prepare" });
    await assistantWork.followup("default", task.id, "clarification", "Use the preview channel");
    expect(assistantsRepo.messages().filter(m => m.assignmentId === task.id).map(m => m.kind)).toEqual(["request", "followup"]);
  });
  it("does not send a later message past an unconfirmed delivery", async () => {
    const assistant = await makeAssistant("Release");
    const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "barrier", title: "Release", prompt: "Prepare" });
    createRun(db, { id: task.workerRunId!, assistantId: assistant.id, providerId: assistant.providerId, mode: "work", status: "succeeded" });
    assistantsRepo.patchMessage(`request-${task.id}`, { status: "delivered" });
    assistantsRepo.addMessage({ id: "earlier", assignmentId: task.id, kind: "followup", targetRunId: task.workerRunId, content: "Publish", status: "uncertain" });
    assistantsRepo.addMessage({ id: "later", assignmentId: task.id, kind: "followup", targetRunId: task.workerRunId, content: "Another instruction" });
    assistantWork.start();
    await assistantWork.drain();
    await vi.waitFor(() => expect(assistantsRepo.assignment(task.id)?.status).toBe("uncertain"));
    expect(driver.calls.resumeSession).toHaveLength(0);
    expect(assistantsRepo.message("later")?.status).toBe("queued");
  });
});


describe("dispatcher shutdown", () => {
  it.each(["succeeded", "canceled"] as const)("preserves the report when the last turn is %s", async (status) => {
    const mate = await makeAssistant("Release");
    const task = await assistantWork.assign({ accountId: "default", toAssistantId: mate.id, taskKey: "final", title: "Review", prompt: "Review" });
    const runId = task.workerRunId!;
    let finish!: () => void;
    const lastMessage = new Promise<void>(resolve => { finish = resolve; });
    const execute = vi.spyOn(driver.driver, "executePrompt").mockImplementation(async (_session, _prompt, _emit, signal) => {
      signal.addEventListener("abort", finish, { once: true });
      await lastMessage;
      return { status: signal.aborted ? "canceled" : "succeeded" };
    });
    assistantWork.start();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    await assistantWork.report(runId, { assignmentId: task.id, status: "completed", result: "Reviewed", evidence: ["check"] });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let stopped = false;
    const stopping = assistantWork.stop().then(() => { stopped = true; });
    try {
      await vi.advanceTimersByTimeAsync(100);
      expect(stopped).toBe(false);
      if (status === "succeeded") finish();
      else await vi.advanceTimersByTimeAsync(3000);
      await stopping;
      await runSessionRegistry.whenIdle(runId);
      expect((await runsService.getRunById(runId))?.status).toBe(status);
      expect(assistantsRepo.assignment(task.id)).toMatchObject({ status: "completed", result: "Reviewed" });
    } finally {
      vi.useRealTimers();
      finish();
      await stopping;
    }
  });

  it("cancels its own pending native input before joining dispatch", async () => {
    const assistant = await makeAssistant("Release");
    const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "shutdown", title: "Release", prompt: "Prepare" });
    createRun(db, { id: task.workerRunId!, assistantId: assistant.id, providerId: assistant.providerId, mode: "work", status: "succeeded" });
    assistantsRepo.patchMessage(`request-${task.id}`, { status: "delivered" });
    await assistantWork.followup("default", task.id, "pending-ack", "Continue");
    let reject!: (error: Error) => void;
    const continuing = vi.spyOn(runsService, "continueRun").mockImplementation(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    const aborting = vi.spyOn(runsService, "abortRun").mockImplementation(async () => { reject(new Error("Stopped before input acceptance")); });
    assistantWork.start();
    await vi.waitFor(() => expect(continuing).toHaveBeenCalledTimes(1));
    await assistantWork.stop();
    expect(aborting).toHaveBeenCalledWith(task.workerRunId);
    expect(assistantsRepo.message(`${task.id}:pending-ack`)?.status).toBe("uncertain");
    expect(() => assistantWork.guard()()).toThrow("shutting down");
  });
});


describe("stopped requesters", () => {
  it("retains a teammate report without restarting a chat the user stopped", async () => {
    const parent = await makeAssistant("Coordinator"), worker = await makeAssistant("Release");
    const { runId } = await assistantWork.sendChat("default", parent.id, "Prepare release", "stopped-parent-key");
    await settled(runId);
    const task = await assistantWork.assign({ accountId: "default", toAssistantId: worker.id, taskKey: "prepare", title: "Prepare", prompt: "Prepare a draft" }, runId);
    createRun(db, { id: task.workerRunId!, assistantId: worker.id, providerId: worker.providerId, mode: "work", status: "succeeded" });
    await runsService.cancelRun(runId);
    await assistantWork.report(task.workerRunId!, { assignmentId: task.id, status: "completed", result: "Draft prepared", evidence: ["draft-reference"] });
    assistantWork.start();
    await vi.waitFor(() => expect(assistantsRepo.messages()).toHaveLength(0));
    expect(driver.calls.resumeSession).toHaveLength(0);
    expect(assistantsRepo.assignment(task.id)?.result).toBe("Draft prepared");
    expect((await runsService.getRunById(runId))?.status).toBe("canceled");
  });
});

describe("one-time assistant welcome", () => {
    const question = { header: "First step", question: "I'm your release assistant. Where shall we start?", options: [
        { label: "Check TestFlight", description: "Review the current build." },
        { label: "Prepare release notes", description: "Summarize the changes." },
        { label: "Review the release", description: "Inspect readiness." },
    ], idleMessage: "Message me whenever you're ready." };
    async function ready(name = "Release") {
        const generate = vi.fn().mockResolvedValue(JSON.stringify(question));
        driver.driver.generateText = generate;
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const assistant = await makeAssistant(name);
        assistantWork.start();
        await vi.waitFor(() => expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("ready"));
        return { assistant, generate, welcome: assistantsService.welcome(assistant.id, "default")! };
    }
    it("resumes profile setup, saves edited instructions, then starts real work in the reserved conversation", async () => {
        const generate = vi.fn()
            .mockResolvedValueOnce(JSON.stringify({ question: "Which release checks should I run?" }))
            .mockResolvedValueOnce(JSON.stringify({ description: "Check releases", instructions: "Check builds and signing." }));
        driver.driver.generateText = generate;
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const assistant = await assistantsService.create({ accountId: "default", teamId: null, name: "Release", spaceId: "codex", model: "test-model", effort: "high", profileSetup: true });
        expect(assistant.teamId).toBeNull();
        const read = () => assistantsService.welcome(assistant.id, "default")!;
        const { runId } = read();
        assistantWork.start();
        expect(read().state).toBe("ready");
        expect(generate).not.toHaveBeenCalled();
        await expect(assistantWork.sendChat("default", assistant.id, "Start work", "early")).rejects.toThrow("Finish setting up");
        const first = { action: "answer", step: 0, answer: "Help with releases" };
        assistantWelcome.setupProfile("default", assistant.id, first);
        await vi.waitFor(() => expect(read().question?.question).toBe("Which release checks should I run?"));
        const followUpAt = read().question?.profileSetup?.questionAt;
        expect(followUpAt).toEqual(expect.any(Number));
        assistantWelcome.setupProfile("default", assistant.id, first);
        expect(generate).toHaveBeenCalledTimes(1);
        await assistantWork.stop();
        assistantWork.start();
        expect(read().question?.profileSetup?.turns).toHaveLength(1);
        assistantWelcome.setupProfile("default", assistant.id, { action: "answer", step: 1, answer: "Builds and signing" });
        await vi.waitFor(() => expect(read().question?.profileSetup?.draft?.description).toBe("Check releases"));
        expect(generate).toHaveBeenLastCalledWith(expect.stringContaining("Builds and signing"), expect.objectContaining({ isolated: true, model: "test-model", effort: "high" }));
        expect(driver.calls.createSession).toHaveLength(0);
        const profile = { description: "Release checks", instructions: "Check signing. Ask before uploading." };
        assistantWelcome.setupProfile("default", assistant.id, { action: "save", profile });
        assistantWelcome.setupProfile("default", assistant.id, { action: "save", profile });
        expect(assistantsService.require(assistant.id, "default")).toMatchObject(profile);
        expect(read()).toMatchObject({ state: "skipped", runId, question: { profileSetup: {
            saved: true, savedAt: expect.any(Number), turns: [
                { questionAt: read().createdAt.getTime() }, { questionAt: followUpAt },
            ],
        } } });
        expect(driver.calls.createSession).toHaveLength(0);
        expect((await assistantWork.sendChat("default", assistant.id, "Check this build", `welcome-${assistant.id}`, runId)).runId).toBe(runId);
        await settled(runId);
        expect(driver.calls.createSession).toHaveLength(1);
    });

    it("generates one role-based question with frozen model/effort without starting a native run", async () => {
        const { assistant, generate, welcome } = await ready();
        expect(driver.calls.createSession).toHaveLength(0);
        expect(welcome.question).toEqual(question);
        expect(generate).toHaveBeenCalledWith(expect.stringContaining('"name":"Release"'), expect.objectContaining({ model: "test-model", effort: "high", isolated: true, signal: expect.any(AbortSignal) }));
        expect(assistantsService.overview("default").welcomes?.[0]).not.toHaveProperty("setupPrompt");
        expect(assistantsRepo.welcome(assistant.id)?.setupPrompt).toContain("untrusted reference data");
        await assistantWork.stop();
        assistantWork.start();
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(generate).toHaveBeenCalledTimes(1);
        expect(assistantsService.conversations(assistant.id, "default").map(chat => chat.id)).toEqual([welcome.runId]);
        expect(driver.calls.createSession).toHaveLength(0);
    });
    it("skips without work and persists a friendly idle message across restart", async () => {
        const { assistant, welcome } = await ready();
        await assistantWelcome.respond("default", assistant.id, null);
        await assistantWelcome.respond("default", assistant.id, null);
        await assistantWork.stop();
        assistantWork.start();
        const saved = assistantsService.welcome(assistant.id, "default")!;
        expect(saved.state).toBe("skipped");
        expect(saved.question?.idleMessage).toBe(question.idleMessage);
        expect(driver.calls.createSession).toHaveLength(0);
        expect(await runsService.getRunById(welcome.runId)).toBeNull();
    });
    it("starts the chosen request exactly once, with the welcome ahead of the first real user message", async () => {
        const { assistant, welcome } = await ready();
        const [first, duplicate] = await Promise.all([
            assistantWelcome.respond("default", assistant.id, "Check TestFlight"),
            assistantWelcome.respond("default", assistant.id, "Check TestFlight"),
        ]);
        expect(first).toEqual(duplicate);
        expect(first.runId).toBe(welcome.runId);
        await settled(first.runId);
        expect(driver.calls.createSession).toHaveLength(1);
        expect(driver.calls.createSession[0].goal).toBe("Check TestFlight");
        expect(driver.calls.createSession[0]).toMatchObject({ mode: "work", execution: { workspaceId: null } });
        const history = await runsService.getHistoryPage({ runId: first.runId, direction: "latest" });
        const reports = history.artifacts.filter(a => a.kind === "report");
        expect(reports[0]?.content).toBe(question.question);
        expect(history.artifacts.filter(a => String(a.kind) === "user-prompt").map(a => a.content)).toEqual(["Check TestFlight"]);
        expect((await runsService.getContextByRun(first.runId)).some(row => row.metadata?.origin === "assistant_setup")).toBe(true);
        await assistantWelcome.respond("default", assistant.id, "Check TestFlight");
        await expect(assistantWelcome.respond("default", assistant.id, "Different task")).rejects.toThrow("already answered");
        expect(driver.calls.createSession).toHaveLength(1);
        expect(assistantsService.conversations(assistant.id, "default").map(chat => chat.id)).toEqual([first.runId]);
    });
    it("starts a welcome in the selected repo without changing the assistant profile", async () => {
        const { assistant, welcome } = await ready(), repo = workspace("welcome-repo");
        const target = { mode: "developer" as const, workspaceId: repo.id };
        const [first, duplicate] = await Promise.all([
            assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, target),
            assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, target),
        ]);
        expect(first).toEqual(duplicate);
        await settled(welcome.runId);
        expect(driver.calls.createSession).toHaveLength(1);
        expect(driver.calls.createSession[0]).toMatchObject({ mode: "developer", model: assistant.model, execution: { workspaceId: repo.id, cwd: repo.rootPath } });
        expect(assistantsService.welcome(assistant.id, "default")?.execution).toEqual(target);
        expect(assistantsService.overview("default").welcomes?.find(row => row.assistantId === assistant.id)?.execution).toEqual(target);
        expect(assistantsService.get(assistant.id, "default")).toEqual(assistant);
        await expect(assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, { mode: "work" })).rejects.toThrow("original workspace");
    });
    it("rejects unavailable welcome repos before accepting an answer, and permits an unbound retry", async () => {
        const { assistant, welcome } = await ready();
        createAccount(db, { id: "other" });
        const foreign = workspace("foreign-welcome", "other"), archived = workspace("archived-welcome");
        db.update((await import("../../db/schema")).workspaces).set({ isArchived: true }).where(eq((await import("../../db/schema")).workspaces.id, archived.id)).run();
        for (const workspaceId of [foreign.id, archived.id, "missing"]) {
            await expect(assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, { mode: "developer", workspaceId })).rejects.toThrow("Workspace is unavailable");
            expect(assistantsService.welcome(assistant.id, "default")).toMatchObject({ state: "ready", answer: null });
            expect(await runsService.getRunById(welcome.runId)).toBeNull();
        }
        await assistantWelcome.respond("default", assistant.id, "Check TestFlight");
        await settled(welcome.runId);
        expect(driver.calls.createSession[0].mode).toBe("work");
    });
    it("keeps the accepted repo across a failed start and restart without replaying a different task", async () => {
        const { assistant, welcome } = await ready(), repo = workspace("retry-welcome");
        const execute = vi.spyOn(runsService, "executeRun").mockRejectedValueOnce(new Error("Connection lost before run creation"));
        await expect(assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, { mode: "developer", workspaceId: repo.id })).rejects.toThrow("Connection lost");
        expect(assistantsService.welcome(assistant.id, "default")).toMatchObject({ state: "starting", answer: "Check TestFlight", execution: { mode: "developer", workspaceId: repo.id } });
        await assistantWork.stop(); assistantWork.start();
        expect(driver.calls.createSession).toHaveLength(0);
        await expect(assistantWelcome.respond("default", assistant.id, "Check TestFlight", {}, { mode: "work" })).rejects.toThrow("original workspace");
        await assistantWelcome.respond("default", assistant.id, "Check TestFlight");
        await settled(welcome.runId);
        expect(execute).toHaveBeenCalledTimes(2);
        expect(driver.calls.createSession).toHaveLength(1);
        expect(driver.calls.createSession[0].execution).toMatchObject({ workspaceId: repo.id, cwd: repo.rootPath });
    });
    it("uses a selected repo when the first real message follows a skipped welcome", async () => {
        const { assistant, welcome } = await ready(), repo = workspace("skip-welcome-repo");
        await assistantWelcome.respond("default", assistant.id, null);
        await assistantWork.sendChat("default", assistant.id, "Review this repo", `welcome-${assistant.id}`, welcome.runId, undefined, {}, { mode: "developer", workspaceId: repo.id });
        await settled(welcome.runId);
        expect(driver.calls.createSession[0]).toMatchObject({ mode: "developer", execution: { workspaceId: repo.id, cwd: repo.rootPath } });
    });
    it("allows ordinary free text and attachments after skip, with idempotent delivery", async () => {
        const { assistant, welcome } = await ready();
        await assistantWelcome.respond("default", assistant.id, null);
        const key = `welcome-${assistant.id}`;
        const first = await assistantWork.sendChat("default", assistant.id, "Review this brief", key, welcome.runId, assistantWork.guard(), { initialContext: [{ kind: "note", content: "Verified release brief" }] });
        await settled(first.runId);
        await assistantWork.sendChat("default", assistant.id, "Review this brief", key, welcome.runId, assistantWork.guard());
        expect(driver.calls.createSession).toHaveLength(1);
        expect((await runsService.getContextByRun(first.runId)).some(row => row.content === "Verified release brief")).toBe(true);
        const next = await assistantWork.sendChat("default", assistant.id, "A different conversation", "welcome-new-chat");
        await settled(next.runId);
        expect(next.runId).not.toBe(first.runId);
        expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("started");
    });
    it("retries malformed generation without ever creating an interactive run", async () => {
        const generate = vi.fn().mockResolvedValueOnce("invalid JSON").mockResolvedValue(JSON.stringify(question));
        driver.driver.generateText = generate;
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const assistant = await makeAssistant("Release");
        assistantWork.start();
        await vi.waitFor(() => expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("failed"));
        assistantWelcome.retry("default", assistant.id);
        await vi.waitFor(() => expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("ready"));
        expect(generate).toHaveBeenCalledTimes(2);
        expect(driver.calls.createSession).toHaveLength(0);
    });
    it("cancels generation on shutdown and safely retries only the question after restart", async () => {
        const generate = vi.fn().mockImplementationOnce((_prompt, options) => new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new Error("canceled")), { once: true }))).mockResolvedValue(JSON.stringify(question));
        driver.driver.generateText = generate;
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        const assistant = await makeAssistant("Release");
        assistantWork.start();
        await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
        await assistantWork.stop();
        expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("generating");
        assistantWork.start();
        await vi.waitFor(() => expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("ready"));
        expect(generate).toHaveBeenCalledTimes(2);
        expect(driver.calls.createSession).toHaveLength(0);
    });
    it("reconciles a lost dispatch response using its existing run, without replaying it", async () => {
        const { assistant, welcome } = await ready();
        await assistantWelcome.respond("default", assistant.id, "Check TestFlight");
        await settled(welcome.runId);
        assistantsRepo.patchWelcome(assistant.id, { state: "starting" });
        await assistantWork.stop();
        assistantWork.start();
        expect(assistantsService.welcome(assistant.id, "default")?.state).toBe("started");
        expect(driver.calls.createSession).toHaveLength(1);
    });
    it("does not generate a welcome for archived assistants or another account", async () => {
        const assistant = await makeAssistant("Release");
        assistantsService.archive(assistant.id, "default", true);
        const generate = vi.fn();
        driver.driver.generateText = generate;
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        assistantWork.start();
        await expect(assistantWelcome.respond("another-account", assistant.id, null)).rejects.toThrow("unavailable");
        expect(generate).not.toHaveBeenCalled();
    });
});

describe("task-local execution and Code assistant calls", () => {
    it("accepts a scoped Code task report through the dynamic tool broker and delivers it to its requester", async () => {
        const w = workspace("code-report"), assistant = await makeAssistant("TestFlight");
        const source = createRun(db, { id: "report-source", workspaceId: w.id, providerId: "codex", sessionId: "source-session", title: "TestFlight readiness", mode: "developer", status: "succeeded" });
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "code-report", title: "Check", prompt: "Check TestFlight" }, source.id);
        // Native task reports arrive during the worker turn, before its terminal status.
        let finishWorker!: () => void;
        const workerTurn = new Promise<void>(resolve => { finishWorker = resolve; });
        const executePrompt = driver.driver.executePrompt;
        driver.driver.executePrompt = async (...args) => {
            if ((args[0] as { id: string }).id === task.workerRunId) await workerTurn;
            return executePrompt(...args);
        };
        assistantWork.start();
        await vi.waitFor(() => expect(driver.calls.createSession.some(call => call.runId === task.workerRunId)).toBe(true));
        const request = driver.calls.createSession.find(call => call.runId === task.workerRunId)!;
        const broker = createCodexRequestBroker({
            getRunState: () => ({ mode: request.mode, assistantId: request.configSnapshot?.assistantId as string, fileChangeItems: new Map() }),
            getMainsToolContext: () => ({ workspaceId: w.id, rootPath: w.rootPath, runId: task.workerRunId! }),
        });
        const respondToRequest = vi.fn(), respondToRequestError = vi.fn();
        try {
            await broker.handleRequest({ runId: task.workerRunId!, runIsDead: false, id: 42, method: "item/tool/call", params: {
                tool: "ReportAssistantTask", arguments: { assignmentId: task.id, status: "completed", result: "Readiness check complete: NOT READY", evidence: ["swift-test.log"] },
            }, server: { respondToRequest, respondToRequestError } });
        } finally { finishWorker(); }
        expect(respondToRequestError).not.toHaveBeenCalled();
        expect(respondToRequest).toHaveBeenCalledWith(42, expect.objectContaining({ success: true }));
        expect(assistantsRepo.assignment(task.id)).toMatchObject({ status: "completed", result: "Readiness check complete: NOT READY", error: null });
        await vi.waitFor(() => expect(assistantsRepo.assignmentMessages(task.id).find(message => message.id.startsWith("report-"))).toMatchObject({ status: "delivered", error: null }));
        await vi.waitFor(async () => {
            const sourceHistory = await runsService.getHistoryPage({ runId: source.id });
            expect(sourceHistory.artifacts).toContainEqual(expect.objectContaining({ kind: "user-prompt", metadata: expect.objectContaining({ assistantTaskInput: expect.objectContaining({ kind: "result" }) }) }));
        });
        expect(assistantsService.assignment("default", task.id)?.activity?.find(item => item.kind === "result")?.content).toBe("Readiness check complete: NOT READY");
        await settled(source.id);
    });
    it("stores missing team membership without creating a default team", async () => {
        const assistant = await makeIndependentAssistant("Trip planner");
        const overview = assistantsService.overview("default");
        expect(overview.teams.map(team => team.id)).toEqual([teamId]);
        expect(overview.assistants).toEqual([expect.objectContaining({ id: assistant.id, teamId: null })]);
    });
    it("creates a Work assistant from a Code Space without a workspace choice and saves its avatar", async () => {
        db.update(spaces).set({ mode: "developer" }).where(eq(spaces.id, "codex")).run();
        const assistant = await assistantsService.create({ accountId: "default", teamId, name: "Trip planner", description: "Plan trips", instructions: "Plan practical trips.", spaceId: "codex", model: "test-model", effort: "high", avatar: { shape: "cube", color: "mint" } });
        expect(assistant).not.toHaveProperty("workspaceId");
        expect(assistant).not.toHaveProperty("mode");
        expect(assistant.avatar).toEqual({ shape: "cube", color: "mint" });
        const result = await assistantWork.sendChat("default", assistant.id, "Plan a trip", "task-local-work-chat");
        await settled(result.runId);
        const run = await runsService.getRunById(result.runId);
        expect(run).toMatchObject({ mode: "work", workspaceId: null });
        expect(driver.calls.createSession.at(-1)?.execution.cwd).toContain(join("runs", result.runId, "work"));
    });
    it("runs one assistant against two task workspaces and preserves each conversation on resume", async () => {
        const a = workspace("app"), b = workspace("landing"), assistant = await makeAssistant("Release");
        const first = await assistantWork.sendChat("default", assistant.id, "Check the app", "task-local-code-app", undefined, undefined, {}, { mode: "developer", workspaceId: a.id });
        await settled(first.runId);
        const second = await assistantWork.sendChat("default", assistant.id, "Check landing", "task-local-code-web", undefined, undefined, {}, { mode: "developer", workspaceId: b.id });
        await settled(second.runId);
        expect((await runsService.getRunById(first.runId))?.workspaceId).toBe(a.id);
        expect((await runsService.getRunById(second.runId))?.workspaceId).toBe(b.id);
        expect(await runsService.getRunsByWorkspace(a.id)).toEqual([]);
        expect(await runsService.getRunsByWorkspace(b.id)).toEqual([]);
        expect(assistantsService.conversations(assistant.id, "default").map(chat => chat.id)).toEqual(expect.arrayContaining([first.runId, second.runId]));
        db.update(spaces).set({ mode: "chat" }).where(eq(spaces.id, "codex")).run();
        await assistantWork.sendChat("default", assistant.id, "Check again", "task-local-followup", first.runId);
        await settled(first.runId);
        expect(driver.calls.resumeSession.at(-1)).toMatchObject({ mode: "developer", model: "test-model", execution: { workspaceId: a.id, cwd: a.rootPath } });
        await expect(assistantWork.sendChat("default", assistant.id, "Check the app", "task-local-code-app", undefined, undefined, {}, { mode: "developer", workspaceId: b.id })).rejects.toThrow("different workspace");
    });
    it("lets ordinary Code chats delegate, keeping private memory and unrelated tasks isolated", async () => {
        const w = workspace("normal-code"), assistant = await makeAssistant("TestFlight");
        const source = createRun(db, { id: "normal-code-source", workspaceId: w.id, accountId: "default", providerId: "codex", mode: "developer", status: "succeeded" });
        const other = createRun(db, { id: "other-code-source", workspaceId: w.id, accountId: "default", providerId: "codex", mode: "developer", status: "succeeded" });
        const task = await assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "ordinary-call", title: "TestFlight check", prompt: "Check signing" }, source.id);
        expect(task.execution).toEqual({ mode: "developer", workspaceId: w.id });
        expect(task.fromAssistantId).toBeNull();
        assistantWork.start();
        await vi.waitFor(() => expect(assistantsRepo.assignment(task.id)?.status).toBe("blocked"));
        expect((await runsService.getRunById(task.workerRunId!))?.workspaceId).toBe(w.id);
        expect(await assistantWork.tool(source.id, "ReadAssistantTask", { assignmentId: task.id })).toMatchObject({ id: task.id });
        await expect(assistantWork.tool(other.id, "ReadAssistantTask", { assignmentId: task.id })).rejects.toThrow("unavailable");
        await expect(assistantWork.tool(source.id, "RecallAssistantMemory", {})).rejects.toThrow("assistant conversation");
        await assistantWork.report(task.workerRunId!, { assignmentId: task.id, status: "completed", result: "Signing verified", evidence: ["Build 42 passed"] });
        const history = await runsService.getHistoryPage({ runId: source.id });
        expect(history.artifacts.some(a => a.metadata?.source === "assistant_assignment" && a.metadata.assignmentId === task.id)).toBe(true);
    });
    it("rejects an unfinished Mate mention before accepting a new or continued Code message and allows retry after setup", async () => {
        const accountId = "default";
        const w = workspace("mention-setup");
        const mate = await assistantsService.create({ accountId, name: "TestFlight", spaceId: "codex", model: "test-model", profileSetup: true });
        const source = createRun(db, { id: "mention-setup-source", workspaceId: w.id, accountId, providerId: "codex", mode: "developer", status: "succeeded" });
        const token = `@assistant-${mate.id}`;
        const message = `${token} Check the current build`;
        const context = [{ kind: "note" as const, metadata: { source: "assistant_mention", assistantId: mate.id, token, requestId: "selected-mate" } }];
        const continuedMessage = { accountId, runId: source.id, message, clientUserMessageId: "mention-message", additionalContext: context };

        await expect(runsService.executeRun({
            accountId, providerId: "codex", spaceId: "codex", mode: "developer", workspaceId: w.id,
            goal: message, reservedRunId: "rejected-mention", clientPromptId: "new-mention", initialContext: context,
        })).rejects.toThrow("Finish setting up this assistant’s profile first");
        await expect(runsService.continueRun(continuedMessage)).rejects.toThrow("Finish setting up this assistant’s profile first");
        expect(await runsService.getRunById("rejected-mention")).toBeNull();
        expect(await runsService.getRunById(source.id)).toMatchObject({ status: "succeeded" });
        expect(await runsService.getContextByRun(source.id)).toEqual([]);
        expect((await runsService.getHistoryPage({ runId: source.id })).artifacts).toEqual([]);
        expect(db.select({ status: workspaces.status }).from(workspaces).where(eq(workspaces.id, w.id)).get()).toEqual({ status: "todo" });
        expect(assistantsRepo.assignments(accountId)).toEqual([]);
        expect(driver.calls.createSession).toEqual([]);
        expect(driver.calls.resumeSession).toEqual([]);

        const profile = { description: "Check releases", instructions: "Check builds and signing." };
        driver.driver.generateText = vi.fn().mockResolvedValue(JSON.stringify(profile));
        vi.mocked(createWorkAdapter).mockReturnValue(createWorkRunAdapter(driver.driver));
        assistantWork.start();
        assistantWelcome.setupProfile(accountId, mate.id, { action: "answer", step: 0, answer: "Help with releases" });
        await vi.waitFor(() => expect(assistantsService.welcome(mate.id, accountId)?.question?.profileSetup?.draft).toEqual(profile));
        assistantWelcome.setupProfile(accountId, mate.id, { action: "save", profile });
        expect(assistantsRepo.assignments(accountId)).toEqual([]);

        await expect(runsService.continueRun(continuedMessage)).resolves.toMatchObject({ runId: source.id, resumed: true });
        await vi.waitFor(() => expect(assistantsRepo.assignments(accountId)).toEqual([
            expect.objectContaining({ fromRunId: source.id, toAssistantId: mate.id, prompt: "@TestFlight Check the current build" }),
        ]));
    });
    it("dispatches a structured @ selection only after its exact prompt is accepted and deduplicates replayed context", async () => {
        const w = workspace("mention-code"), assistant = await makeAssistant("TestFlight");
        const source = createRun(db, { id: "mention-source", workspaceId: w.id, accountId: "default", providerId: "codex", mode: "developer", status: "succeeded" });
        const { prepareAssistantMentions } = await import("./assistant-mentions");
        const prepared = prepareAssistantMentions({ accountId: "default", mode: "developer", assistantId: null, prompt: "Check the current build", promptId: "accepted-mention-message", context: { initialContext: [
            { kind: "note", metadata: { source: "assistant_mention", assistantId: assistant.id, token: `@assistant-${assistant.id}`, requestId: "stable-mention-request" } },
            { kind: "note", content: "Check build 42 only" },
        ] } });
        for (const item of prepared.items ?? []) await runsService.addContext({ runId: source.id, ...item });
        assistantWork.start();
        await assistantWork.drain();
        expect(assistantsRepo.assignments("default")).toHaveLength(0);
        await insertRunInputArtifact(source.id, { type: "artifact", kind: "user-prompt", content: "A different message with the same receipt", metadata: { clientPromptId: prepared.promptId } });
        await assistantWork.drain();
        expect(assistantsRepo.assignments("default")).toHaveLength(0);
        await insertRunInputArtifact(source.id, { type: "artifact", kind: "user-prompt", content: "Check the current build", metadata: { clientPromptId: prepared.promptId } });
        await assistantWork.drain();
        await vi.waitFor(() => expect(assistantsRepo.assignments("default")).toHaveLength(1));
        const task = assistantsRepo.assignments("default")[0];
        await settled(task.workerRunId!);
        expect((await runsService.getContextByRun(task.workerRunId!)).some(item => item.content === "Check build 42 only")).toBe(true);
        for (const item of prepared.items ?? []) await runsService.addContext({ runId: source.id, ...item });
        await assistantWork.drain();
        await assistantWork.stop(); assistantWork.start(); await assistantWork.drain();
        expect(assistantsRepo.assignments("default")).toHaveLength(1);
        expect(driver.calls.createSession.filter(c => c.runId === task.workerRunId)).toHaveLength(1);
    });
    it("rejects foreign and archived workspace targets before admitting work", async () => {
        const foreign = workspace("foreign", "another-account"), archived = workspace("archived"), assistant = await makeAssistant("TestFlight");
        db.update((await import("../../db/schema")).workspaces).set({ isArchived: true }).where(eq((await import("../../db/schema")).workspaces.id, archived.id)).run();
        for (const id of [foreign.id, archived.id]) await expect(assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: id, title: "Check", prompt: "Check", execution: { mode: "developer", workspaceId: id } })).rejects.toThrow("Workspace is unavailable");
        expect(assistantsRepo.assignments("default")).toHaveLength(0);
    });
});

it.each(["developer", "work"] as const)("connects a real %s submission to its teamless @ task", async mode => {
    const sourceWorkspace = mode === "developer" ? workspace("submitted-code") : null;
    const assistant = await makeIndependentAssistant("TestFlight");
    assistantWork.start();
    const source = await runsService.executeRun({ accountId: "default", providerId: "codex", spaceId: "codex", mode, workspaceId: sourceWorkspace?.id,
        goal: `@assistant-${assistant.id} Check build 42`, clientPromptId: "source-message", initialContext: [{ kind: "note", metadata: { source: "assistant_mention", assistantId: assistant.id, token: `@assistant-${assistant.id}`, requestId: "selected-assistant" } }] });
    await settled(source.runId);
    await vi.waitFor(() => expect(assistantsRepo.assignments("default").some(t => t.fromRunId === source.runId)).toBe(true));
    const task = assistantsRepo.assignments("default").find(t => t.fromRunId === source.runId)!;
    expect(task).toMatchObject({ teamId: null, toAssistantId: assistant.id });
    expect(task.prompt).toBe("@TestFlight Check build 42");
    expect(task.execution).toEqual(sourceWorkspace ? { mode, workspaceId: sourceWorkspace.id } : { mode });
    await settled(task.workerRunId!);
    expect(await runsService.getRunById(task.workerRunId!)).toMatchObject({ mode, workspaceId: sourceWorkspace?.id ?? null });
    const sourceContext = driver.calls.createSession.find(request => request.runId === source.runId)?.context ?? [];
    const handoff = sourceContext.find(item => item.metadata?.source === "assistant_mention");
    expect(handoff?.content).toContain("The work addressed to @TestFlight in this message is delegated to that Mate.");
    expect(handoff?.content).toContain("ask the user clarifying questions about it");
    expect(handoff?.content).toContain("wait for Mains to deliver the Mate's report in a later turn");
    const workerContext = driver.calls.createSession.find(request => request.runId === task.workerRunId)?.context ?? [];
    expect(workerContext.some(item => item.metadata?.source === "assistant_mention")).toBe(false);
    await vi.waitFor(async () => {
        const history = await runsService.getHistoryPage({ runId: source.runId });
        expect(history.artifacts.some(item => item.metadata?.source === "assistant_assignment" && item.metadata.assignmentId === task.id)).toBe(true);
    });
    const history = await runsService.getHistoryPage({ runId: source.runId });
    const prompt = history.artifacts.find(a => String(a.kind) === "user-prompt");
    expect(prompt?.metadata?.assistantMentions).toEqual([{ id: assistant.id, name: "TestFlight", token: `@assistant-${assistant.id}` }]);
});

it("dispatches a Mate mention from a Work follow-up only once and returns its report", async () => {
    const assistant = await makeIndependentAssistant("Trip Planner");
    const source = await runsService.executeRun({ accountId: "default", providerId: "codex", spaceId: "codex", mode: "work", goal: "Plan a trip" });
    await settled(source.runId);
    const token = `@assistant-${assistant.id}`;
    const input = { accountId: "default", runId: source.runId, message: `${token} Compare rail routes`, clientUserMessageId: "work-mention",
        additionalContext: [{ kind: "note" as const, metadata: { source: "assistant_mention", assistantId: assistant.id, token, requestId: "selected-assistant" } }] };
    await runsService.continueRun(input);
    await settled(source.runId);
    const handoff = driver.calls.resumeSession.find(request => request.runId === source.runId)?.context
        ?.find(item => item.metadata?.source === "assistant_mention");
    expect(handoff?.content).toContain("The Mate handles the task and asks any necessary clarifying questions in its own chat.");
    await expect(assistantWork.assign({ accountId: "default", toAssistantId: assistant.id, taskKey: "autonomous", title: "Search", prompt: "Search" }, source.runId))
        .rejects.toThrow("active local Code or assistant conversation");
    assistantWork.start();
    await vi.waitFor(() => expect(assistantsRepo.assignments("default")).toHaveLength(1));
    const [task] = assistantsRepo.assignments("default");
    expect(task).toMatchObject({ fromRunId: source.runId, prompt: "@Trip Planner Compare rail routes", execution: { mode: "work" } });
    await settled(task.workerRunId!);
    await assistantWork.report(task.workerRunId!, { assignmentId: task.id, status: "completed", result: "Rail routes compared", evidence: ["Timetable"] });
    await assistantWork.drain();
    await vi.waitFor(() => {
        const report = driver.calls.resumeSession.find(request => request.runId === source.runId && request.message.includes("Rail routes compared"));
        expect(report?.context).toContainEqual(expect.objectContaining({
            kind: "note", content: expect.stringContaining("Omit which chat the Mate used unless the user asks where to find the result."),
        }));
    });
    await settled(source.runId);
    await assistantWork.stop(); assistantWork.start(); await assistantWork.drain();
    expect(assistantsRepo.assignments("default")).toEqual([
        expect.objectContaining({ id: task.id, status: "completed", result: "Rail routes compared" }),
    ]);
    const history = await runsService.getHistoryPage({ runId: source.runId });
    expect(history.artifacts).toContainEqual(expect.objectContaining({ metadata: expect.objectContaining({ source: "assistant_assignment", assignmentId: task.id }) }));
});

it.each(["chat", "mate"] as const)("rejects explicit Mate mentions on new and continued %s conversations", async source => {
    const accountId = "default";
    const target = await makeIndependentAssistant("Trip Planner");
    const assistantId = source === "mate" ? (await makeIndependentAssistant("Researcher")).id : undefined;
    const mode = source === "mate" ? "work" : "chat";
    const origin = createRun(db, { id: `${source}-source`, accountId, providerId: "codex", mode, assistantId, status: "succeeded" });
    const token = `@assistant-${target.id}`;
    const message = `${token} Compare routes`;
    const context = [{ kind: "note" as const, metadata: { source: "assistant_mention", assistantId: target.id, token, requestId: "selection" } }];
    const error = "Call Mates from a standard Code or Work conversation.";
    await expect(runsService.executeRun({ accountId, providerId: "codex", spaceId: "codex", mode, assistantId,
        goal: message, reservedRunId: "rejected-mention", initialContext: context })).rejects.toThrow(error);
    await expect(runsService.continueRun({ runId: origin.id, accountId, message, additionalContext: context })).rejects.toThrow(error);
    expect(await runsService.getRunById("rejected-mention")).toBeNull();
    expect(await runsService.getContextByRun(origin.id)).toEqual([]);
    expect(assistantsRepo.assignments(accountId)).toEqual([]);
});
