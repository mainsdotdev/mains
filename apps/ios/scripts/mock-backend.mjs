// Deterministic protocol fixture. Uses the REAL TypeScript codec and channels;
// never starts an AI provider, opens a real database, or edits a workspace.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { readFile } from 'node:fs/promises';
import { encodeWsMessage, decodeWsMessage, parseProtocolHeader, WS_ANTIGRAVITY_SUBPROTOCOL, WS_PROTOCOL_VERSION } from '../../../packages/contracts/src/ws-protocol.ts';
import { CHANNELS } from '../../../packages/contracts/src/channels.ts';
import { atlasFixture, resetAtlasFixture } from './mock-atlas.mjs';
import { historyWindow, compareHistoryCursors } from '../../../packages/contracts/src/run-history.ts';

// Backend sources live in an explicit CommonJS package. Load this dependency-free
// helper as stripped ESM so the fixture exercises the production projection store.
const queueStoreSource = await readFile(new URL('../../../packages/backend/src/modules/runs/run-queue-projection.ts', import.meta.url), 'utf8');
const { createRunQueueProjectionStore } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(queueStoreSource)));

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { WebSocketServer, WebSocket } = require('ws');
const port = Number(process.env.MAINS_FIXTURE_PORT ?? 18787);
const descriptor = { backendId: 'ios-fixture', name: 'Test Mac', appVersion: '0.1.0', protocolVersion: WS_PROTOCOL_VERSION,
  capabilities: ['runs', 'space', 'workspace', 'assistants'], serverTime: new Date().toISOString() };
const fixtureMate = {
  id: 'fixture-mate', name: 'Fixture Mate', description: 'Checks releases',
  avatar: { shape: 'terminal-amber', color: 'amber' }, teamId: 'release-team',
  providerId: 'codex', model: 'fixture-balanced', needsSetup: false, welcome: null,
  details: { spaceName: 'Release Workspace', effort: 'high', instructions: 'Summarize release risks and link the checks.' },
};
const fixtureMateSkill = { id: 'a'.repeat(64), name: 'Release checks', description: 'Review the release checklist.' };
const fixtureMateTeams = [
  { id: 'release-team', name: 'Release Team' },
  { id: 'planning-team', name: 'Planning Team' },
  { id: 'empty-team', name: 'Empty Team' },
];
const fixtureMates = [
  fixtureMate,
  { ...fixtureMate, id: 'fixture-planner', name: 'Fixture Planner', description: 'Plans trips', teamId: 'planning-team' },
  { ...fixtureMate, id: 'fixture-reviewer', name: 'Fixture Reviewer', description: '', needsSetup: true },
  { ...fixtureMate, id: 'fixture-solo', name: 'Fixture Solo', description: '', teamId: null, details: undefined },
];
const connections = new Set(), receipts = new Map(), observations = [];
const timers = new Set(), replies = new Map();
const pendingDecisions = new Map();
const queueProjections = createRunQueueProjectionStore();
const storedTurns = new Map(), storedDiffs = new Map();
const createdMates = new Map();
const createdMateTeams = new Map();
let editedFixtureMate = null;
const mateAssignments = new Map();
const mateMemory = new Map();
const matePins = new Map();
const fixtureInfoTask = { id: 'fixture-info-task', title: 'Release handoff', status: 'completed', brief: 'Check the changelog.',
  result: 'Changelog checked.', error: null, workerRunId: 'fixture-mate-chat-0', evidence: ['Release checklist'],
  assignee: { id: fixtureMate.id, name: fixtureMate.name, avatar: fixtureMate.avatar, isArchived: false } };
const fixtureClaudeMate = { ...fixtureMate, id: 'fixture-claude-mate', name: 'Claude Reviewer', providerId: 'claude_code' };
const fixtureBlockedTask = { id: 'fixture-blocked-task', title: 'Needs report details', status: 'blocked', brief: 'Review the draft.',
  result: null, error: null, workerRunId: null, evidence: [],
  assignee: { id: fixtureClaudeMate.id, name: fixtureClaudeMate.name, avatar: fixtureClaudeMate.avatar, isArchived: false } };
const fixtureRoutine = { id: 'fixture-info-routine', title: 'Morning release check', prompt: 'Summarize changes.', frequency: 'daily',
  dayOfWeek: null, hour: 9, minute: 30, timezone: 'Europe/Istanbul', workspaceId: null, isActive: false, nextRunAt: null,
  lastRunId: 'fixture-mate-chat-0', lastAssignmentStatus: 'completed', lastError: null, revision: 'fixture-revision' };
let acceptsConnections = true;
let holdSnapshot = 0;
let atlasLibraryDelayMs = 0;
let atlasPageDelayMs = 0;
let chatHistoryDelayMs = 0;
let atlasLibraryEmpty = false;
let mateDetailsDelayMs = 0;
let mateHistoryDelayMs = 0;
let mateDirectoryDelayMs = 0;
let mateRoutinesDelayMs = 0;
let mateArchived = false;
let contextDelayMs = 0, contextInvalidRows = false;
let forkBehavior = null;
let fileDeliveryFixture = false;
const fixtureAntigravityPlan = 'C:/Users/test/.gemini/antigravity-cli/brain/00000000-0000-4000-8000-000000000001/implementation_plan.md';
let pagedHistory = false;
let disjointHistory = false;
let artifacts, runs, nextID, spaces, tools;
const goals = new Map();
let goalControlsFixture = false;
let homeCardRevision = randomUUID();
let homeCardUpdatedAt = new Date().toISOString();
const completedHomeCards = new Set();
let claudeHomeCardSettings, claudeHomeCardRevision;
let claudeOutputStyle, realtimeVoice;
const completedClaudeHomeCards = new Set();
const claudeHomeCardSources = [
  { id: 'plugin-' + 'a'.repeat(32), name: 'Linear' },
  { id: 'plugin-' + 'b'.repeat(32), name: 'GitHub' },
  { id: 'plugin-' + 'c'.repeat(32), name: 'Slack' },
  { id: 'plugin-' + 'd'.repeat(32), name: 'Jira' },
  { id: 'plugin-' + 'e'.repeat(32), name: 'Google Calendar' },
];
const fixtureCardVersion = createHash('sha256').update('fixture-home-card').digest('hex');
function homeCardSnapshot(sources = ['linear', 'gmail']) {
  const cards = {
    linear: [
      { id: 'release', title: 'Release checklist needs review', summary: 'Review the remaining items before the release handoff.', url: 'https://linear.app/team/issue/TEAM-1' },
      { id: 'schedule', title: 'Confirm the sprint dates', summary: 'The next sprint still needs dates.', url: 'https://linear.app/team/issue/TEAM-2' },
    ],
    gmail: [
      { id: 'handoff', title: 'Design handoff is ready', summary: 'The design team shared the handoff notes.', url: 'https://mail.google.com/mail/u/0/#inbox/handoff' },
      { id: 'launch', title: 'Review the launch notes', summary: 'The launch notes are ready for a final pass.', url: 'https://mail.google.com/mail/u/0/#inbox/launch' },
    ],
  };
  return Object.fromEntries(Object.entries(cards).map(([source, entries]) => [source, {
    updatedAt: homeCardUpdatedAt, available: true, cards: sources.includes(source)
      ? entries.filter(card => !completedHomeCards.has(card.id)).map(card => ({ ...card, contentVersion: fixtureCardVersion }))
      : [],
  }]));
}
function claudeHomeCardFeed(revision) {
  if (revision === claudeHomeCardRevision) return { revision };
  const items = [
    { plugin: 'linear', id: 'release', title: 'Claude release checklist', url: 'https://linear.app/team/issue/TEAM-4' },
    { plugin: 'github', id: 'issue', title: 'GitHub follow-up', url: 'https://github.com/mains-app/fixture/issues/1' },
    { plugin: 'slack', id: 'thread', title: 'Follow up on the launch thread', url: 'https://fixture.slack.com/archives/C123/p1796120000000000' },
    { plugin: 'jira', id: 'work-item', title: 'Review the assigned Jira ticket', url: 'https://fixture.atlassian.net/browse/APP-7' },
    { plugin: 'google-calendar', id: 'event', title: 'Prepare for the release meeting', url: 'https://calendar.google.com/calendar/event?eid=fixture' },
  ];
  const pluginSources = Object.fromEntries(claudeHomeCardSources.map(({ id }, index) => {
    const { plugin, ...card } = items[index];
    const cards = claudeHomeCardSettings.enabled && claudeHomeCardSettings.sources.includes(id) &&
      !completedClaudeHomeCards.has(card.id)
      ? [{ ...card, summary: 'Review the next step with Claude.', contentVersion: fixtureCardVersion }]
      : [];
    return [id, { plugin, cards, updatedAt: homeCardUpdatedAt, available: true }];
  }));
  return { revision: claudeHomeCardRevision, enabled: claudeHomeCardSettings.enabled, sourceLimit: 3, snapshot: {}, pluginSources };
}
function setFixtureGoal(runId, goal) {
  goals.set(runId, { ...goal, revision: createHash('sha256').update(randomUUID()).digest('hex') });
  event(CHANNELS.providers.mobileGoalChanged, runId);
}
function reset(longHistory = false, home = false, design = false, workspaceList = false, media = false, paging = false, disjoint = false) {
  resetAtlasFixture();
  for (const timer of timers) clearTimeout(timer);
  timers.clear(); replies.clear(); acceptsConnections = true;
  holdSnapshot = 0; atlasLibraryDelayMs = 0; atlasLibraryEmpty = false;
  atlasPageDelayMs = 0; chatHistoryDelayMs = 0;
  mateDetailsDelayMs = 0; mateHistoryDelayMs = 0; mateDirectoryDelayMs = 0; mateRoutinesDelayMs = 0;
  contextDelayMs = 0; contextInvalidRows = false;
  mateArchived = false;
  forkBehavior = null;
  fileDeliveryFixture = false;
  pagedHistory = paging;
  disjointHistory = disjoint;
  receipts.clear(); pendingDecisions.clear(); storedTurns.clear(); storedDiffs.clear(); observations.length = 0; nextID = 10;
  createdMates.clear(); mateAssignments.clear();
  createdMateTeams.clear(); editedFixtureMate = null;
  mateMemory.clear(); matePins.clear();
  goals.clear();
  goalControlsFixture = false;
  claudeOutputStyle = 'Explanatory'; realtimeVoice = 'marin';
  completedHomeCards.clear(); homeCardRevision = randomUUID(); homeCardUpdatedAt = new Date().toISOString();
  completedClaudeHomeCards.clear(); claudeHomeCardSettings = null; claudeHomeCardRevision = randomUUID();
  descriptor.backendId = 'ios-fixture';
  descriptor.capabilities = ['runs', 'space', 'workspace', 'assistants', 'mobileGoalSummary', 'mobileGoalControls', 'mobileProviderSettings', 'idleConversationFork', 'claudeMessageFork'];
  queueProjections.clear();
  tools = new Map();
  spaces = [{ id: 'fixture-space', name: 'Codex', providerId: 'codex', icon: 'icon:codex', mode: 'chat', model: null, isArchived: false },
    { id: 'fixture-code', name: 'Code', providerId: 'codex', icon: 'icon:codex', mode: 'developer', model: null, isArchived: false }];
  if (home) spaces.push(
    { id: 'fixture-claude', name: 'Claude', providerId: 'claude_code', icon: 'icon:claude', mode: 'developer', model: null, isArchived: false },
    // An older computer can still send a retired Space alongside enabled providers.
    { id: 'fixture-copilot', name: 'Copilot', providerId: 'copilot_cli', icon: 'icon:copilot', mode: 'developer', model: null, isArchived: false },
    { id: 'fixture-cursor', name: 'Cursor', providerId: 'cursor', icon: 'icon:cursor', mode: 'developer', model: null, isArchived: false });
  const date = new Date('2026-11-09T09:00:00Z');
  runs = [{ id: 'fixture-run', accountId: 'fixture-account', providerId: 'codex', mode: 'chat', spaceId: 'fixture-space',
    title: 'Native iOS conversation', status: 'succeeded', model: null, isArchived: false, isReplica: false,
    lastError: null, createdAt: date, updatedAt: date }];
  artifacts = new Map([['fixture-run', [
    { id: 1, runId: 'fixture-run', kind: 'user-prompt', content: 'A conversation from my computer', metadata: { source: 'user' }, createdAt: date },
    { id: 2, runId: 'fixture-run', kind: 'report', content: 'Hello from the computer.', metadata: { streamId: 'initial' }, createdAt: new Date(date.getTime() + 1000) },
  ]]]);
  if (home) {
    for (const mode of ['work', 'chat']) {
      const id = `fixture-${mode}`, at = new Date(Date.now() - 60000);
      runs.push({ ...runs[0], id, providerId: 'claude_code', spaceId: 'fixture-claude', mode,
        title: mode === 'work' ? 'Work planning' : 'Everyday chat', createdAt: at, updatedAt: at });
      artifacts.set(id, []);
    }
  }
  if (longHistory) {
    const items = [];
    for (let index = 0; index < (paging ? 24 : 12); index++) {
      const at = new Date(date.getTime() + index * 2000);
      items.push({ id: index * 2 + 1, runId: 'fixture-run', kind: 'user-prompt', content: `Earlier note ${index + 1}: How should we approach the next iteration?`, metadata: { source: 'user' }, createdAt: at });
      items.push({ id: index * 2 + 2, runId: 'fixture-run', kind: 'report', content: index === 11
        ? 'Let’s build one complete experience at a time.\n\n**Start with the conversation.** Keep the input responsive, make delivery clear, and let people read at their own pace.\n\n```swift\nlet nextStep = "Build, use, refine"\n```\n\nThen bring the same care to the next feature.'
        : 'Keep the scope focused on one useful flow. Design its states together with the behavior, then try it on a real device.\n\nSmall, complete steps are easier to evaluate and keep moving.', metadata: { streamId: `earlier-${index}` }, createdAt: new Date(at.getTime() + 1000) });
    }
    artifacts.set('fixture-run', items); nextID = paging ? 60 : 40;
  }
  if (design) {
    runs[0].title = 'Summarize this article';
    runs[0].mode = 'developer'; runs[0].workspaceId = 'fixture-workspace';
    runs[0].configSnapshot = { conversationSettings: { model: 'fixture-balanced', config: { modelReasoningEffort: 'high', sandboxMode: 'workspace-write', thinkingMode: true } }, apiKey: 'fixture-must-not-cache' };
    const at = delta => new Date(date.getTime() + delta);
    artifacts.set('fixture-run', [
      { id: 1, runId: 'fixture-run', kind: 'user-prompt', content: 'https://engineering.fb.com/2020/05/08/web/facebook-redesign/ şunu bana özetlesene', metadata: { source: 'user' }, createdAt: at(0) },
      { id: 2, runId: 'fixture-run', kind: 'report', content: 'Kaynağı inceleyip temel yaklaşımı çıkarıyorum.', metadata: {}, createdAt: at(1000) },
      { id: 3, runId: 'fixture-run', kind: 'report', content: 'Yazı, Facebook’un **web sitesini React ve Relay üzerine yeniden kurarken hız ve bakım sorunlarını nasıl çözdüğünü** anlatıyor. Yıllar içinde biriken teknoloji, siteyi yavaşlatmış ve karanlık mod gibi özellikleri eklemeyi zorlaştırmış. [Kaynak](https://engineering.fb.com/2020/05/08/web/facebook-redesign/)\n\nTemel yaklaşımları: **Yalnızca gereken kaynakları yükle; ihtiyaç duyulacağını bildiğin kaynakları da mümkün olduğunca erken getirmeye başla.**\n\nBunu dört alanda uygulamışlar:\n\n- **CSS’i küçültmüşler:** Tekrarlanan stil kurallarını paylaşan atomic CSS üretmişler.\n- **JavaScript’i önceliklendirmişler:** Önce sayfanın iskeleti, ardından görünen içeriği tamamlayan kod yükleniyor.\n- **Veriyi daha erken istemişler:** Kod ve veri paralel getiriliyor.\n- **Geçişleri hızlandırmışlar:** Kullanıcının sonraki adımı için gerekli kaynaklar hazırlanıyor.\n\n```swift\nlet nextStep = "Build, use, refine"\n```', metadata: {}, createdAt: at(3000) },
    ]);
    tools.set('fixture-run', [{ id: 1, toolName: 'WebFetch', status: 'done', createdAt: at(2000) }]);
  }
  if (media) {
    const at = delta => new Date(date.getTime() + delta);
    artifacts.set('fixture-run', [
      { id: 1, runId: 'fixture-run', kind: 'user-prompt', content: 'Review these files', metadata: { attachments: [
        { attachmentId: 'b'.repeat(64), name: 'photo.png', type: 'image', mimeType: 'image/png', byteSize: 68 },
        { attachmentId: 'c'.repeat(64), name: 'report.pdf', type: 'document', mimeType: 'application/pdf', byteSize: pdfBytes.length },
      ] }, createdAt: at(0) },
      { id: 2, runId: 'fixture-run', kind: 'report', content: 'Preparing the files.', metadata: {}, createdAt: at(1000) },
      { id: 504, runId: 'fixture-run', kind: 'image', content: null, path: '/fixture/result.png', metadata: { fileName: 'result.png' }, createdAt: at(2000) },
      { id: 505, runId: 'fixture-run', kind: 'document', content: null, path: '/fixture/report.pdf', metadata: { fileName: 'report.pdf', outputSelected: true, byteSize: pdfBytes.length }, createdAt: at(2500) },
      { id: 506, runId: 'fixture-run', kind: 'report', content: 'The image and PDF are ready.', metadata: {}, createdAt: at(4000) },
    ]);
    tools.set('fixture-run', [
      { id: 7, toolName: 'Bash', status: 'error', input: { command: 'npm test' }, output: { type: 'mains/deferred-tool-output', preview: 'Failure preview', chars: 40000 }, error: 'Command failed with exit code 1', createdAt: at(1200), startedAt: at(1200), endedAt: at(1500) },
      { id: 8, toolName: 'Edit', status: 'done', input: { file_path: '/fixture/page.tsx', old_string: 'old', new_string: 'new\nextra' }, output: null, createdAt: at(1600), endedAt: at(1900) },
    ]);
  }
  if (workspaceList) {
    const titles = ['Friendly Greeting', 'Friendly Greeting', 'Improve Homepage Description'];
    const ages = [52 * 60000, 11 * 3600000, 3 * 86400000];
    for (const [index, suffix] of ['first', 'second', 'third'].entries()) {
      const id = `workspace-${suffix}`, at = new Date(Date.now() - ages[index]);
      runs.push({ ...runs[0], id, title: titles[index], spaceId: 'fixture-code', workspaceId: 'fixture-workspace', mode: 'developer',
        ...(suffix === 'second' ? { previousProviderIds: ['claude_code', 'antigravity'] } : {}), createdAt: at, updatedAt: at });
      artifacts.set(id, [
        { id: 1, runId: id, kind: 'user-prompt', content: 'Hello', metadata: { source: 'user' }, createdAt: at },
        { id: 2, runId: id, kind: 'report', content: 'Hello from this workspace.', metadata: {}, createdAt: new Date(at.getTime() + 1) },
      ]);
    }
    for (let index = 0; index < 16; index++) {
      const id = `workspace-earlier-${index}`, at = new Date(Date.now() - (index + 4) * 86400000);
      runs.push({ ...runs[0], id, title: `Earlier task ${index + 1}`, spaceId: 'fixture-code', workspaceId: 'fixture-workspace', mode: 'developer', createdAt: at, updatedAt: at });
      artifacts.set(id, []);
    }
  }
}
reset();
const workspaces = [{ id: 'fixture-workspace', name: 'mains', projectId: 'fixture-project', rootPath: '/fixture/mains', status: 'in_progress', updatedAt: new Date(), isArchived: false, isReplica: false },
  { id: 'fixture-docs', name: 'docs', projectId: 'fixture-project', rootPath: '/fixture/docs', status: 'todo', updatedAt: new Date(Date.now() - 60000), isArchived: false, isReplica: false }];
const collections = [{ id: 'fixture-kitchen', name: 'Kitchen Notes', icon: 'icon:heart|amber', isArchived: false },
  { id: 'fixture-life', name: 'Life', icon: 'icon:heart|red', isArchived: false },
  { id: 'fixture-trips', name: 'Trips & Things', icon: 'icon:globe|green', isArchived: false }];
const modelList = [{ id: 'fixture-balanced', displayName: 'Balanced', description: 'For everyday tasks', isDefault: true, supportedEffortLevels: ['low', 'medium', 'high'], supportsFastMode: true },
  { id: 'fixture-thinking', displayName: 'Thinking toggle', supportedEffortLevels: [] },
  { id: 'fixture-single', displayName: 'Single effort', supportedEffortLevels: ['high'] },
  { id: 'fixture-deep', displayName: 'Deep Thinker', description: 'For complex problems', supportedEffortLevels: ['medium', 'high', 'xhigh'] }];
const outputBytes = Buffer.from('# Article summary\n\n' + 'A useful note from the conversation.\n'.repeat(4200));
const outputVersion = 'a'.repeat(64);
const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZl0AAAAASUVORK5CYII=';
// A valid, synthetic PDF with padding comments, large enough to cross a chunk.
function fixturePDF() {
  let source = '%PDF-1.4\n';
  const offsets = [0];
  const stream = 'BT /F1 18 Tf 30 100 Td (Mains native PDF fixture) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 180] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(source)); source += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(source);
  source += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source + '% harmless fixture padding\n'.repeat(6000));
}
const pdfBytes = fixturePDF();
function fixtureFile(id) {
  const file = { 701: ['archive.zip', 'application/zip', 'unsupported', 100 * 1024 * 1024],
    702: ['large.txt', 'text/plain', 'text', 3 * 1024 * 1024], 703: ['report.pdf', 'application/pdf', 'native', pdfBytes.length] }[id];
  if (!file) throw new Error('Unknown fixture output');
  return { artifactId: id, runId: 'fixture-run', name: file[0], mimeType: file[1], previewType: file[2], byteSize: file[3], version: outputVersion, modifiedAt: 0 };
}
function fixtureChunk(id, input) {
  const file = fixtureFile(id), start = input.offset;
  if (input.runId !== file.runId || input.version !== file.version || !Number.isSafeInteger(start) || start < 0 || start >= file.byteSize) throw new Error('Invalid fixture chunk');
  const end = Math.min(file.byteSize, start + 128 * 1024);
  const bytes = id === 703 ? pdfBytes.subarray(start, end) : Buffer.alloc(end - start, id === 701 ? 0 : 120);
  if (id === 701 && start === 0) bytes.set([80, 75, 3, 4]);
  return { base64: bytes.toString('base64'), offset: start, nextOffset: end < file.byteSize ? end : null, byteSize: file.byteSize, version: file.version };
}
function send(socket, message) { if (socket.readyState === WebSocket.OPEN) socket.send(encodeWsMessage(message)); }
function broadcast(channel, payload) { for (const socket of connections) send(socket, { kind: 'event', channel, payload }); }
function event(channel, runId, extra = {}) { broadcast(channel, { runId, ts: Date.now(), ...extra }); }
function later(delay, callback) {
  const timer = setTimeout(() => { timers.delete(timer); callback(); }, delay);
  timers.add(timer);
}
function startReply(runId, message, commandId, input = {}) {
  const date = new Date();
  const streamId = `reply-${commandId}`;
  const reply = { streamId, content: '', stopped: false };
  replies.set(runId, reply);
  const mentions = (input.initialContext ?? input.additionalContext ?? []).filter(item => item.metadata?.source === 'assistant_mention')
    .map(({ metadata }) => ({ id: metadata.assistantId, name: metadata.name, token: metadata.token }));
  // Exercise a whole-second computer clock behind the phone's optimistic timestamp.
  const promptDate = mentions.length ? new Date(Math.floor(date.getTime() / 1000) * 1000 - 1000) : date;
  artifacts.get(runId).push({ id: nextID++, runId, kind: 'user-prompt', content: message,
    metadata: { source: 'user', clientUserMessageId: input.clientUserMessageId, skills: input.contextSkills,
      assistantMentions: mentions.length ? mentions : undefined, clientPromptId: input.clientPromptId,
      attachments: input.attachments?.map(({ name, type, mimeType }) => ({ name, type, mimeType })) }, createdAt: promptDate });
  const run = runs.find(run => run.id === runId);
  const goalMode = run.providerId === 'codex' && input.conversationSettings?.config?.goalMode === true;
  if (goalMode) later(850, () => {
    if (replies.get(runId) !== reply || reply.stopped) return;
    const usage = goalControlsFixture ? {} : { tokensUsed: 26438, timeUsedSeconds: 14 };
    setFixtureGoal(runId, { objective: message, status: 'active', ...usage });
  });
  run.status = 'running'; run.updatedAt = date;
  event(CHANNELS.runs.statusChanged, runId, { status: 'running' });
  event(CHANNELS.runs.eventPersisted, runId);
  const firstChunk = run.assistantId && message === 'Take your time' ? 6500 : 350;
  for (const [delay, content] of [[firstChunk, 'Streaming a native reply…'], [firstChunk + 850, 'Streaming a native reply… almost there.']]) {
    later(delay, () => {
      if (replies.get(runId) !== reply || reply.stopped) return;
      reply.content = content;
      event(CHANNELS.runs.ephemeralEvent, runId, { event: { type: 'artifact', kind: 'report', content, streamId,
        metadata: { source: 'agent_message_streaming', streaming: true } } });
    });
  }
  later(message === 'Take your time' ? 30000 : goalMode ? (goalControlsFixture ? 60000 : 6500) : 2400, () => {
    if (replies.get(runId) !== reply || reply.stopped) return;
    const mate = mentions.length ? fixtureMates.find(value => value.id === mentions[0].id) : null;
    if (mate) {
      const assignmentId = `assignment-${nextID++}`, workerRunId = `worker-${nextID++}`;
      const result = 'Fixture Mate reviewed the workspace.';
      mateAssignments.set(assignmentId, { runId, assignment: { id: assignmentId, title: 'Mate request', status: 'completed', result, workerRunId } });
      runs.push({ ...run, id: workerRunId, title: 'Mate workspace review', assistantId: mate.id, status: 'succeeded' });
      artifacts.set(workerRunId, [{ id: nextID++, runId: workerRunId, kind: 'report', content: 'Mate chat opened.', createdAt: new Date() }]);
      artifacts.get(runId).push({ id: nextID++, runId, kind: 'report', content: 'Mate request',
        metadata: { source: 'assistant_assignment', assignmentId }, createdAt: promptDate });
    }
    artifacts.get(runId).push({ id: nextID++, runId, kind: 'report', content: 'Native reply delivered.', metadata: { streamId }, createdAt: new Date() });
    run.status = 'succeeded'; run.updatedAt = new Date();
    if (goalMode && goals.has(runId)) {
      setFixtureGoal(runId, { ...goals.get(runId), status: 'complete', tokensUsed: 28000, timeUsedSeconds: 20 });
    }
    event(CHANNELS.runs.statusChanged, runId, { status: 'succeeded' });
    event(CHANNELS.runs.eventPersisted, runId);
    // A late native callback must never revive an acknowledged stream.
    later(200, () => event(CHANNELS.runs.ephemeralEvent, runId, { event: { type: 'artifact', kind: 'report', content: 'STALE DELTA', streamId,
      metadata: { source: 'agent_message_streaming', streaming: true } } }));
  });
}
const server = http.createServer(async (request, response) => {
  const parts = []; for await (const part of request) parts.push(part);
  response.setHeader('Content-Type', 'application/json');
  if (request.url === '/observations') { response.end(JSON.stringify(observations)); return; }
  if (request.method === 'POST' && request.url === '/test/mate-activity') {
    const { phase } = JSON.parse(Buffer.concat(parts).toString());
    const workingID = 'fixture-mate-working', waitingID = 'fixture-mate-waiting';
    const requestId = 'fixture-mate-decision', now = Date.now();
    if (phase === 'start') {
      for (const [id, assistantId] of [[workingID, fixtureMate.id], [waitingID, 'fixture-planner']]) {
        const at = new Date(now);
        runs.push({ ...runs[0], id, assistantId, title: 'Mate activity', mode: 'work', status: 'running', createdAt: at, updatedAt: at });
        event(CHANNELS.runs.statusChanged, id, { status: 'running' });
      }
      const pending = { requestId, runId: waitingID, kind: 'ask_user', timestamp: now, expiresAt: now + 300000 };
      pendingDecisions.set(requestId, pending);
      event(CHANNELS.runs.toolApprovalRequest, waitingID, pending);
    } else if (phase === 'finish') {
      pendingDecisions.delete(requestId);
      event(CHANNELS.runs.toolApprovalResolved, waitingID, { requestId });
      for (const id of [workingID, waitingID]) {
        runs.find(run => run.id === id).status = 'succeeded';
        event(CHANNELS.runs.statusChanged, id, { status: 'succeeded' });
      }
    }
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/inbox') {
    const { older = false, autoModeUnchecked = false } = JSON.parse(Buffer.concat(parts).toString() || '{}');
    const original = runs[0], now = Date.now();
    for (const [id, title, status, providerId, age] of [
      ['inbox-waiting', 'Review deployment request', 'running', autoModeUnchecked ? 'claude_code' : 'codex', older ? 90 * 86400000 : 60000],
      ['inbox-running', 'Run the test suite', 'running', 'claude_code', older ? 90 * 86400000 : 120000],
      ['inbox-failed', 'Fix the failing build', 'failed', 'codex', 180000],
      ['inbox-finished', 'Prepare release notes', 'succeeded', 'claude_code', 240000],
    ]) {
      const at = new Date(now - age);
      runs.push({ ...original, id, title, status, providerId, createdAt: at, updatedAt: at });
      artifacts.set(id, []);
    }
    if (older) for (let index = 0; index < 105; index++) {
      const id = `inbox-recent-${index}`, at = new Date(now - 300000 - index * 1000);
      runs.push({ ...original, id, title: `Recent work ${index}`, createdAt: at, updatedAt: at }); artifacts.set(id, []);
    }
    const pending = { requestId: 'inbox-decision', approvalToken: 'inbox-incarnation', runId: 'inbox-waiting', kind: 'tool_approval',
      toolName: 'Bash', question: 'Run the deployment checks?', toolInput: { command: 'npm test', cwd: '/fixture/mains' },
      timestamp: now, expiresAt: now + 300000 };
    if (autoModeUnchecked) Object.assign(pending, {
      autoModeUnchecked: true, defaultToNo: true, suppressAlwaysAllowRule: true, header: 'Bash',
      question: 'Auto mode couldn’t check this action. Allow it once?',
    });
    pendingDecisions.set(pending.requestId, pending);
    event(CHANNELS.runs.toolApprovalRequest, pending.runId, pending);
    event(CHANNELS.runs.statusChanged, 'inbox-running', { status: 'running' });
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/search-data') {
    const original = runs[0];
    for (let index = 0; index < 140; index++) {
      const id = `old-search-${String(index).padStart(3, '0')}`, at = new Date(1577836800000 + index * 1000);
      runs.push({ ...original, id, title: `Telescope notes ${index}`, createdAt: at, updatedAt: at });
      const history = [];
      for (let turn = 0; turn < (index === 0 ? 150 : 1); turn++) {
        history.push({ id: 10000 + index * 1000 + turn * 2, runId: id, kind: 'user-prompt', content: `Question ${turn}`, metadata: {}, createdAt: new Date(at.getTime() + turn * 2) },
          { id: 10001 + index * 1000 + turn * 2, runId: id, kind: 'report', content: index === 0 && turn === 0 ? 'Deepneedle observation from the oldest message.' : `Telescope answer ${turn}`, metadata: {}, createdAt: new Date(at.getTime() + turn * 2 + 1) });
      }
      artifacts.set(id, history);
    }
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/files') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    fileDeliveryFixture = true;
    const run = runs.find(run => run.id === 'fixture-run');
    run.mode = body.mode === 'developer' ? 'developer' : 'chat';
    run.providerId = body.providerId === 'antigravity' ? 'antigravity' : 'codex';
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/fork') {
    const body = JSON.parse(Buffer.concat(parts).toString());
    forkBehavior = ['disconnect', 'unknown', 'refuse'].includes(body.behavior) ? body.behavior : null;
    if (body.behavior === 'two-replies') {
      const runId = 'fixture-run', at = seconds => new Date(1780000000000 + seconds * 1000);
      const claude = runs.find(run => run.id === runId)?.providerId === 'claude_code';
      const turns = [1, 2].map(id => ({ id, turnIndex: id - 1, runId, status: 'completed',
        startedAt: at(2 * id), endedAt: at(2 * id + 1), metadata: claude ? {} : { providerTurnId: 'native-' + id } }));
      storedTurns.set(runId, turns);
      artifacts.set(runId, turns.flatMap(({ id, startedAt, endedAt }) => [
        { id: nextID++, runId, kind: 'user-prompt', content: 'Question ' + id, createdAt: startedAt, metadata: { source: 'user', turnId: id } },
        { id: nextID++, runId, kind: 'report', content: 'Answer ' + id, createdAt: endedAt, metadata: claude
          ? { source: 'assistant.message', providerMessageId: 'message-' + id, messagePhase: 'final_answer', turnId: id }
          : { source: 'agent_message', turnId: id } },
      ]));
      response.end(JSON.stringify({ firstReplyId: artifacts.get(runId)[1].id })); return;
    }
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/long-activity') {
    const start = new Date('2026-10-01T00:00:00Z').getTime();
    const rows = Array.from({ length: 45 }, (_, index) => [
      { id: 20000 + index * 2, runId: 'fixture-run', kind: 'user-prompt', content: `Visible prompt ${index}`, metadata: {}, createdAt: new Date(start + index * 10000) },
      { id: 20001 + index * 2, runId: 'fixture-run', kind: 'report', content: `Visible answer ${index}`, metadata: {}, createdAt: new Date(start + index * 10000 + 1000) },
    ]).flat();
    artifacts.set('fixture-run', rows);
    tools.set('fixture-run', Array.from({ length: 451 }, (_, index) => ({
      id: 30000 + index, toolName: index === 0 ? 'Agent' : 'Bash', status: 'done',
      createdAt: new Date(start + 450000 + index), parentToolCallId: index === 0 ? null : '30000',
      input: index === 0 ? { description: 'Tests', prompt: 'Verify the change' } : { command: `echo ${index}` },
      output: { stdout: `Child output ${index}` }, metadata: {},
    })));
    response.writeHead(200); response.end('{}'); return;
  }
  // Simulate the desktop owner publishing through IPC; paired phones may only read this projection.
  if (request.method === 'POST' && request.url === '/test/queue') {
    const body = JSON.parse(Buffer.concat(parts).toString());
    if (queueProjections.publish(body)) event(CHANNELS.runs.queueChanged, body.runId);
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/append-history') {
    const at = new Date();
    artifacts.get('fixture-run').push(
      { id: nextID++, runId: 'fixture-run', kind: 'user-prompt', content: 'A new message while reading', metadata: { source: 'user' }, createdAt: at },
      { id: nextID++, runId: 'fixture-run', kind: 'report', content: 'The latest response arrived.', metadata: {}, createdAt: new Date(at.getTime() + 1) });
    event(CHANNELS.runs.eventPersisted, 'fixture-run');
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/turn-changes') {
    const run = runs.find(value => value.id === 'fixture-run');
    run.mode = 'developer';
    storedTurns.set(run.id, [{ id: 91, runId: run.id, turnIndex: 0, status: 'completed', model: null,
      startedAt: run.createdAt, createdAt: run.createdAt, endedAt: artifacts.get(run.id).at(-1).createdAt,
      changes: { id: 'fixture-change-91', files: [{ path: 'src/café.swift', oldPath: undefined, status: 'modified', additions: 2, deletions: 1, binary: false }],
        fileCount: 5, additions: 2, deletions: 1, truncated: true, undoneAt: new Date() } }]);
    storedDiffs.set(`${run.id}:91`, 'diff --git a/src/café.swift b/src/café.swift\n@@ -1 +1,2 @@\n-old\n+café 👋\n+new é\n');
    event(CHANNELS.runs.diffUpdated, run.id);
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/decisions') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (body.questions) {
      artifacts.get('fixture-run').push({ id: nextID++, runId: 'fixture-run', kind: 'report', content: 'Choose the next step.', createdAt: new Date(),
        metadata: { source: 'codex_async_questions', questions: [{ title: 'What next?', options: ['Review', 'Plan'] }] } });
      event(CHANNELS.runs.eventPersisted, 'fixture-run');
    } else {
      const value = { requestId: 'fixture-decision', approvalToken: 'fixture-incarnation', runId: 'fixture-run', kind: 'ask_user',
        toolName: 'AskUserQuestion', header: 'Fixture question', question: 'Choose an approach', options: [{ label: 'Review', description: undefined }],
        isOther: true, isSecret: true, toolInput: { message: 'pending-input-must-not-cache' }, timestamp: Date.now(), expiresAt: Date.now() + 300000 };
      pendingDecisions.set(value.requestId, value); event(CHANNELS.runs.toolApprovalRequest, 'fixture-run', value);
    }
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/context') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    contextDelayMs = Math.min(15000, Math.max(0, Number(body.delayMs ?? 0)));
    contextInvalidRows = body.invalidRows === true;
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/hold-snapshot') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    holdSnapshot = Math.min(15000, Math.max(0, Number(body.durationMs ?? 700)));
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/delay-atlas-library') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    atlasLibraryDelayMs = Math.min(15000, Math.max(0, Number(body.durationMs ?? 0)));
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/delay-content') {
    const { historyMs = 0, libraryMs = 0, pageMs = 0 } = JSON.parse(Buffer.concat(parts).toString() || '{}');
    chatHistoryDelayMs = Math.min(15000, Math.max(0, Number(historyMs)));
    atlasLibraryDelayMs = Math.min(15000, Math.max(0, Number(libraryMs)));
    atlasPageDelayMs = Math.min(15000, Math.max(0, Number(pageMs)));
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/empty-atlas-library') {
    atlasLibraryEmpty = true;
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/hold-mate-details') {
    const body = JSON.parse(Buffer.concat(parts).toString() || '{}');
    mateDetailsDelayMs = Math.min(15000, Math.max(0, Number(body.durationMs ?? 5000)));
    mateHistoryDelayMs = Math.min(15000, Math.max(0, Number(body.historyMs ?? 0)));
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/hold-mate-loads') {
    const { directoryMs = 0, routinesMs = 0 } = JSON.parse(Buffer.concat(parts).toString() || '{}');
    mateDirectoryDelayMs = Math.min(15000, Math.max(0, Number(directoryMs)));
    mateRoutinesDelayMs = Math.min(15000, Math.max(0, Number(routinesMs)));
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/test/offline') {
    const { durationMs = 3000 } = JSON.parse(Buffer.concat(parts).toString() || '{}');
    acceptsConnections = false;
    for (const socket of connections) socket.terminate();
    later(Math.min(60000, Math.max(0, durationMs)), () => { acceptsConnections = true; });
    response.end('{}'); return;
  }
  if (request.method === 'POST' && request.url === '/pair') {
    const body = JSON.parse(Buffer.concat(parts).toString());
    if (!['ios-test', 'ios-test-claude-fork', 'ios-test-antigravity', 'ios-test-chat', 'ios-test-home', 'ios-test-home-cards', 'ios-test-claude-home-cards', 'ios-test-design', 'ios-test-workspace', 'ios-test-media', 'ios-test-paging', 'ios-test-paging-disjoint', 'ios-test-archived-mate', 'ios-test-restore-mate', 'ios-test-mate-info', 'ios-test-mate-consent', 'ios-test-mate-team', 'ios-test-mate-request', 'ios-test-mate-scroll', 'ios-test-mate-voice', 'ios-test-mate-pinning', 'ios-test-mate-skills', 'ios-test-reply-interrupted', 'ios-test-goal-controls', 'ios-test-live-spacing', 'ios-test-empty-conversation', 'ios-test-large-sync'].includes(body.code) || body.platform !== 'ios' || !body.deviceName) {
      response.writeHead(403); response.end(JSON.stringify({ error: 'Invalid pairing code' })); return;
    }
    const paging = body.code.startsWith('ios-test-paging');
    reset(body.code === 'ios-test-chat' || paging, ['ios-test-home', 'ios-test-home-cards', 'ios-test-claude-home-cards'].includes(body.code), body.code === 'ios-test-design', body.code === 'ios-test-workspace', body.code === 'ios-test-media', paging, body.code === 'ios-test-paging-disjoint');
    goalControlsFixture = body.code === 'ios-test-goal-controls';
    if (body.code === 'ios-test-claude-fork') {
      Object.assign(spaces[0], { name: 'Claude', providerId: 'claude_code', icon: 'icon:claude' });
      runs[0].providerId = 'claude_code';
    }
    if (body.code === 'ios-test-antigravity') {
      spaces.push({ id: 'antigravity', name: 'Antigravity', providerId: 'antigravity', mode: 'developer', icon: 'icon:gemini', sortOrder: 5 });
    }
    if (body.code === 'ios-test-home-cards') descriptor.capabilities.push('mobileHomeCards', 'managedHomeCardFeed');
    if (body.code === 'ios-test-claude-home-cards') {
      descriptor.capabilities.push('mobileHomeCards', 'managedHomeCardFeed', 'managedClaudeHomeCards');
      claudeHomeCardSettings = { enabled: true, sources: claudeHomeCardSources.slice(2).map(({ id }) => id), model: 'fixture-balanced',
        language: 'en', timeZone: 'Europe/Istanbul', revision: randomUUID() };
    }
    if (body.code === 'ios-test-empty-conversation') artifacts.set(runs[0].id, []);
    if (body.code === 'ios-test-large-sync') {
      const run = runs[0], report = 'x'.repeat(5_000);
      runs.push(...Array.from({ length: 99 }, (_, index) => {
        const at = new Date(run.updatedAt.getTime() - index - 1);
        return { ...run, id: `large-sync-${index}`, title: `Chat ${index} ${'a'.repeat(8_000)}`, createdAt: at, updatedAt: at };
      }));
      artifacts.set(run.id, Array.from({ length: 400 }, (_, index) => ({
        id: index + 1, runId: run.id, kind: index === 0 ? 'user-prompt' : 'report',
        content: index === 0 ? 'Large sync prompt' : index === 399 ? 'Last large sync report' : report,
        createdAt: new Date(run.createdAt.getTime() + index),
      })));
    }
    if (body.code === 'ios-test-reply-interrupted') {
      runs[0].status = 'failed';
      runs[0].lastError = 'The provider stopped responding before it could finish the reply. You can send a follow-up to continue.';
    }
    if (body.code === 'ios-test-live-spacing') {
      const run = runs[0];
      const at = delta => new Date(run.createdAt.getTime() + delta);
      run.status = 'running';
      artifacts.get(run.id).push(
        { id: 3, runId: run.id, kind: 'report', content: 'Reviewing the layout.', createdAt: at(2000) },
        { id: 4, runId: run.id, kind: 'report', content: 'The files are ready.', createdAt: at(5000) },
      );
      tools.set(run.id, [
        { id: 7, toolName: 'Read', status: 'done', input: { file_path: 'index.html' }, createdAt: at(3000) },
        { id: 8, toolName: 'Glob', status: 'done', input: { pattern: '*.css' }, createdAt: at(4000) },
      ]);
    }
    if (['ios-test-mate-info', 'ios-test-mate-consent', 'ios-test-restore-mate', 'ios-test-mate-team', 'ios-test-mate-request', 'ios-test-mate-scroll'].includes(body.code)) descriptor.capabilities.push('mateInfo', 'mateModelEditing');
    if (body.code === 'ios-test-mate-skills') descriptor.capabilities.push('mateInfo', 'mateRuntimeSettings');
    if (body.code === 'ios-test-mate-pinning') {
      descriptor.capabilities.push('mateInfo', 'matePinning');
      matePins.set('fixture-planner', new Date('2026-11-09T09:00:00Z'));
      matePins.set('fixture-reviewer', new Date('2026-11-09T08:00:00Z'));
      matePins.set('fixture-solo', new Date('2026-11-09T07:00:00Z'));
    }
    if (body.code === 'ios-test-mate-scroll') descriptor.backendId = 'ios-fixture-mate-scroll';
    if (body.code === 'ios-test-mate-team') descriptor.capabilities.push('mateTeamCreation');
    if (body.code === 'ios-test-mate-consent') descriptor.backendId = `ios-fixture-mate-consent-${randomUUID()}`;
    if (body.code === 'ios-test-mate-voice') {
      descriptor.backendId = `ios-fixture-mate-voice-${randomUUID()}`;
      descriptor.capabilities.push('mateRealtimeConversation');
    }
    if (body.code === 'ios-test-mate-info') {
      descriptor.capabilities.push('mobileRoutineCalendar');
      const source = runs[0], id = 'fixture-retired-mate-chat';
      runs.push({ ...source, id, mode: 'work', title: 'Archived release check', assistantId: 'fixture-retired-mate' });
      artifacts.set(id, [{ id: nextID++, runId: id, kind: 'report', content: 'Archived release checklist.', createdAt: source.createdAt }]);
    }
    if (body.code === 'ios-test-mate-request') {
      descriptor.backendId = `ios-fixture-mate-request-${randomUUID()}`;
      const source = runs[0], id = 'fixture-linked-mate-request', workerRunId = 'fixture-linked-mate-chat', at = new Date();
      const assignment = { ...fixtureInfoTask, id, title: 'Mate request', status: 'blocked', brief: 'Check the release notes first.',
        result: 'Waiting for a release decision.', workerRunId };
      mateAssignments.set(id, { runId: source.id, assignment });
      runs.push({ ...source, id: workerRunId, mode: 'work', title: 'Release decision', assistantId: fixtureMate.id });
      artifacts.set(workerRunId, [{ id: nextID++, runId: workerRunId, kind: 'report', content: 'I found two release options.', createdAt: at }]);
      artifacts.get(source.id).push({ id: nextID++, runId: source.id, kind: 'report', content: 'Mate request',
        metadata: { source: 'assistant_assignment', assignmentId: id }, createdAt: at });
    }
    if (body.code === 'ios-test-archived-mate' || body.code === 'ios-test-restore-mate') {
      mateArchived = true;
      const source = runs[0], workerRunId = 'fixture-old-mate-chat', id = 'fixture-old-mate-request', at = new Date();
      const { id: mateId, name, avatar } = fixtureMate;
      mateAssignments.set(id, { runId: source.id, assignment: {
        id, title: 'Mate request', status: 'completed', result: 'Historical release report.', workerRunId,
        assignee: { id: mateId, name, avatar, isArchived: true },
      } });
      runs.push({ ...source, id: workerRunId, mode: 'work', title: 'Release history', assistantId: mateId });
      artifacts.set(workerRunId, [{ id: nextID++, runId: workerRunId, kind: 'report', content: 'Historical Mate reply.', createdAt: at }]);
      artifacts.get(source.id).push({ id: nextID++, runId: source.id, kind: 'report', content: 'Mate request',
        metadata: { source: 'assistant_assignment', assignmentId: id }, createdAt: at });
    }
    response.end(JSON.stringify({ deviceId: 'fixture-phone', deviceToken: 'fixture-device-token', backend: descriptor })); return;
  }
  response.writeHead(404); response.end('{}');
});
const wss = new WebSocketServer({ noServer: true, handleProtocols: offered => offered.has('mains.v1') ? 'mains.v1' : false });
server.on('upgrade', (request, socket, head) => {
  if (!acceptsConnections) { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); return; }
  const offered = request.headers['sec-websocket-protocol'] ?? '';
  if (!offered.split(',').map(s => s.trim()).includes('mains.token.fixture-device-token')) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return;
  }
  wss.handleUpgrade(request, socket, head, ws => wss.emit('connection', ws, request));
});
wss.on('connection', (socket, request) => {
  const supportsAntigravity = parseProtocolHeader(request.headers['sec-websocket-protocol']).includes(WS_ANTIGRAVITY_SUBPROTOCOL);
  connections.add(socket);
  socket.on('close', () => connections.delete(socket));
  socket.on('message', data => {
    const message = decodeWsMessage(data.toString());
    const { id, channel, args, commandId } = message;
    observations.push({ channel, args, commandId });
    let result;
    try {
      if (receipts.has(commandId)) { send(socket, { kind: 'response', id, result: receipts.get(commandId) }); return; }
      switch (channel) {
        case CHANNELS.search.conversations: {
          const input = args[0], query = input.query.trim().toLowerCase();
          if (input.accountId !== 'fixture-account') throw new Error('Invalid search account');
          const matches = runs.filter(run => !run.isArchived).flatMap(run => {
            const message = artifacts.get(run.id)?.find(row => ['user-prompt', 'report', 'result'].includes(row.kind) && row.content?.toLowerCase().includes(query));
            const titleMatch = run.title?.toLowerCase().includes(query);
            if (!titleMatch && !message) return [];
            const rank = titleMatch ? 2 : 4, createdAt = run.createdAt.getTime(), cursor = input.cursor;
            if (cursor && !(rank > cursor.rank || rank === cursor.rank && (createdAt < cursor.createdAt || createdAt === cursor.createdAt && run.id > cursor.runId))) return [];
            return [{ rank, createdAt, hit: { runId: run.id, title: run.title, providerId: run.providerId, mode: run.mode,
              context: workspaces.find(workspace => workspace.id === run.workspaceId)?.name ?? collections.find(collection => collection.id === run.collectionId)?.name ?? null,
              updatedAt: run.updatedAt.getTime(), snippet: message?.content.slice(0, 400) ?? null,
              messageCursor: message ? { timestamp: message.createdAt.getTime(), source: 'artifact', id: message.id } : null } }];
          }).sort((a, b) => a.rank - b.rank || b.createdAt - a.createdAt || a.hit.runId.localeCompare(b.hit.runId));
          const page = matches.slice(0, 25), last = page.at(-1);
          result = { items: page.map(row => row.hit), nextCursor: matches.length > page.length && last ? { rank: last.rank, createdAt: last.createdAt, runId: last.hit.runId } : null }; break;
        }
        case CHANNELS.runs.readTextFile: {
          const input = args[0], run = runs.find(run => run.id === input.runId);
          if (!fileDeliveryFixture || !run) throw new Error('Markdown file unavailable');
          if (run.mode === 'developer' && run.providerId === 'antigravity' && input.filePath === fixtureAntigravityPlan) {
            result = { fileName: 'implementation_plan.md', relativePath: 'implementation_plan.md', content: '# Implementation plan' };
            break;
          }
          if (run.mode === 'developer' || input.filePath !== 'docs/notes.md') throw new Error('Markdown file unavailable');
          result = { fileName: 'notes.md', relativePath: 'docs/notes.md', content: '# Notes\n\nA run-local file with $x^2$ and [a PDF](report.pdf).' }; break;
        }
        case CHANNELS.backend.describe:
          result = descriptor.capabilities.includes('managedHomeCardFeed') ? { ...descriptor, homeCardRevision } : descriptor;
          break;
        case CHANNELS.backend.mobileHomeCards:
          result = descriptor.capabilities.includes('mobileHomeCards') && args[0]?.enabled !== false ? homeCardSnapshot(args[0]?.sources) : {};
          break;
        case CHANNELS.backend.homeCardFeed:
          result = args[1] === 'claude_code' && claudeHomeCardSettings ? claudeHomeCardFeed(args[0])
            : args[0] === homeCardRevision ? { revision: homeCardRevision }
            : { revision: homeCardRevision, sourceLimit: 2, snapshot: homeCardSnapshot() };
          break;
        case CHANNELS.backend.getHomeCardSettings:
          if (args[0] !== 'claude_code' || !claudeHomeCardSettings) throw new Error('Claude Home Cards unavailable');
          result = claudeHomeCardSettings;
          break;
        case CHANNELS.backend.listHomeCardSources:
          result = args[0] === 'claude_code' && claudeHomeCardSettings ? claudeHomeCardSources : [];
          break;
        case CHANNELS.backend.setHomeCardSettings: {
          const [settings, provider] = args;
          if (!commandId || provider !== 'claude_code' || !claudeHomeCardSettings ||
              settings?.revision !== claudeHomeCardSettings.revision) throw new Error('Invalid Claude Home Cards settings');
          claudeHomeCardSettings = { ...claudeHomeCardSettings, ...settings, revision: randomUUID() };
          claudeHomeCardRevision = randomUUID();
          result = claudeHomeCardSettings;
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.backend.claudeHomeCardsChanged, { settingsRevision: claudeHomeCardSettings.revision });
          break;
        }
        case CHANNELS.backend.setHomeCardDone: {
          const [change, provider] = args;
          if (!commandId || typeof change?.done !== 'boolean' || change.contentVersion !== fixtureCardVersion) throw new Error('Invalid Home Card');
          const completed = provider === 'claude_code' ? completedClaudeHomeCards : completedHomeCards;
          if (change.done) completed.add(change.id); else completed.delete(change.id);
          if (provider === 'claude_code') claudeHomeCardRevision = randomUUID(); else homeCardRevision = randomUUID();
          result = { done: change.done };
          receipts.set(commandId, { success: true, data: result });
          broadcast(provider === 'claude_code' ? CHANNELS.backend.claudeHomeCardsChanged : CHANNELS.backend.homeCardsChanged, {});
          break;
        }
        case CHANNELS.backend.homeCardDoneStatus:
          result = { done: (args[1] === 'claude_code' ? completedClaudeHomeCards : completedHomeCards).has(args[0]?.id) };
          break;
        case CHANNELS.providers.getMobileGoalSummary: result = goals.get(args[0]) ?? null; break;
        case CHANNELS.providers.changeMobileGoal: {
          const [runId, change] = args, current = goals.get(runId);
          if (!commandId || !current || change?.expectedRevision !== current.revision) throw new Error('This goal changed elsewhere.');
          if (change.action === 'edit' && current.status !== 'complete' && change.objective?.trim()) {
            setFixtureGoal(runId, { ...current, objective: change.objective });
          } else if (change.action === 'pause' && current.status === 'active') {
            setFixtureGoal(runId, { ...current, status: 'paused' });
          } else if (change.action === 'resume' && current.status === 'paused') {
            setFixtureGoal(runId, { ...current, status: 'active' });
          } else if (change.action === 'clear') {
            goals.delete(runId);
            event(CHANNELS.providers.mobileGoalChanged, runId);
          } else throw new Error('Invalid goal change.');
          result = { applied: true };
          receipts.set(commandId, { success: true, data: result });
          if (goalControlsFixture && change.action === 'pause') { socket.terminate(); return; }
          break;
        }
        case CHANNELS.assistants.mobileDirectory: {
          const creatingTeams = descriptor.capabilities.includes('mateTeamCreation');
          const canPin = descriptor.capabilities.includes('matePinning');
          const initialMates = fixtureMates.map(mate => {
            const profile = mate.id === editedFixtureMate?.id ? editedFixtureMate : creatingTeams ? { ...mate, teamId: null } : mate;
            return canPin ? { ...profile, pinnedAt: matePins.get(mate.id) ?? null } : profile;
          });
          const mates = [...initialMates, ...createdMates.values()].map(mate => mateArchived && mate.id === fixtureMate.id
            ? { ...mate, isArchived: true } : mate);
          if (descriptor.capabilities.includes('mateInfo')) {
            mates.push({ ...fixtureMate, id: 'fixture-retired-mate', name: 'Retired Release Mate', isArchived: true });
          }
          if (descriptor.backendId.startsWith('ios-fixture-mate-consent-')) mates.push(fixtureClaudeMate);
          if (descriptor.backendId === 'ios-fixture-mate-scroll') {
            const index = mates.findIndex(mate => mate.id === fixtureMate.id);
            const instructions = Array.from({ length: 14 }, (_, step) =>
              `Release check ${step + 1}. Summarize important changes and link the source notes. Report any missing validation before sharing the build.`
            ).join('\n\n');
            mates[index] = { ...mates[index], details: { ...fixtureMate.details, instructions } };
          }
          const [_, selected, archived = false] = args;
          if (selected === fixtureMate.id && descriptor.capabilities.includes('mateRuntimeSettings')) {
            const index = mates.findIndex(mate => mate.id === selected);
            const runtime = { skills: [fixtureMateSkill], permissionMode: 'workspace-write' };
            mates[index] = { ...mates[index], details: { ...mates[index].details, runtime } };
          }
          result = {
            mates: selected ? mates.filter(mate => mate.id === selected).map(({ details, ...mate }) => details && (!mate.isArchived || archived) ? { ...mate, details } : mate)
              : mates.filter(mate => !!mate.isArchived === archived).map(({ details: _details, ...mate }) => mate),
            teams: creatingTeams ? [...createdMateTeams.values()] : fixtureMateTeams,
          };
          const delay = selected ? mateDetailsDelayMs : mateDirectoryDelayMs;
          if (delay) {
            later(delay, () => send(socket, { kind: 'response', id, result: { success: true, data: result } }));
            return;
          }
          break;
        }
        case CHANNELS.assistants.mobileSkills: {
          const [account, mateID] = args;
          if (account !== 'fixture-account' || mateID !== fixtureMate.id || !descriptor.capabilities.includes('mateRuntimeSettings')) {
            throw new Error('Mate skills are unavailable');
          }
          result = { items: [fixtureMateSkill], nextOffset: null, unavailableIds: [], pluginSkillIds: [] };
          break;
        }
        case CHANNELS.assistants.mobileAssignment: {
          const task = mateAssignments.get(args[2]);
          if (!task || task.runId !== args[1]) throw new Error('Mate request not found');
          const { assignment } = task;
          result = assignment.assignee?.id === fixtureMate.id
            ? { ...assignment, assignee: { ...assignment.assignee, isArchived: mateArchived } } : assignment;
          break;
        }
        case CHANNELS.assistants.mobileMemory: {
          const [account, mateID, noteID] = args;
          if (account !== 'fixture-account' || mateID !== fixtureMate.id) throw new Error('Mate unavailable');
          result = noteID ? mateMemory.get(noteID) : [...mateMemory.values()];
          break;
        }
        case CHANNELS.assistants.mobileAssignments: {
          const items = descriptor.backendId.startsWith('ios-fixture-mate-consent-') ? [fixtureBlockedTask, fixtureInfoTask] : [fixtureInfoTask];
          if (typeof args[2] === 'string') {
            const linked = mateAssignments.get(args[2])?.assignment;
            result = linked?.assignee?.id === args[1] ? { brief: '', evidence: [], ...linked } : items.find(item => item.id === args[2]);
          } else {
            result = { items, activeCount: items.filter(item => item.status === 'blocked').length, hasMore: false };
          }
          if (!result) throw new Error('Assignment not found');
          break;
        }
        case CHANNELS.assistants.mobileRoutines: {
          const items = args[3] === true ? [
            { ...fixtureRoutine, scheduleEnabled: true, hasWebhook: false, canEditSchedule: true, schedule: null },
            { ...fixtureRoutine, id: 'fixture-monthly', title: 'Monthly review', frequency: 'monthly', isActive: true,
              scheduleEnabled: false, hasWebhook: true, canEditSchedule: false, lastRunId: null, lastAssignmentStatus: null,
              schedule: { startDate: '2026-12-15', interval: 2, daysOfWeek: [] } },
          ] : [fixtureRoutine];
          result = typeof args[2] === 'string' ? items.find(item => item.id === args[2]) : { items, nextOffset: null };
          if (mateRoutinesDelayMs && typeof args[2] !== 'string') {
            later(mateRoutinesDelayMs, () => send(socket, { kind: 'response', id, result: { success: true, data: result } }));
            return;
          }
          break;
        }
        case CHANNELS.assistants.mobileManage: {
          const [account, mateID, change] = args;
          const pinChange = change.action === 'setPinned' && descriptor.capabilities.includes('matePinning') &&
            typeof change.pinned === 'boolean' && fixtureMates.some(mate => mate.id === mateID);
          const claudeFollowup = descriptor.backendId.startsWith('ios-fixture-mate-consent-') &&
            mateID === fixtureClaudeMate.id && change.action === 'followup' && change.id === fixtureBlockedTask.id;
          if (account !== 'fixture-account' || !commandId || (mateID !== fixtureMate.id && !pinChange && !claudeFollowup)) {
            throw new Error('Invalid fixture Mate change');
          }
          if (change.action === 'archive' && change.archived === false && mateArchived && descriptor.capabilities.includes('mateInfo')) {
            mateArchived = false;
            receipts.set(commandId, { success: true, data: { accepted: true } });
            send(socket, { kind: 'response', id, result: { success: false, error: 'Command outcome is unknown. Check the previous result.' } });
            return;
          }
          if (change.action === 'archive' && change.archived === true && !mateArchived && descriptor.capabilities.includes('mateInfo')) {
            mateArchived = true;
          } else if (pinChange) {
            if (change.pinned && !matePins.has(mateID)) matePins.set(mateID, new Date());
            if (!change.pinned) matePins.delete(mateID);
          } else if (change.action === 'saveMemory') {
            mateMemory.set(change.note.id, { ...change.note, revision: change.note.revision + 1 });
          } else if (change.action === 'updateProfile' && descriptor.capabilities.includes('mateInfo')) {
            const { name, description, avatar, instructions } = change.profile;
            const previous = editedFixtureMate ?? (descriptor.capabilities.includes('mateTeamCreation') ? { ...fixtureMate, teamId: null } : fixtureMate);
            const teamId = change.teamChange ? change.teamChange.teamId : previous.teamId;
            if (change.teamChange && (change.teamChange.expectedTeamId !== previous.teamId || teamId && !createdMateTeams.has(teamId))) {
              throw new Error('Team is unavailable');
            }
            const modelChange = change.modelChange;
            if (modelChange && (modelChange.expectedModel !== previous.model || modelChange.expectedEffort !== previous.details.effort)) {
              throw new Error('Saved model settings changed');
            }
            editedFixtureMate = { ...previous, name, description, avatar, teamId, model: modelChange?.model ?? previous.model,
              details: { ...previous.details, instructions, effort: modelChange?.effort ?? previous.details.effort } };
          } else if (change.action === 'followup' && descriptor.backendId.startsWith('ios-fixture-mate-request-')) {
            const linked = mateAssignments.get(change.id)?.assignment;
            if (!linked || linked.assignee.id !== mateID || linked.status !== 'blocked') throw new Error('Assignment is unavailable for this Mate');
            linked.status = 'running';
          } else if (!descriptor.backendId.startsWith('ios-fixture-mate-consent-') || !['assign', 'followup', 'runRoutine'].includes(change.action)) {
            throw new Error('Invalid fixture Mate change');
          }
          result = { accepted: true };
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.assistants.changed, {});
          break;
        }
        case CHANNELS.assistants.createTeam: {
          const { accountId, name } = args[0];
          if (!descriptor.capabilities.includes('mateTeamCreation') || !commandId || accountId !== 'fixture-account' || !name || name.length > 100) {
            throw new Error('Invalid team creation');
          }
          result = [...createdMateTeams.values()].find(team => team.name === name);
          if (!result) {
            result = { id: `fixture-team-${nextID++}`, name };
            createdMateTeams.set(result.id, result);
          }
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.assistants.changed, {});
          if (name === 'Launch Team') {
            send(socket, { kind: 'response', id, result: { success: false, error: 'Command outcome is unknown. Check the previous result.' } });
            return;
          }
          break;
        }
        case CHANNELS.assistants.create: {
          const input = args[0], space = spaces.find(space => space.id === input.spaceId);
          if (!commandId || input.accountId !== 'fixture-account' || !space || !input.profileSetup) throw new Error('Invalid Mate creation');
          const mateId = `created-mate-${nextID++}`;
          const question = { question: `Hi, I’m ${input.name}. What would you like me to help with?`, options: [],
            idleMessage: 'Profile saved. What would you like me to do first?', profileSetup: { turns: [] } };
          createdMates.set(mateId, { id: mateId, name: input.name, avatar: input.avatar, teamId: input.teamId, description: '',
            providerId: space.providerId, model: input.model, needsSetup: true,
            details: { spaceName: space.name, effort: input.effort ?? '', instructions: '' },
            welcome: { runId: `welcome-${mateId}`, question, state: 'ready', error: null } });
          result = { id: mateId };
          const receipt = { success: true, data: result };
          receipts.set(commandId, receipt);
          broadcast(CHANNELS.assistants.changed, {});
          later(3500, () => { if (socket.readyState === WebSocket.OPEN) send(socket, { kind: 'response', id, result: receipt }); });
          return;
        }
        case CHANNELS.assistants.setupProfile: {
          const [accountId, mateId, input] = args;
          const mate = createdMates.get(mateId), welcome = mate?.welcome, question = welcome?.question, setup = question?.profileSetup;
          if (!commandId || accountId !== 'fixture-account' || welcome?.state !== 'ready' || !setup || setup.saved) throw new Error('Invalid Mate setup');
          if (input.action === 'answer' && input.step === setup.turns.length && input.step < 2 && !setup.draft) {
            setup.turns.push({ question: question.question, answer: input.answer });
            welcome.state = 'generating';
            later(2_500, () => {
              if (setup.turns.length === 1) question.question = 'What should I focus on first?';
              else setup.draft = { description: 'Helps plan meals.', instructions: 'Suggest practical recipes and make concise shopping lists.' };
              welcome.state = 'ready';
              broadcast(CHANNELS.assistants.changed, {});
            });
          } else if (input.action === 'save' && setup.draft) {
            setup.draft = input.profile;
            setup.saved = true;
            mate.description = input.profile.description;
            mate.details.instructions = input.profile.instructions;
            mate.needsSetup = false;
            welcome.state = 'skipped';
          } else { throw new Error('Unexpected Mate setup step'); }
          result = null;
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.assistants.changed, {}); break;
        }
        case CHANNELS.assistants.send: {
          const input = args[0], mate = createdMates.get(input.assistantId), welcome = mate?.welcome;
          if (!commandId || input.accountId !== 'fixture-account' || !welcome?.question.profileSetup.saved ||
              input.runId !== welcome.runId || input.requestId !== `welcome-${mate.id}`) throw new Error('Invalid first Mate message');
          const runId = welcome.runId, date = new Date();
          runs.unshift({ id: runId, assistantId: mate.id, accountId: input.accountId, title: input.message, providerId: mate.providerId,
            mode: 'work', spaceId: 'fixture-space', model: mate.model, status: 'queued', isArchived: false, isReplica: false,
            lastError: null, createdAt: date, updatedAt: date });
          artifacts.set(runId, [{ id: nextID++, runId, kind: 'report', content: welcome.question.idleMessage,
            metadata: { source: 'assistant_welcome', question: welcome.question }, createdAt: date }]);
          mate.welcome = null;
          result = { runId };
          receipts.set(commandId, { success: true, data: result });
          startReply(runId, input.message, commandId);
          broadcast(CHANNELS.assistants.changed, {}); break;
        }
        case CHANNELS.assistants.conversations: {
          result = args[1] === fixtureMate.id ? Array.from({ length: 20 }, (_, index) => {
            const id = `fixture-mate-chat-${index}`, title = `Release check ${index + 1}`;
            let run = runs.find(row => row.id === id);
            if (!run) {
              const date = new Date(Date.now() - (index === 0 ? 85_000 : index * 86_400_000));
              run = { id, title, assistantId: fixtureMate.id, accountId: 'fixture-account', providerId: fixtureMate.providerId,
                mode: 'developer', spaceId: 'fixture-code', model: fixtureMate.model, status: 'succeeded',
                isArchived: false, isReplica: false, lastError: null, createdAt: date, updatedAt: date };
              runs.push(run);
              if (index === 0) {
                const at = offset => new Date(date.getTime() + offset);
                artifacts.set(id, [
                  { id: 1, runId: id, kind: 'user-prompt', content: 'Check whether the build is ready.', metadata: { source: 'user' }, createdAt: date },
                  { id: 2, runId: id, kind: 'report', content: 'The release checklist is ready.', metadata: { streamId: 'mate-check' },
                    createdAt: at(1_000) },
                  { id: 3, runId: id, kind: 'report', content: 'Temporary build note.', metadata: { working: true }, createdAt: at(2_000) },
                  { id: 4, runId: id, kind: 'log', content: 'Signing is still pending.', metadata: { level: 'warn' }, createdAt: at(3_000) },
                  ...Array.from({ length: 7 }, (_, part) => ({
                    id: 5 + part, runId: id, kind: 'report',
                    content: `Release note ${part + 1}. The build passed local validation. Check the release notes before sharing the build with the team.`,
                    createdAt: at(4_000 + part * 1_000),
                  })),
                ]);
                tools.set(id, [
                  { id: 1, toolName: 'Edit', status: 'done', input: { file_path: 'src/Mate.swift' }, createdAt: at(1_500) },
                  { id: 2, toolName: 'mcp__mains__AskAssistantQuestion', status: 'done', createdAt: at(1_600),
                    input: { question: 'Which release audience should we use?', options: [{ label: 'External testing' }, { label: 'Internal testing' }] },
                    output: { contentItems: [{ type: 'inputText', text: JSON.stringify({ status: 'answered', answer: 'Internal testing' }) }] } },
                  { id: 3, toolName: 'AskAssistantQuestion', status: 'canceled', createdAt: at(1_700),
                    input: { question: 'When should we distribute the build?', options: [{ label: 'Today' }, { label: 'Tomorrow' }] },
                    output: { status: 'canceled' } },
                  { id: 4, toolName: 'AskAssistantQuestion', status: 'done', createdAt: at(1_800),
                    input: { question: 'Any release notes?' }, output: 'User responded: After signing completes.' },
                ]);
                storedTurns.set(id, [{ id: 91, runId: id, turnIndex: 0, status: 'completed', model: null,
                  startedAt: date, createdAt: date, endedAt: at(10_000),
                  changes: { id: 'fixture-mate-diff', files: [{ path: 'src/Mate.swift', status: 'modified', additions: 2, deletions: 1, binary: false }],
                    fileCount: 1, additions: 2, deletions: 1, truncated: false } }]);
              } else if (index === 2) {
                artifacts.set(id, [
                  { id: 1, runId: id, kind: 'user-prompt', content: 'Save these notes to Atlas.', metadata: { source: 'user' }, createdAt: date },
                  { id: 2, runId: id, kind: 'report', content: '[Open saved travel notes](/atlas/fixture-atlas-page)',
                    createdAt: new Date(date.getTime() + 1_000) },
                ]);
              }
            }
            return { id, title, updatedAt: run.updatedAt };
          }) : runs.filter(run => run.assistantId === args[1]).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })); break;
        }
        case CHANNELS.atlas.mobileLibrary:
          result = atlasLibraryEmpty ? { items: [], page: 1, hasNext: false } :
            atlasFixture(channel, args[0], { pdfBytes, outputBytes, imageBase64, version: outputVersion });
          if (atlasLibraryDelayMs) {
            const data = result;
            later(atlasLibraryDelayMs, () => send(socket, { kind: 'response', id, result: { success: true, data } }));
            return;
          }
          break;
        case CHANNELS.atlas.readMobilePage:
        case CHANNELS.atlas.describeMobileFile:
        case CHANNELS.atlas.readMobileFile:
        case CHANNELS.atlas.readMobileImage:
        case CHANNELS.atlas.readMobileBookmark:
        case CHANNELS.atlas.mobileTags:
        case CHANNELS.atlas.readMobileTags:
        case CHANNELS.atlas.mobileTrash:
          result = atlasFixture(channel, args[0], { pdfBytes, outputBytes, imageBase64, version: outputVersion }); break;
        case CHANNELS.atlas.saveMobileFile:
        case CHANNELS.atlas.saveMobileBookmark:
        case CHANNELS.atlas.updateMobileItem:
        case CHANNELS.atlas.editMobileBookmark:
        case CHANNELS.atlas.setMobileTags:
        case CHANNELS.atlas.setMobileTrash:
        case CHANNELS.atlas.deleteMobileTrash:
          if (!commandId) throw new Error('Atlas saves require a command identity');
          result = atlasFixture(channel, args[0], { pdfBytes, outputBytes, imageBase64, version: outputVersion });
          receipts.set(commandId, { success: true, data: result }); broadcast(CHANNELS.atlas.changed, {}); break;
        case CHANNELS.account.get: result = { id: 'fixture-account', displayName: 'Fixture' }; break;
        case CHANNELS.runs.listActive: result = runs.filter(run => ['running', 'queued'].includes(run.status) && !run.isReplica); break;
        case CHANNELS.runs.getAll:
          if (holdSnapshot) {
            const delay = holdSnapshot; holdSnapshot = 0;
            const captured = encodeWsMessage({ kind: 'response', id, result: { success: true, data: runs } });
            later(delay, () => { if (socket.readyState === WebSocket.OPEN) socket.send(captured); }); return;
          }
          result = [...runs].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, args[0] ?? 100); break;
        case CHANNELS.space.getAll:
          result = { spaces: supportsAntigravity ? spaces : spaces.filter(space => space.providerId !== 'antigravity') };
          break;
        case CHANNELS.space.update: {
          if (!commandId) throw new Error('Missing command identity');
          const space = spaces.find(s => s.id === args[0]);
          const modes = ['codex', 'claude_code'].includes(space?.providerId) ? ['developer', 'work', 'chat'] : ['developer'];
          if (!space || !modes.includes(args[1].mode)) throw new Error('Unsupported mode');
          space.mode = args[1].mode; result = { ...space };
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.space.changed, { spaceId: space.id }); break;
        }
        case CHANNELS.workspace.list: result = workspaces; break;
        case CHANNELS.workspace.listGitStates: result = workspaces.map(w => ({ workspaceId: w.id, branch: w.id === 'fixture-docs' ? 'master' : 'main', pathExists: true })); break;
        case CHANNELS.collections.list: {
          if (args[0]?.accountId !== 'fixture-account') throw new Error('Collections require account ownership');
          result = collections; break;
        }
        case CHANNELS.projects.list: result = [{ id: 'fixture-project', name: 'Mains', icon: 'icon:folder' }]; break;
        case CHANNELS.providers.getEnabled: result = ['codex', 'claude_code', 'cursor'].map(id => ({ id, config: { modelReasoningEffort: 'medium', effortLevel: 'medium', permissionMode: id === 'claude_code' ? 'auto' : 'default', sandboxMode: 'workspace-write', ...(id === 'codex' && { realtimeVoice }) } })); break;
        case CHANNELS.providers.getMobileSettings: {
          const id = args[0];
          const versions = { claude_code: '2.3.45', codex: '0.188.0', cursor: '2026.11.30', opencode: '1.1.2' };
          if (!Object.hasOwn(versions, id)) throw new Error('Unknown provider');
          result = { id, enabled: true, cli: { installed: true, version: versions[id], updatesWithMains: id === 'claude_code' } };
          if (id === 'claude_code') Object.assign(result, { account: { title: 'claude@example.test', plan: 'Max' }, outputStyle: claudeOutputStyle });
          if (id === 'codex') result.account = { title: 'codex@example.test', detail: 'Fixture workspace', plan: 'Pro' };
          if (id === 'cursor') result.account = { title: 'cursor@example.test', plan: 'Pro' };
          if (id === 'opencode') result.account = { title: 'Signed in', detail: 'OpenAI, Anthropic' };
          if (id === 'claude_code') result.usage = { windows: [{ label: '5 hour usage limit', usedPercent: 30 }] };
          if (id === 'codex') result.usage = {
            windows: [{ group: 'Advanced usage', label: 'Weekly usage limit', usedPercent: 96, resetsAt: Date.UTC(2026, 11, 9, 12) / 1000 }],
            spending: [{ group: 'Advanced usage', label: 'Spending limit', amount: '$25.00 of $100.00 used', usedPercent: 25 }],
            resetCredits: 2, resetCreditsExpireAt: Date.UTC(2026, 11, 13, 12) / 1000,
          };
          break;
        }
        case CHANNELS.providers.setMobileClaudeOutputStyle:
          if (!commandId || ![null, 'default', 'Proactive', 'Concise', 'Explanatory', 'Learning'].includes(args[0])) throw new Error('Invalid output style');
          claudeOutputStyle = args[0]; result = { outputStyle: claudeOutputStyle }; break;
        case CHANNELS.providers.getRealtimeVoices: result = { voices: ['marin', 'cedar'], defaultVoice: 'marin' }; break;
        case CHANNELS.providers.updateRunSettings:
          if (!commandId || args[0] !== 'codex' || !['marin', 'cedar'].includes(args[1]?.realtimeVoice)) throw new Error('Invalid voice');
          realtimeVoice = args[1].realtimeVoice; result = { config: { realtimeVoice } }; break;
        case CHANNELS.providers.getSkills:
          result = { skills: [
            { name: 'fixture-review', displayName: 'Fixture review', scope: args[1] ? 'project' : 'user', path: args[1] ? args[1] + '/.agents/skills/review/SKILL.md' : undefined, description: undefined, userInvokable: true },
            { name: 'hidden-context', userInvokable: false },
            ...(contextInvalidRows ? [{ name: '' }, { description: 'Missing a name' }, null] : []),
          ] };
          if (contextDelayMs) {
            const delayed = result;
            later(contextDelayMs, () => { if (socket.readyState === WebSocket.OPEN) send(socket, { kind: 'response', id, result: { success: true, data: delayed } }); });
            return;
          }
          break;
        case CHANNELS.providers.getCommands:
          result = [{ name: 'review', description: undefined, argumentHint: '[focus]', userFacing: true }, { name: 'internal', userFacing: false }]; break;
        case CHANNELS.providers.getModels:
          // Claude's SDK projection retains optional keys whose values are undefined.
          // The real wire codec tags those values rather than dropping the keys.
          result = args[0] === 'claude_code' ? modelList.map(model => ({
            ...model, description: model.id === 'fixture-deep' ? 'Deep Thinker 5.2 · For complex problems' : model.description,
            isDefault: model.isDefault,
            supportsFastMode: model.supportsFastMode, supportedEffortLevels: model.supportedEffortLevels,
            serviceTiers: model.serviceTiers,
          })) : modelList.map(model => args[0] === 'codex' && model.supportsFastMode ? {
            ...model, serviceTiers: [{ id: 'fast', name: 'Fast' }, { id: 'ultrafast', name: 'Ultrafast' }],
          } : model);
          break;
        case CHANNELS.runs.updateConversationSettings: {
          if (!commandId) throw new Error('Missing command identity');
          const run = runs.find(r => r.id === args[0]);
          if (!run || !args[1]?.config) throw new Error('Invalid conversation settings');
          if (args[1].model === 'fixture-save-refused') throw new Error('Settings refused');
          run.configSnapshot = { ...run.configSnapshot, conversationSettings: args[1] }; result = args[1];
          receipts.set(commandId, { success: true, data: result });
          if (args[1].model === 'fixture-save-unknown') {
            send(socket, { kind: 'response', id, result: { success: false, error: 'Command outcome is unknown. Check the original save.' } }); return;
          }
          break;
        }
        case CHANNELS.runs.listOutputs: {
          if (fileDeliveryFixture) {
            if (args[0].runId !== 'fixture-run') throw new Error('Invalid file run');
            const ids = args[0].artifactId ? [args[0].artifactId] : [701, 702, 703];
            result = !args[0].artifactId && args[0].offset === 0 ? { items: [], nextOffset: 100 } : { items: ids.map(fixtureFile), nextOffset: null };
            break;
          }
          if (!runs.some(r => r.id === args[0].runId)) throw new Error('Conversation not found');
          const pdf = args[0].artifactId === 505 || artifacts.get(args[0].runId)?.some(item => item.id === 505);
          const item = pdf ? { artifactId: 505, runId: args[0].runId, name: 'report.pdf', mimeType: 'application/pdf', byteSize: pdfBytes.length, version: outputVersion, previewType: 'native' }
            : { artifactId: 503, runId: args[0].runId, name: 'Article summary.md', mimeType: 'text/markdown', byteSize: outputBytes.length, version: outputVersion, previewType: 'markdown' };
          result = { items: args[0].offset > 0 ? [] : [item], nextOffset: null }; break;
        }
        case CHANNELS.runs.readOutputFile: {
          const input = args[0];
          if (fileDeliveryFixture) { result = fixtureChunk(input.artifactId, input); break; }
          const bytes = input.artifactId === 505 ? pdfBytes : outputBytes;
          if (!runs.some(r => r.id === input.runId) || ![503, 505].includes(input.artifactId) || input.version !== outputVersion || input.offset < 0 || input.offset >= bytes.length) throw new Error('Invalid output selection');
          const end = Math.min(bytes.length, input.offset + 128 * 1024);
          result = { base64: bytes.subarray(input.offset, end).toString('base64'), offset: input.offset, nextOffset: end < bytes.length ? end : null, byteSize: bytes.length, version: outputVersion }; break;
        }
        case CHANNELS.runArtifacts.readImage:
        case CHANNELS.runArtifacts.readAttachmentImage: {
          const input = args[0];
          if (input.runId !== 'fixture-run' || (input.artifactId !== 504 && input.attachmentId !== 'b'.repeat(64))) throw new Error('Invalid image reference');
          result = { mime: 'image/png', base64: imageBase64, width: 1, height: 1 }; break;
        }
        case CHANNELS.runArtifacts.describeAttachmentFile: {
          const input = args[0];
          if (fileDeliveryFixture && input.runId === 'fixture-run' && input.attachmentId === 'a'.repeat(64)) {
            result = { ...fixtureFile(701), attachmentId: input.attachmentId }; delete result.artifactId; break;
          }
          if (input.runId !== 'fixture-run' || input.attachmentId !== 'c'.repeat(64)) throw new Error('Invalid attachment reference');
          result = { runId: input.runId, attachmentId: input.attachmentId, name: 'report.pdf', mimeType: 'application/pdf', byteSize: pdfBytes.length, modifiedAt: 0, version: outputVersion, previewType: 'native' }; break;
        }
        case CHANNELS.runArtifacts.readAttachmentChunk: {
          const input = args[0];
          if (fileDeliveryFixture && input.runId === 'fixture-run' && input.attachmentId === 'a'.repeat(64)) { result = fixtureChunk(701, input); break; }
          if (input.runId !== 'fixture-run' || input.attachmentId !== 'c'.repeat(64) || input.version !== outputVersion || input.offset < 0 || input.offset >= pdfBytes.length) throw new Error('Invalid attachment selection');
          const end = Math.min(pdfBytes.length, input.offset + 128 * 1024);
          result = { base64: pdfBytes.subarray(input.offset, end).toString('base64'), offset: input.offset, nextOffset: end < pdfBytes.length ? end : null, byteSize: pdfBytes.length, version: outputVersion }; break;
        }
        case CHANNELS.runs.readHistoryContent: {
          if (args[0].source === 'turn-diff') {
            const { runId, id, offset = 0 } = args[0], patch = storedDiffs.get(`${runId}:${id}`);
            if (typeof patch !== 'string' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid turn diff reference');
            const chars = Array.from(patch), end = Math.min(chars.length, offset + 41);
            if (offset > chars.length) throw new Error('Invalid turn diff offset');
            result = { text: chars.slice(offset, end).join(''), offset, nextOffset: end < chars.length ? end : null, totalChars: chars.length }; break;
          }
          if (args[0].runId !== 'fixture-run' || args[0].source !== 'tool-output' || args[0].id !== 7) throw new Error('Invalid history content reference');
          result = { text: 'Full tool output', offset: 0, nextOffset: null, totalChars: 16 }; break;
        }
        case CHANNELS.providers.getCodexPermissions: result = { profilesSupported: true, profiles: [{ id: 'review', description: 'Managed review profile', allowed: true }], allowedSandboxModes: ['read-only', 'workspace-write'], allowedApprovalPolicies: null, requiresNamedProfile: false }; break;
        case CHANNELS.runs.getById: result = runs.find(run => run.id === args[0]) ?? null; break;
        case CHANNELS.runs.getQueue: result = { queues: queueProjections.read(args[0]) }; break;
        case CHANNELS.runs.listPendingApprovals: result = [...pendingDecisions.values()].filter(value => !args[0] || value.runId === args[0]); break;
        case CHANNELS.runs.toolApprovalResponse: {
          const input = args[0], pending = pendingDecisions.get(input.requestId);
          if (!commandId || !pending || pending.approvalToken !== input.approvalToken) throw new Error('Stale decision identity');
          if (typeof input.approved !== 'boolean' || input.approved && pending.kind !== 'tool_approval' && !input.answer) throw new Error('Missing decision answer');
          if (pending.autoModeUnchecked && input.answer !== undefined) throw new Error('Only a one-call decision is allowed');
          pendingDecisions.delete(input.requestId); result = null;
          receipts.set(commandId, { success: true, data: result });
          broadcast(CHANNELS.runs.toolApprovalResolved, { requestId: input.requestId, approvalToken: input.approvalToken }); break;
        }
        case CHANNELS.runs.answerAsyncQuestions:
        case CHANNELS.runs.dismissAsyncQuestions: {
          const input = args[0];
          const artifact = artifacts.get(input.runId)?.find(item => item.id === input.artifactId && item.metadata?.source === 'codex_async_questions');
          if (!commandId || input.accountId !== 'fixture-account' || !artifact) throw new Error('Invalid question ownership');
          if (channel === CHANNELS.runs.dismissAsyncQuestions) { artifact.metadata.asyncQuestionState = { dismissed: true }; result = null; }
          else if (artifact.metadata.asyncQuestionAnswer) { result = { accepted: true, answer: artifact.metadata.asyncQuestionAnswer }; }
          else if (input.checkOnly) { result = { accepted: false }; }
          else {
            if (input.answers?.length !== 1 || !input.answers[0]?.trim()) throw new Error('Missing answer');
            const answer = { artifactId: artifact.id, answers: input.answers, clientUserMessageId: `codex-async-answer-${artifact.id}` };
            artifact.metadata.asyncQuestionAnswer = answer;
            artifacts.get(input.runId).push({ id: nextID++, runId: input.runId, kind: 'user-prompt', content: input.answers[0], createdAt: new Date(),
              metadata: { clientUserMessageId: answer.clientUserMessageId, asyncQuestionReply: { artifactId: artifact.id, answers: input.answers } } });
            result = { accepted: true, answer };
          }
          receipts.set(commandId, { success: true, data: result }); event(CHANNELS.runs.eventPersisted, input.runId); break;
        }
        case CHANNELS.runs.getHistory: {
          if (args[0].profile !== 'mobile') throw new Error('Missing bounded mobile profile');
          const all = artifacts.get(args[0].runId) ?? [];
          if (args[0].range || args[0].conversationWindow && !pagedHistory && !disjointHistory) {
            const input = args[0], calls = tools.get(input.runId) ?? [];
            const key = (row, source) => ({ timestamp: row.createdAt.getTime(), source, id: row.id });
            const timeline = [...all.map(row => key(row, 'artifact')), ...calls.map(row => key(row, 'tool'))].sort(compareHistoryCursors);
            let start, end, keys, total;
            if (input.range) {
              const scoped = timeline.filter(item => compareHistoryCursors(item, input.range.start) >= 0 && compareHistoryCursors(item, input.range.end) < 0);
              const eligible = scoped.filter(item => input.direction === 'older' ? compareHistoryCursors(item, input.cursor) < 0
                : input.direction === 'newer' ? compareHistoryCursors(item, input.cursor) >= 0 : true);
              keys = input.direction === 'newer' ? eligible.slice(0, 200) : eligible.slice(-200);
              start = keys[0] ?? null;
              end = keys.length && compareHistoryCursors(keys.at(-1), scoped.at(-1)) < 0 ? { ...keys.at(-1), id: keys.at(-1).id + 1 } : input.range.end;
              total = keys.length;
            } else {
              const anchors = all.filter(row => row.kind === 'user-prompt').map(row => key(row, 'artifact'));
              if (timeline[0] && (!anchors[0] || compareHistoryCursors(timeline[0], anchors[0]) < 0)) anchors.unshift(timeline[0]);
              ({ start, end } = historyWindow(anchors, input));
              const scoped = timeline.filter(item => (!start || compareHistoryCursors(item, start) >= 0) && (!end || compareHistoryCursors(item, end) < 0));
              const messages = scoped.filter(item => item.source === 'artifact').reverse();
              const prompt = anchors.findLast(anchor => anchor.source === 'artifact' &&
                (!start || compareHistoryCursors(start, anchor) <= 0) && (!end || compareHistoryCursors(anchor, end) < 0));
              const priority = [...(input.cursor ? [input.cursor] : []), ...(prompt ? [prompt] : []), ...messages, ...scoped.filter(item => item.source === 'tool').reverse()];
              keys = [...new Map(priority.map(item => [item.source + ':' + item.id, item])).values()].slice(0, 400);
              total = scoped.length;
            }
            const ids = new Set(keys.map(item => item.source + ':' + item.id));
            const rangeFirst = input.range?.start ?? timeline[0], rangeLast = input.range?.end;
            result = { artifacts: all.filter(row => ids.has('artifact:' + row.id)), toolCalls: calls.filter(row => ids.has('tool:' + row.id)),
              turns: storedTurns.get(input.runId) ?? [], start, end, last: timeline.at(-1) ?? null,
              hasOlder: !!start && !!rangeFirst && compareHistoryCursors(rangeFirst, start) < 0,
              hasNewer: !!end && timeline.some(item => compareHistoryCursors(item, end) >= 0 && (!rangeLast || compareHistoryCursors(item, rangeLast) < 0)) };
            if (!input.range && total > keys.length && start) result.activity = { start, end: end ?? { ...timeline.at(-1), id: timeline.at(-1).id + 1 }, omittedCount: total - keys.length };
            break;
          }
          if (disjointHistory) {
            // Mobile pages may split a long prompt at their row/byte cap and have no overlap.
            const key = row => ({ timestamp: row.createdAt.getTime(), source: 'artifact', id: row.id });
            const compare = (a, b) => a.timestamp - b.timestamp || a.id - b.id;
            const input = args[0], newer = input.direction === 'newer';
            const lower = newer || input.direction === 'refresh' ? input.cursor : null;
            const upper = input.direction === 'older' ? input.cursor : input.direction === 'refresh' ? input.end : null;
            const eligible = all.filter(row => (!lower || compare(key(row), lower) >= 0) && (!upper || compare(key(row), upper) < 0));
            const selected = newer ? eligible.slice(0, 6) : eligible.slice(-6);
            const end = newer && selected.at(-1)?.id !== all.at(-1)?.id ? { ...key(selected.at(-1)), id: selected.at(-1).id + 1 } : upper ?? null;
            const start = selected.length ? key(selected[0]) : null;
            result = { artifacts: selected, toolCalls: [], turns: [], start, end, last: all.length ? key(all.at(-1)) : null,
              hasOlder: !!start && start.id !== all[0]?.id, hasNewer: !!end && all.some(row => compare(key(row), end) >= 0) };
            break;
          }
          if (pagedHistory) {
            const key = row => ({ timestamp: row.createdAt.getTime(), source: 'artifact', id: row.id });
            const compare = (a, b) => a.timestamp - b.timestamp || a.id - b.id;
            const anchors = all.filter(row => row.kind === 'user-prompt').map(key);
            const input = args[0], seek = cursor => {
              const index = anchors.findIndex(anchor => compare(anchor, cursor) >= 0);
              return index < 0 ? anchors.length : index;
            };
            let start = Math.max(0, anchors.length - 3), end = anchors.length, upper = null;
            if (input.direction === 'older') { start = Math.max(0, seek(input.cursor) - 3); end = Math.min(anchors.length, start + 9); upper = anchors[end] ?? null; }
            if (input.direction === 'newer') { end = Math.min(anchors.length, seek(input.cursor) + 3); start = Math.max(0, end - 9); upper = anchors[end] ?? null; }
            if (input.direction === 'refresh') { start = input.cursor ? seek(input.cursor) : start; upper = input.end ?? null; }
            const lower = anchors[start] ?? null;
            const selected = all.filter(row => (!lower || compare(key(row), lower) >= 0) && (!upper || compare(key(row), upper) < 0));
            result = { artifacts: selected, toolCalls: [], turns: [], start: lower, end: upper, last: all.length ? key(all.at(-1)) : null,
              hasOlder: start > 0, hasNewer: !!upper && all.some(row => compare(key(row), upper) >= 0) };
            break;
          }
          const lower = ['refresh', 'newer'].includes(args[0].direction) ? args[0].cursor : null;
          const upper = args[0].direction === 'refresh' ? args[0].end : null;
          const compare = (item, cursor) => item.createdAt.getTime() - cursor.timestamp || item.id - cursor.id;
          const eligible = all.filter(item => (!lower || compare(item, lower) >= 0) && (!upper || compare(item, upper) < 0));
          const items = args[0].direction === 'newer' ? eligible.slice(0, 200) : eligible.slice(-200);
          const ending = args[0].direction === 'newer' && items.length && items.at(-1).id !== all.at(-1)?.id
            ? { timestamp: items.at(-1).createdAt.getTime(), source: 'artifact', id: items.at(-1).id + 1 } : upper ?? null;
          result = { artifacts: items, toolCalls: tools.get(args[0].runId) ?? [], turns: storedTurns.get(args[0].runId) ?? [], start: items.length ? { timestamp: items[0].createdAt.getTime(), source: 'artifact', id: items[0].id } : null,
            end: ending, last: all.length ? { timestamp: all.at(-1).createdAt.getTime(), source: 'artifact', id: all.at(-1).id } : null,
            hasOlder: items.length > 0 && items[0].id !== all[0]?.id, hasNewer: !!ending && all.some(item => compare(item, ending) >= 0) };
          break;
        }
        case CHANNELS.runs.inputStatus: {
          const input = args[0];
          if (!commandId || input.accountId !== 'fixture-account' || !input.clientUserMessageId) throw new Error('Invalid input check');
          result = { accepted: artifacts.get(input.runId)?.some(row => row.metadata?.clientUserMessageId === input.clientUserMessageId) ?? false };
          receipts.set(commandId, { success: true, data: result }); break;
        }
        case CHANNELS.runs.steer: {
          const input = args[0], run = runs.find(r => r.id === input.runId), reply = replies.get(input.runId);
          if (!commandId || input.accountId !== 'fixture-account' || !input.clientUserMessageId || typeof input.message !== 'string') throw new Error('Invalid steer identity or input');
          if (!['codex', 'claude_code'].includes(run?.providerId)) throw new Error('This provider does not support steering.');
          if (input.message === 'Finish before steer' && reply) {
            reply.stopped = true; run.status = 'succeeded';
            event(CHANNELS.runs.statusChanged, run.id, { status: run.status });
          }
          if (run.status !== 'running' || !reply || reply.stopped) throw new Error('There is no active turn to steer. The message stays queued.');
          artifacts.get(run.id).push({ id: nextID++, runId: run.id, kind: 'user-prompt', content: input.message,
            metadata: { source: 'user', clientUserMessageId: input.clientUserMessageId, delivery: 'steer', skills: input.contextSkills,
              attachments: input.attachments?.map(({ name, type, mimeType }) => ({ name, type, mimeType })) }, createdAt: new Date() });
          result = { runId: run.id, turnId: reply.streamId };
          receipts.set(commandId, { success: true, data: result });
          event(CHANNELS.runs.eventPersisted, run.id);
          if (input.message === 'Reconnect steer once') { socket.terminate(); return; }
          if (input.message === 'Unconfirmed accepted steer') {
            send(socket, { kind: 'response', id, result: { success: false, error: 'Command outcome is unknown because its result was not recorded. Check the conversation before sending another command.' } }); return;
          }
          break;
        }
        case CHANNELS.runs.fork: {
          const input = args[0], behavior = forkBehavior; forkBehavior = null;
          const source = runs.find(run => run.id === input.sourceRunId);
          if (!commandId || !source || input.accountId !== source.accountId) throw new Error('Missing fork identity or account');
          if (behavior === 'refuse') throw new Error('Provider does not support session forking');
          if (source.isReplica || source.isArchived || ['running', 'queued'].includes(source.status)) throw new Error('Fork a finished local conversation');
          if ("message" in input && input.message !== "Continue from where this session left off.") throw new Error("A fork must wait for the user's message");
          const history = artifacts.get(source.id) ?? [];
          const turns = storedTurns.get(source.id) ?? [];
          const nativeID = row => row.metadata?.forkTurnId ?? turns.find(turn => turn.id === row.metadata?.turnId)?.metadata?.providerTurnId;
          const end = input.lastMessageArtifactId !== undefined
            ? history.findIndex(row => row.id === input.lastMessageArtifactId && row.kind === 'report' && row.metadata?.providerMessageId)
            : input.lastTurnId ? history.findLastIndex(row => nativeID(row) === input.lastTurnId) : history.length - 1;
          if (end < 0 && (input.lastTurnId || input.lastMessageArtifactId !== undefined)) throw new Error('Unknown reply');
          const runId = `fixture-run-${nextID++}`;
          runs.push({ ...source, id: runId, title: 'Fork of ' + source.title, status: 'succeeded', createdAt: new Date(), updatedAt: new Date() });
          artifacts.set(runId, history.slice(0, end + 1).filter(row => ['report', 'user-prompt'].includes(row.kind))
            .map(row => ({ ...row, id: nextID++, runId, metadata: { source: row.metadata?.source, forkHistory: true,
              forkTurnId: nativeID(row), providerMessageId: row.metadata?.providerMessageId, messagePhase: row.metadata?.messagePhase } })));
          result = { runId, sourceRunId: source.id };
          receipts.set(commandId, { success: true, data: result });
          if (behavior === 'disconnect') { socket.terminate(); return; }
          if (behavior === 'unknown') {
            send(socket, { kind: 'response', id, result: { success: false, error: 'Command outcome is unknown. Check the original fork.' } }); return;
          }
          break;
        }
        case CHANNELS.runs.execute:
        case CHANNELS.runs.continue: {
          const input = args[0];
          if (!commandId || input.accountId !== 'fixture-account') throw new Error('Missing command identity or account');
          if (input.message === 'Refuse this message') throw new Error('This message was refused by the test computer.');
          if (input.message === 'Unknown outcome') {
            const failure = { success: false, error: 'Command outcome is unknown because its result was not recorded. Check the conversation before sending another command.' };
            receipts.set(commandId, failure);
            send(socket, { kind: 'response', id, result: failure }); return;
          }
          if (channel === CHANNELS.runs.execute && !spaces.some(space => space.id === input.spaceId)) throw new Error('Invalid space');
          if (channel === CHANNELS.runs.continue && input.clientUserMessageId && runs.find(run => run.id === input.runId)?.status === 'running') throw new Error('This conversation already has an active response.');
          const runId = input.runId ?? `new-${nextID++}`;
          if (!artifacts.has(runId)) {
            artifacts.set(runId, []);
            const space = spaces.find(s => s.id === input.spaceId);
            runs.unshift({ ...runs[0], id: runId, title: input.goal, spaceId: input.spaceId, providerId: space.providerId, mode: input.mode ?? space.mode,
              workspaceId: input.workspaceId ?? null, collectionId: input.collectionId ?? null, model: input.model ?? null,
              configSnapshot: { conversationSettings: input.conversationSettings },
              createdAt: new Date(), updatedAt: new Date() });
          }
          result = { runId, resumed: true };
          receipts.set(commandId, { success: true, data: result });
          startReply(runId, input.message ?? input.goal, commandId, input);
          if (input.message === 'Reconnect once') { socket.terminate(); return; }
          break;
        }
        case CHANNELS.runs.abort: {
          if (!commandId) throw new Error('Missing command identity');
          const reply = replies.get(args[0]);
          if (reply && !reply.stopped) {
            reply.stopped = true;
            artifacts.get(args[0]).push({ id: nextID++, runId: args[0], kind: 'report', content: reply.content || 'Reply stopped.',
              metadata: { streamId: reply.streamId }, createdAt: new Date() });
          }
          runs.find(run => run.id === args[0]).status = 'canceled';
          event(CHANNELS.runs.statusChanged, args[0], { status: 'canceled' });
          event(CHANNELS.runs.eventPersisted, args[0]);
          const receipt = { success: true, data: null };
          receipts.set(commandId, receipt);
          later(800, () => send(socket, { kind: 'response', id, result: receipt })); return;
        }
        case 'test:never': return;
        case 'test:refuse': throw new Error('Explicit refusal');
        default: throw new Error(`Unsupported fixture channel: ${channel}`);
      }
      const reply = { kind: 'response', id, result: { success: true, data: result } };
      const delay = channel === CHANNELS.runs.getHistory
        ? args[0].runId.startsWith('fixture-mate-chat-') ? mateHistoryDelayMs : chatHistoryDelayMs
        : channel === CHANNELS.atlas.readMobilePage ? atlasPageDelayMs : 0;
      if (delay) later(delay, () => send(socket, reply));
      else send(socket, reply);
    } catch (error) { send(socket, { kind: 'response', id, result: { success: false, error: error.message } }); }
  });
});
server.listen(port, '127.0.0.1', () => console.log(`Mains iOS protocol fixture listening on 127.0.0.1:${port}`));
