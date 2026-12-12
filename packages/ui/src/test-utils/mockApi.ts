import type { GezelClient } from '@bendyline/gezel-client';
import { vi } from 'vitest';

/**
 * Build a partial mock of the GezelClient that view tests can hand to
 * `vi.mock('../api.js')`. Each method defaults to a sensible empty
 * response so a test that doesn't care about a particular call doesn't
 * have to wire one up. Pass `overrides` to replace specific methods
 * with tailored fakes.
 *
 * Usage:
 *
 *   vi.mock('../api.js', () => ({ api: createMockApi() }));
 *   ...
 *   const { api } = await import('../api.js');
 *   vi.mocked(api.listGezels).mockResolvedValue({ gezels: [...] });
 *
 * Or for one-off tests:
 *
 *   vi.mock('../api.js', () => ({
 *     api: createMockApi({
 *       listHistory: vi.fn().mockResolvedValue({ entries: [] }),
 *     }),
 *   }));
 */
export type MockApi = Partial<Record<keyof GezelClient, ReturnType<typeof vi.fn>>>;

const DEFAULT_RESPONSES: Record<string, unknown> = {
  getSystemHomeInfo: { usage: { everUsed: false } },
  getActivityStatus: {
    items: [],
    questions: [],
    at: '2026-10-02T12:00:00.000Z',
    queues: {
      providers: {},
      sessions: [],
      cache: [],
      at: '2026-10-02T12:00:00.000Z',
      taskRunner: { pendingCount: 0, pendingByGezel: {}, pendingByProject: {} },
    },
  },
  getEngineRetention: { idleTimeoutMs: 300_000 },
  // Prompt drafts: an empty composer with nothing saved is the common case
  // for a view test, so listing returns nothing and a create hands back a
  // plausible fresh draft.
  listPromptDrafts: { drafts: [] },
  createPromptDraft: {
    id: '2026-09-03-0001',
    projectId: 'default',
    gezelId: 'tomas',
    sessionId: null,
    createdAt: '2026-09-03T12:00:00.000Z',
    updatedAt: '2026-09-03T12:00:00.000Z',
    status: 'draft',
    title: '',
    hasFiles: false,
    fileCount: 0,
    content: '',
  },
  getPromptDraft: {
    id: '2026-09-03-0001',
    projectId: 'default',
    gezelId: 'tomas',
    sessionId: null,
    createdAt: '2026-09-03T12:00:00.000Z',
    updatedAt: '2026-09-03T12:00:00.000Z',
    status: 'draft',
    title: '',
    hasFiles: false,
    fileCount: 0,
    content: '',
  },
  writePromptDraftContent: { draft: null, deleted: false },
  deletePromptDraft: { ok: true, deleted: true },
  listGezels: { gezels: [] },
  // A project with no data tables is the common case for a view test.
  toolListTables: { tables: [] },
  listPhotoAlbums: [],
  getOnThisDay: null,
  getFileSummary: null,
  getFileInsight: null,
  listProjectLocalGezels: { gezels: [] },
  listProjects: { projects: [] },
  listProjectWorkspaceHtmlPages: { files: [] },
  getProjectIndexStatus: { state: 'never' },
  listProjectIndexFilesDetail: { files: [], total: 0 },
  toolListFileIssues: {
    issues: [],
    counts: { total: 0, bySeverity: {}, byCategory: {} },
    truncated: false,
    indexed: false,
    reviewedFiles: 0,
    eligibleFiles: 0,
  },
  toolFileReview: { path: '', found: false },
  listWorkspaceWrites: { entries: [] },
  listAvailableCredentials: { credentials: [] },
  listConnectors: { bindings: [] },
  listConnectorActions: { pending: [] },
  listLookouts: { lookouts: [], firings: [], paused: false },
  listWatchingCameras: { cameras: [] },
  listOAuthClients: { clients: [] },
  listHistory: { entries: [] },
  listChannels: { channels: [] },
  listAudioVoices: { voices: [] },
  getRecognitionHealth: { state: 'no-model' },
  listRecognitionCatalog: { models: [] },
  listInstalledRecognitionModels: { models: [] },
  listInstalledVideoModels: { models: [] },
  getVideoModelFit: {
    pool: 'unified',
    budgetBytes: 96 * 1024 ** 3,
    gpuBudgetBytes: 96 * 1024 ** 3,
    totalRamBytes: 128 * 1024 ** 3,
    models: [],
  },
  getImageModelFit: {
    pool: 'unified',
    budgetBytes: 96 * 1024 ** 3,
    gpuBudgetBytes: 96 * 1024 ** 3,
    totalRamBytes: 128 * 1024 ** 3,
    models: [],
  },
  listInstalledImageLoras: { loras: [] },
  listActiveImageLoraPulls: { pulls: [] },
  listIncompleteLlamaCppModels: { incomplete: [] },
  listIncompleteDs4Models: { incomplete: [] },
  listIncompleteMlxModels: { incomplete: [] },
  listSharedModelMigrationCandidates: { available: false, candidates: [] },
  listModelFitness: { records: [], probing: [] },
  listActiveVideoPulls: { pulls: [] },
  listCatalogItems: { items: [] },
  listProjectCraftbooks: {
    items: [],
    missingToolsets: {},
    starterIds: [],
    durationEstimatesMs: {},
    suggestedIds: [],
    projectType: null,
    establishedCodebase: false,
  },
  listKnowledgeCatalogs: { catalogs: [] },
  listAvailableKnowledgeCatalogs: { catalogs: [] },
  listKnowledgeActiveInstalls: { installs: [] },
  listIncompleteKnowledgeDownloads: { incomplete: [] },
  knowledgeUpdates: { source: 'gilde', checkedAt: '2026-01-01T00:00:00.000Z', updates: [] },
  knowledgeCatalogTopics: { topics: [] },
  knowledgeCatalogDocuments: { documents: [], total: 0 },
  knowledgeCatalogDocumentInitials: { initials: [] },
  knowledgeCatalogAssets: { assets: [] },
  fetchKnowledgeAsset: new Blob([], { type: 'image/png' }),
  searchKnowledge: { results: [] },
  listFolders: { folders: [] },
  listDocuments: { documents: [] },
  searchDocuments: { results: [], engine: 'unavailable' },
  search: { results: [], truncated: false },
  quickOpen: { results: [], truncated: false },
  listPeople: { people: [], available: false },
  listTasks: { tasks: [] },
  listProjectTasks: { tasks: [] },
  // Chat-thread surfaces (the pill row, SessionSwitcher) fetch these on
  // mount. Without defaults, any view test that merely renders a project
  // chat blows up on `undefined.then` rather than showing an empty row.
  listChatSessions: { sessions: [] },
  listTaskSessions: { sessions: [] },
  getTaskOutputs: { outputs: [], deliverable: null },
  listInflightTurns: { inflight: [] },
  previewTurnIntent: {
    schemaVersion: 1,
    intent: 'conversation',
    route: 'none',
    confidence: 'low',
    reason: 'no-strong-signal',
    visible: false,
    display: { label: 'Conversation', badges: [] },
    requiredTools: [],
  },
  launchTaskFromChatSession: {
    task: { ref: 'default/1', num: 1, projectId: 'default', title: 'Task', status: 'active' },
    userMessage: { role: 'user', content: '', at: '2026-01-01T00:00:00.000Z' },
    receipt: { role: 'assistant', content: '', at: '2026-01-01T00:00:00.000Z' },
    reused: false,
  },
  listSuggestedWork: { items: [] },
  getReportActions: { actions: [], issues: [], stale: [] },
  listDiffpacks: { diffpacks: [] },
  getNightShiftReview: {
    windowKey: '2026-07-29',
    windowStart: '2026-07-29T22:00:00.000Z',
    windowEnd: '2026-07-30T06:00:00.000Z',
    tasksCompleted: [],
    reports: [],
    diffpacks: [],
  },
  getNightShiftStatus: { active: false, source: null },
  getNightShiftTasks: { background: [], active: [], upcoming: [] },
  getNightShiftTally: {
    since: '2026-07-29T22:00:00.000Z',
    until: '2026-07-30T06:00:00.000Z',
    live: false,
    tasksCompleted: 0,
    stepsCompleted: 0,
    filesIndexed: 0,
    filesReviewed: 0,
    mediaDescribed: 0,
    filesWritten: 0,
    documentsCreated: 0,
    imagesRendered: 0,
    questionsRaised: 0,
    toolCalls: 0,
  },
  listProjectCodeReviews: { reviews: [] },
  listQuestions: { questions: [] },
  listReminders: { reminders: [] },
  listScripts: { scripts: [] },
  listProjectScripts: { scripts: [] },
  listStandardScripts: { scripts: [] },
  listUserScripts: { scripts: [] },
  toolScanFindings: {
    findings: [],
    counts: { total: 0, bySeverity: {}, byCategory: {}, bySource: {} },
    truncated: false,
    indexed: true,
  },
  getProjectScriptSource: { name: 'script', source: '', hash: 'h0', mtimeMs: 0 },
  saveProjectScriptSource: { status: 'saved', hash: 'h1', metaOk: true, diagnostics: [] },
  createProjectScript: { name: 'script', source: '', hash: 'h0' },
  draftProjectScript: { source: '' },
  listMemoryDays: { days: [] },
  readMemoryDay: { content: '' },
  readMemorySummary: { content: '' },
  readMemoryLessons: { content: '' },
  getMemoryStatus: { waitingSessions: 0, waitingMessages: 0 },
  writeMemoryLessons: { ok: true },
  updateMemoryDay: { ok: true, indexed: true },
  getSdkTypes: { version: 'v0', files: [] },
  listMemories: { memories: [] },
  getHandboekArticle: {
    id: 'welcome',
    title: 'What is gezel?',
    area: 'conceptual',
    markdown: '# What is gezel?\n\nA crew of AI companions that works for you.',
    figures: [],
    generated: false,
  },
  listGilde: { gilde: [] },
  listToolsets: { toolsets: [] },
  health: { ok: true, version: 'test' },
  // Settings → About measures the home directory on mount. An empty install
  // is the right default: tests that care about the numbers set their own.
  storageSummary: {
    home: '/tmp/gezel-test-home',
    categories: [],
    redownloadableBytes: 0,
    userContentBytes: 0,
    measuredAt: '2026-07-31T18:32:00.000Z',
  },
  // A realistic, PII-free profile so any view test that mounts a surface
  // hosting a "Report error on GitHub…" link renders a plausible machine
  // block rather than the fetch-failed fallback.
  getSystemDiagnostics: {
    version: '1.0.0-test',
    sampledAt: '2026-07-31T18:32:00.000Z',
    runtime: {
      nodeVersion: '22.14.0',
      platform: 'linux',
      arch: 'x64',
      osRelease: '6.8.0-51-generic',
      platformKey: 'linux-x64',
    },
    hardware: {
      totalRamBytes: 64_000_000_000,
      gpuVramBytes: 24_000_000_000,
      usableBytes: 22_800_000_000,
      source: 'gpu-vulkan',
      gpuVendor: 'amd',
      description: 'AMD GPU: 24.0 GB VRAM',
      tier: 'medium',
      gpuDevices: [{ name: 'AMD Radeon RX 7900 XTX', totalMiB: 24_560 }],
    },
    engine: {
      nativeRelease: 'native-v0.0.0',
      nativePinned: true,
      installedEngines: ['llama-server'],
      llamaCppBackend: 'vulkan',
    },
    models: {
      defaultProvider: 'llama-cpp',
      defaultModel: 'gemma4-26b-q4',
      installed: [{ id: 'gemma4-26b-q4', provider: 'llama-cpp', parameterSize: '26B' }],
    },
  },
  getConfig: { provider: 'android-mlkit' },
  getChatSession: { providerName: 'android-mlkit' },
  listRemoteServerModels: { servers: [] },
  getHarnessTools: {
    config: { enabled: true, memory: 'save', images: 'local', newFolders: 'add' },
    clients: [],
    connections: [],
    blocked: [],
  },
  getCodexSetupStatus: {
    state: 'not-configured',
    models: [],
    reasons: [],
    codexInstalled: false,
    endpointsEnabled: true,
    profileName: 'gezel',
    profilePath: '/tmp/gezel-codex/config.toml',
    launchCommand: 'codex --profile gezel',
    bridge: { baseUrl: 'https://127.0.0.1:6228/v1', listening: true, port: 6228 },
    canConfigure: false,
    canRemove: false,
    canRepair: false,
  },
  getOpenCodeSetupStatus: {
    state: 'not-configured',
    models: [],
    reasons: [],
    opencodeInstalled: false,
    endpointsEnabled: true,
    providerId: 'gezel',
    configPath: '/tmp/gezel-opencode/opencode.json',
    launchCommand: 'OPENCODE_CONFIG=/tmp/gezel-opencode/opencode.json opencode',
    plugin: {
      state: 'not-installed',
      path: '/tmp/opencode-config/plugins/gezel.js',
      canInstall: false,
      canRemove: false,
      canReplace: false,
    },
    bridge: { baseUrl: 'http://127.0.0.1:21435/v1', listening: true, port: 21435 },
    canConfigure: false,
    canRemove: false,
    canRepair: false,
  },
  getVSCodeSetupStatus: {
    state: 'not-configured',
    models: [],
    reasons: [],
    vscodeInstalled: false,
    endpointsEnabled: true,
    providerId: 'customendpoint',
    profiles: [
      {
        id: 'code:default',
        label: 'Default profile',
        product: 'code',
        configPath: '/tmp/Code/User/chatLanguageModels.json',
      },
    ],
    configPath: '/tmp/Code/User/chatLanguageModels.json',
    launchCommand: 'code',
    bridge: { baseUrl: 'http://127.0.0.1:24567/v1', listening: true, port: 24567 },
    canConfigure: false,
    canRemove: false,
    canRepair: false,
  },
  getPiSetupStatus: {
    state: 'not-configured',
    models: [],
    reasons: [],
    piInstalled: false,
    endpointsEnabled: true,
    providerId: 'gezel',
    configPath: '/tmp/gezel-pi/models.json',
    extensionPath: '/tmp/gezel-pi/gezel.js',
    extension: {
      state: 'not-installed',
      path: '/tmp/pi-agent/extensions/gezel.js',
      canInstall: false,
      canRemove: false,
      canReplace: false,
    },
    launchCommand: 'pi -e /tmp/gezel-pi/gezel.js',
    bridge: { baseUrl: 'http://127.0.0.1:24680/v1', listening: true, port: 24680 },
    canConfigure: false,
    canRemove: false,
    canRepair: false,
  },
  getLlamaCppContextSizing: { policy: 'adaptive' },
  getLlamaCppQuarantine: { entries: [], strikeThreshold: 3 },
  getLlamaCppBackendHealth: {},
  getModelContextOverrides: { overrides: {} },
  // Copilot is an on-demand install, so most gates read this rather than a
  // stored token. Default to installed so tests that predate the gating keep
  // seeing the provider offered.
  getCopilotStatus: {
    available: true,
    source: 'managed',
    managed: 'current',
    installedVersion: '1.0.7',
    pinnedVersion: '1.0.7',
    updateAvailable: false,
  },
  getChatSessionInflight: { inflight: null },
  getMemoryProfile: {
    platform: 'darwin',
    totalRamBytes: 128_000_000_000,
    gpuVramBytes: null,
    source: 'darwin-unified',
    usableBytes: 112_000_000_000,
  },
  getMachineMemoryUsage: {
    kind: 'unified',
    totalBytes: 128_000_000_000,
    usedBytes: 48_000_000_000,
    gezelBytesEstimated: 12_000_000_000,
    gezelBytesObserved: 12_000_000_000,
    gezelInfraBytes: 2_000_000_000,
    gezelModelWeightsBytes: 8_000_000_000,
    gezelModelCacheBytes: 2_000_000_000,
    engineReservedBytes: 10_000_000_000,
    engineBudgetBytes: 76_800_000_000,
    enginePools: {
      kind: 'unified',
      vramBytes: 0,
      ramShareBytes: 76_800_000_000,
      fastBytes: 76_800_000_000,
    },
    residentModels: [],
    gezelEngineProcessCount: 1,
    orphanedGezelEngineProcessCount: 0,
    otherBytes: 36_000_000_000,
    cachedBytes: 0,
    freeBytes: 80_000_000_000,
    sampledAt: '2026-07-29T12:00:00.000Z',
    source: 'system-memory',
    deviceNames: [],
  },
  checkModelDownloadSpace: {
    known: true,
    ok: true,
    freeBytes: 80_000_000_000,
    requiredBytes: 4_000_000_000,
    storageLocation: 'Gezel model storage',
  },
  getQueueStatus: {
    providers: {},
    taskRunner: { pendingCount: 0, pendingByGezel: {}, pendingByProject: {} },
    sessions: [],
    cache: [],
    at: '',
  },
  getCacheStats: { providers: [] },
  getMeesterStatus: {
    report: null,
    budget: { runsToday: 0, maxRunsPerDay: 4, lastRunAt: null },
    running: false,
  },
  getUsage: { providers: {} },
  getGezelGrowth: {
    state: {
      version: 1,
      level: 1,
      xp: 0,
      signals: { memoryXp: 0, lessonsXp: 0, taskXp: 0, consultXp: 0 },
      adoptedTraits: [],
      declinedProposals: [],
      unlockedCosmetics: [],
    },
    nextLevelXp: 100,
    activeTraits: [],
    driftedTraitIds: [],
  },
  // The desktop app on its own: no account exists and none is required.
  'accounts.getSignInState': {
    accountsRequired: false,
    setupRequired: true,
    setupCodeAvailable: false,
  },
};

/**
 * The client's sub-clients (`api.accounts.signOut()`), mocked one level down
 * the same way. Their defaults are keyed `subClient.method` above. Without
 * this a sub-client read as a bare vi.fn(), and its methods as undefined.
 */
const SUB_CLIENTS = new Set<string>([
  'taskInputs',
  'officeIntegrations',
  'retrieval',
  'issueTriage',
  'accounts',
] satisfies (keyof GezelClient)[]);

function lazyMocks(initial: Record<PropertyKey, unknown>, subClient?: string) {
  return new Proxy(initial, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (subClient === undefined && typeof prop === 'string' && SUB_CLIENTS.has(prop)) {
        target[prop] = lazyMocks({}, prop);
        return target[prop];
      }
      // Lazily create a vi.fn() that resolves with the default response
      // for this method (or an empty object for unknown methods; a listed
      // `null` stays null, for "nothing yet" answers). The
      // first read installs it so subsequent reads return the same fn,
      // letting tests configure it after the fact via vi.mocked(api.x).
      const key = subClient === undefined ? prop : `${subClient}.${String(prop)}`;
      const fn = vi
        .fn()
        .mockResolvedValue(key in DEFAULT_RESPONSES ? DEFAULT_RESPONSES[key as string] : {});
      target[prop] = fn;
      return fn;
    },
  });
}

export function createMockApi(overrides: MockApi = {}): MockApi {
  return lazyMocks({ ...overrides }) as MockApi;
}
