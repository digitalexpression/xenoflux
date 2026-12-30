// View models returned by the local API. The server builds them from the
// engine (or synthetic demo data); screens render them without re-deriving
// eligibility, labels or task association.

export type Side = 'a' | 'b';
export type ComparisonLabel = 'different' | 'same' | 'cannot-compare' | 'not-applicable';
export type ExactState =
  | 'changed' | 'added' | 'removed' | 'identical'
  | 'partial' | 'unknown' | 'unavailable' | 'redacted' | 'not-applicable';
export type StatusKind = 'success' | 'warning' | 'error' | 'neutral';

export interface Info {
  mode: 'engine' | 'demo';
  version: string;
  features: { runs: boolean; copy: boolean; create: boolean; clientControls: boolean; profileEdits: boolean };
  activeJobs?: { id: string; kind: 'comparison' | 'review'; task: string; profiles: string[]; href: string }[];
  maxActiveJobs?: number;
  activeRun: { id: string; task: string; profiles: [string, string]; href: string } | null;
}

export interface Counts { different: number; same: number; cannotCompare: number }

export interface ProfileRef { name: string; meta?: string }

/* Landing */
export interface Overview {
  profileCount: number;
  readyToRun: number;
  sessions: { status: 'ready' | 'reading' | 'partial' | 'none'; text: string };
  runs: { available: boolean; text: string };
  setups: { text: string };
  recent: RecentItem[];
}
export interface RecentItem { kind: 'task' | 'setup' | 'saved'; title: string; meta: string; href: string }

/* Profiles */
export type ProfileClient = 'codex' | 'claude-code' | 'copilot';
export type ClientState = 'running' | 'not-running' | 'unknown' | 'unavailable';
export interface ClientInfo { state: ClientState; text: string }
export interface ProfileCard {
  name: string;
  client?: ProfileClient;
  accountCheck?: boolean;
  folder: string | null;
  account?: { label: string; lastChecked: boolean };
  accountScope?: 'per-root' | 'shared' | 'unverified';
  accountIndependence?: 'not verified';
  setup?: { command: string; executable: string; configRoot: string; rootMode: 'explicit'; version: string };
  isDefault: boolean;
  state: 'ready' | 'unbound' | 'unavailable';
  reason: string | null;
  signIn: string;
  accountFinding?: { state: 'signed-in' | 'signed-out' | 'saved' | 'unverified' | 'unchecked'; lastChecked: boolean };
  binding: string;
  repositories?: string[];
  summary: string;
  cli: ClientInfo;
  desktop: ClientInfo;
  clientActions: ClientAction[];
  moreMenu: MenuAction[] | null;
}
export interface ClientAction { id: string; label: string; kind?: 'primary' | 'secondary'; conflict?: ClientConflict; appKey?: string; runId?: string }
export interface ClientConflict { title: string; body: string }
export interface MenuAction { id: 'copy' | 'binding' | 'rename' | 'remove'; label: string; detail?: string; disabledReason?: string }
export interface NativeAppEntry {
  client: 'claude' | 'copilot'; name: string; status: 'available' | 'unavailable';
  appKey?: string; version?: string; build?: string; reason?: string; sessionNavigation?: 'available' | 'unavailable';
}
export interface NativeAppsView { apps: NativeAppEntry[] }
export interface NativeAppOpenResult { status: 'opened' | 'link-opened'; message: string }
export interface ProfilesView { profiles: ProfileCard[]; copySources?: Record<ProfileClient, string[]>; notes: string[]; simulated: boolean }
export interface ProfileAccountUpdate {
  account: NonNullable<ProfileCard['account']> | null;
  accountFinding: NonNullable<ProfileCard['accountFinding']>;
  signIn?: ProfileCard['signIn'];
  accountScope?: ProfileCard['accountScope'];
  setupVersion?: string;
  signInAction?: ClientAction | null;
}
export interface NativeSigninAttempt {
  id: string;
  client: 'claude-code' | 'copilot';
  profileName: string;
  accountScope: 'per-root' | 'shared';
  state: 'starting' | 'waiting-for-browser' | 'verifying' | 'completed' | 'failed' | 'cancelled' | 'timed-out' | 'uncertain';
  browserUrl?: string;
  deviceCode?: string;
  message: string;
}
export interface ClientActionResult { status: StatusKind; message: string; profile?: ProfileCard }

/* Setup comparison */
/** Ordered summary text; a part with a side is shown in that profile's colour on Different items. */
export interface SummaryPart { text: string; side?: Side }
export interface ValueBox { side: Side; label: string; value: string; mono?: boolean }
export interface DiffLine { kind: ' ' | '-' | '+' | '~'; text: string }
export interface SourceRow { side: Side | 'both'; where: string; scope: string; status: string }
export interface Fact { label: string; value: string }
export interface SetupItem {
  id: string;
  name: string;
  category: string;
  scope: string;
  label: ComparisonLabel;
  exactState: ExactState;
  exactText: string;
  reviewKey?: string;
  /** Opaque digest of what was read on each side. */
  revision?: Record<Side, string>;
  reason?: string;
  summary: SummaryPart[];
  detail: {
    values?: ValueBox[];
    diff?: DiffLine[];
    note: string;
    sources: SourceRow[];
    facts: Fact[];
    evidence?: SetupItem[];
  };
  actions: { copy?: { from: Side; label: string; href: string }; packageHref?: string; guidance?: string[] };
}
export interface SetupGroup { id: string; label: string; items: SetupItem[]; counts: Counts; meta: string; hiddenSame: number }
export interface CoverageRow { area: string; a: string; b: string }
export interface SetupChoice {
  key: string; name: string; client: ProfileClient; label: string; available: boolean; reason: string | null;
}
export interface SetupOptions { choices: SetupChoice[]; warnings: string[] }
export interface SetupSourceFile { path: string; status: string; preview: string | null; note: string | null }
export interface SetupSourceItem {
  id: string; name: string; category: string; scope: string; origin: string; status: string; revision?: string;
  value: string | null; valueStatus: string; note: string;
  sources: { where: string; scope: string; status: string }[];
  facts: Fact[]; files: SetupSourceFile[];
}
export interface SetupInventoryGroup { id: string; label: string; coverage: string; items: SetupSourceItem[] }
export interface SetupInventory { status: string; warnings: string[]; coverage: Fact[]; groups: SetupInventoryGroup[] }
export interface SetupInspection {
  profile: ProfileRef & { client: ProfileClient }; project: string | null; readAt: string; inventory: SetupInventory;
}
export type SetupReading = Pick<SetupSourceItem, 'name' | 'category' | 'scope' | 'status'> & { group: string };
export interface SetupComparison {
  capturedAt?: string;
  observations?: Record<Side, SetupReading[]>;
  a: ProfileRef;
  b: ProfileRef;
  project: string | null;
  readAt: string;
  counts: Counts;
  limits: { text: string; coverage: CoverageRow[] } | null;
  groups: SetupGroup[];
  separate?: { reason: string; a: SetupInventory; b: SetupInventory };
  copyHref?: string;
  blocked?: string;
}
export interface SkillFile {
  path: string;
  label: ComparisonLabel;
  exactText: string;
  summary: SummaryPart[];
  diff?: DiffLine[];
  statement?: string;
  only?: { side: Side; lines: string[] };
}
export interface SkillDetail {
  name: string;
  source?: string;
  label: ComparisonLabel;
  a: ProfileRef;
  b: ProfileRef;
  coverage: string;
  toolsNote: string;
  files: SkillFile[];
  copy: { label: string; aToB: string; bToA: string; href: string } | null;
}

/* Sessions */
export type HistoryState = 'complete' | 'partial' | 'unknown';
export interface SessionRow {
  key: string;
  vendor?: NativeClientId;
  timestamp?: number;
  model?: string;
  turnCount?: number;
  promptGroup?: string;
  prompt?: string;
  reply?: string;
  durationMs?: number;
  durationBasis?: string;
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  tokenBasis?: string;
  toolCount?: number;
  errorCount?: number;
  changeCount?: number;
  compactionCount?: number;
  checkCount?: number;
  eventKinds?: string[];
  eventCount?: number;
  outcome?: string;
  title: string;
  profile: string;
  client: 'cli' | 'desktop' | 'unknown';
  clientText: string;
  project: string;
  recordedAt: string;
  turns: string;
  history: HistoryState;
  historyText: string;
  startedHere?: { reportHref: string };
}
export interface SessionsView {
  sessions: SessionRow[];
  sources?: { vendor: NativeClientId; profile: string }[];
  profiles: string[];
  partial: { text: string; help: string } | null;
  truncated: boolean;
}
export type AssociationBasis = 'recorded' | 'recorded-later-differ' | 'user-declared' | 'unknown';
export interface AssociationView {
  basis: Exclude<AssociationBasis, 'user-declared'>;
  title: string;
  text: string;
  suggestedVariables: string[];
  sides: { a: SessionRow; b: SessionRow };
}
export interface CompareRequest {
  left: string;
  right: string;
  sameTask?: string;
  variables?: string[];
}

/* Report */
export interface ReportSide {
  side: Side; profile: string; client: string; time: string; session: string;
  nativeClient?: NativeClientId | null;
  provenance?: { basis: string; profileName?: string; surface?: string; rootMode?: 'implicit' | 'explicit'; executionLocation?: string } | null;
  permissions?: { requested: string | null; sent: string | null; confirmed: string | null; observed: string | null } | null;
  autoTurns?: { turnId: string; models: string[] }[] | null;
}
export interface Condition {
  name: string;
  label: ComparisonLabel;
  a: string;
  b: string;
  intent: 'intended' | 'not-marked' | null;
}
export interface ReplayEvent {
  role?: string;
  id: string;
  sessionId: string;
  turnId: string | null;
  kind: string;
  label: string;
  timestamp: string | null;
  timestampSource?: 'native' | 'observed';
  sourceLine: number | null;
  body?: string | null;
  bodyStatus: 'included' | 'omitted' | 'truncated' | 'unavailable';
  bodyReason?: string;
  callId?: string;
  relatedEventId?: string;
  linkStatus?: string;
  childSessionIds?: string[];
  sourceLines?: number[];
  status?: string;
  contentOmitted?: boolean;
}
export interface ReplaySession {
  id: string;
  parentId: string | null;
  cwd?: string;
  depth?: number;
  status: string;
  reason?: string | null;
  source: { fingerprint: string | null; path?: string | null };
  limits?: { kind?: string; message?: string; omitted?: number }[];
  events: ReplayEvent[];
}
export interface SessionReplay {
  schemaVersion: 1;
  kind: 'session-replay';
  sessions: ReplaySession[];
  limits?: string[];
}
export interface SkillSourceTime {
  schemaVersion: 1;
  nativeEvent: { source: 'event.timestamp'; clock: 'producer-reported'; unixNano: string | null };
  otlpEvent: { source: 'timeUnixNano'; clock: 'otlp-event'; unixNano: string | null };
  otlpObserved: { source: 'observedTimeUnixNano'; clock: 'otlp-observed'; unixNano: string | null };
  clockRelationship: 'unknown';
}
export type SkillSourceReference =
  | { kind: 'file-line'; line: number; itemId: string | null; source: string | null }
  | { kind: 'structured-selection'; source: string }
  | { kind: 'native-telemetry'; source: string | null; observationId: string | null; invocationType: string | null;
      sourceTime: SkillSourceTime | null; timestampNs: string | null; timestamps: { clock: string; source: string; iso: string }[] }
  | { kind: 'unavailable' };
export interface SessionInspection {
  providerEvidence?: { title: string; note: string; area?: 'context'; rows: { label: string; value: string; detail?: string }[] }[];
  contextSamples?: { agentId: string | null; turnId: string | null; recordedAt: string | null; sourceLine: number | null;
    inputTokens: number; contextWindow: number }[];
  outcomeStatus?: string;
  checkCount?: number;
  ref: string; title: string; profile: string; client: string | null; sessionId: string | null;
  mode: string; sourceKind: string; surface: string | null; readContext: string | null; setupHref: string | null;
  savedAt: string | null; frozen: boolean; exportHref: string; execution: { state: string; text: string };
  coverage: { name: string; state: string; note?: string }[]; replay: SessionReplay | null;
  settings: { name: string; requested: string | null; sent: string | null; confirmed: string | null; observed: string | null }[];
  turns: { agentId: string | null; turnId: string | null; model: string | null; effort: string | null; recordedAt: string | null; sourceLine: number | null; source: string }[];
  workflow: { counters: { input: number | null; cachedInput: number | null; output: number | null; reasoning: number | null; total: number | null };
    durationMs: number | null; timingNote: string; usageNote: string; coverageNote: string };
  agents: { id: string; name: string; durationMs: number | null; timingNote: string; usageNote: string;
    counters: SessionInspection['workflow']['counters'] }[];
  skills: { name: string; observations: { kind: string; agentId: string | null; turnId: string | null; sourceLine: number | null;
    sourceRef: SkillSourceReference }[] }[];
  compactions: { sessionId: string; eventId: string; label: string }[]; limits: string[];
}
export type SessionHarnessEvidence = Pick<SessionInspection, 'settings' | 'turns' | 'skills' | 'compactions' | 'setupHref' | 'mode' | 'coverage'
  | 'contextSamples' | 'outcomeStatus' | 'checkCount' | 'providerEvidence'>;
export interface CommandOutputEvidence {
  requestedMode: string; sentMode: string | null; observedMode: string | null;
  status: 'unknown' | 'deviated'; reason: string; unlinkedCommandResults: number | null;
  wrapper: { beforeSha256: string | null; taskEndSha256: string | null };
  originalsRetained: boolean;
  observations: {
    id: string; kind: 'native' | 'read'; operation: string | null; mode: string | null;
    status: 'linked' | 'unknown' | 'deviated'; exitCode: number | null;
    raw: { bytes: number; sha256: string } | null; returned: { bytes: number; sha256: string } | null;
    read: { logId: string; first: number | null; last: number | null } | null;
    native: { agentId: string; turnId: string; itemId: string; sourceLine: number } | null;
  }[];
}
export interface SessionControlsComparison {
  commandOutput?: Record<Side, CommandOutputEvidence | null>;
  schemaVersion: 1;
  basis: 'retained-evidence';
  requested: { kind: string; label: string; text: string };
  recorded: { kind: string; label: string; text: string };
  rows: { id: string; name: string; group: 'model' | 'harness' | 'inputs';
    stage: 'requested' | 'sent' | 'confirmed' | 'observed' | null;
    status: 'same' | 'different' | 'unknown' | 'not-comparable'; a: string; b: string; note: string }[];
  limits: string[];
}
export interface CheckResult { status: StatusKind; text: string }
export interface VerificationCell { side: Side; profile: string; claim: string; checks: CheckResult[]; executionFailures?: string[] }
export interface CheckInspection {
  id: string;
  name: string;
  status: string;
  exitCode: number | null;
  origin: string;
  definitionFingerprint: string | null;
  definition: { command: string | null; purpose: string | null; timeoutMs: number | null; passCondition: string | null };
  execution: { startedAt: string | null; elapsedMs: number | null; workspaceFingerprint: string | null };
  output: { stdout: string | null; stderr: string | null; status: 'retained' | 'omitted' | 'unavailable'; truncated: boolean };
  detailNote: string | null;
}
export interface CheckAssessmentRow {
  id: string;
  name: string;
  definitionMatch: 'same' | 'different' | 'unknown' | 'one-sided';
  a: CheckInspection | null;
  b: CheckInspection | null;
}
export interface MeasureRow { name: string; a: string; b: string; caveat?: string; scope?: { a: string; b: string }; basis?: 'provider-submission' }
export interface AgentMeasurement {
  id: string;
  parentId: string | null;
  name: string;
  role: string;
  durationMs: number | null;
  timingNote: string;
  counters: { input: number | null; cachedInput: number | null; output: number | null; reasoning: number | null; total: number | null };
  usageNote: string;
}
export interface TokenCounters {
  input: number | null;
  cachedInput: number | null;
  output: number | null;
  reasoning: number | null;
  total: number | null;
}
export interface ReportedUsage {
  scope: string;
  note: string;
  counters: Record<'input' | 'uncachedInput' | 'cacheRead' | 'cacheWrite' | 'output' | 'reasoning' | 'total', number | null>;
}
export interface WorkflowMeasurement {
  durationMs: number | null;
  timingNote: string;
  counters: TokenCounters;
  usageStatus: 'validated' | 'partial' | 'unvalidated' | 'unavailable';
  usageNote: string;
  coverageNote: string;
  runnerDurationMs: number | null;
}
export interface Report {
  usageComparison?: {
    status: 'comparable' | 'incompatible' | 'unavailable';
    reason: string;
    a: ReportedUsage | null; b: ReportedUsage | null;
    inputDelta: number | null; inputPercentDelta: number | null;
  };
  sessionControls?: SessionControlsComparison;
  sessionHarness?: Record<Side, SessionHarnessEvidence>;
  ref: string;
  progressHref?: string;
  title: string;
  breadcrumb: string;
  saved: { recordedAt: string; savedAt: string; notInReport: string[] } | null;
  retained?: boolean;
  a: ReportSide;
  b: ReportSide;
  replay?: { a: SessionReplay | null; b: SessionReplay | null } | null;
  replayRootContext?: { a: { model: string; effort: string; requestedModel: string | null; requestedEffort: string | null };
    b: { model: string; effort: string; requestedModel: string | null; requestedEffort: string | null } };
  attempt?: { title: string; text: string; notStarted: boolean; cells: {
    side: Side; profile: string; state: 'not-started' | 'completed' | 'partial' | 'failed' | 'unknown'; text: string; detail: string;
  }[] };
  association: { basis: AssociationBasis; title: string; text: string };
  counts: Counts;
  summaryLine: string;
  behaviorFindings?: { id: string; title: string; note: string; cells: {
    side: Side; profile: string; text: string; steps: { id: string; text: string; sourceLine: number | null }[];
  }[] }[];
  conditions: { scopeNote?: string; rows: Condition[]; allRows?: Omit<Condition, 'intent'>[]; footer: string; all: Fact[]; setupHref: string | null };
  limits: string[];
  verification: { cells: VerificationCell[]; rows?: CheckAssessmentRow[]; none: boolean; reviews: { text: string; href: string | null } };
  timeTokens: { rows: MeasureRow[]; footer: string };
  overview?: MeasureRow[];
  agentMeasurements?: { a: AgentMeasurement[]; b: AgentMeasurement[] };
  workflowMeasurements?: { a: WorkflowMeasurement; b: WorkflowMeasurement };
  reportedUsage?: Record<Side, ReportedUsage | null>;
  outcome: { scopeNote?: string; summary: string; cells?: string[]; files: { path: string; a: string; b: string; category?: 'tracked' | 'ignored' | 'mixed' | 'observed' }[]; code: string | null;
    patches?: Record<Side, { status: string; text: string | null; note: string; sourceCommit: string | null }> };
  cliCommand: string;
}
/* Reviews */
export interface ReviewCard {
  kind: 'human' | 'ai';
  reviewer: string;
  verdict: 'positive' | 'negative' | 'mixed' | 'inconclusive';
  prefers: string;
  quote: string;
  basedOn: { text: string; href: string | null }[];
  date: string;
  earlier: { verdict: string; quote: string; date: string } | null;
}
export interface ReviewTopic { title: string; scope?: string; meta: string; disagreement: string | null; reviews: ReviewCard[]; notReviewed: boolean }
export interface ReviewsView {
  ref: string;
  title: string;
  canPrepare?: boolean;
  canImport?: boolean;
  hasReviews?: boolean;
  reviewOptions?: ReviewTaskOptions;
  reviewTasks?: ReviewTaskSummary[];
  reviewGroups?: ReviewGroupSummary[];
  topics: ReviewTopic[];
  consistency: string;
  checksAfter: { status: StatusKind; text: string; by: string }[];
}
export interface ReviewPreviewView {
  token: string;
  title: string;
  evidenceFingerprint: string;
  claimScopes: string[];
  evidenceRefCount: number;
  topics: ReviewTopic[];
  disagreement: string | null;
  consistency: string;
}
export interface SavedReviewView { ref: string; title: string }
export type ReviewTaskState = 'prepared' | 'starting' | 'running' | 'waiting-for-user' | 'completed'
  | 'failed' | 'cancelled' | 'interrupted' | 'uncertain';
export interface ReviewTaskWorkspaceOption { path: string; profile?: string; client?: NativeClientId; available: boolean }
export interface ReviewTaskOptions {
  profiles: RunProfileOption[];
  workspaces: ReviewTaskWorkspaceOption[];
  prompt: string;
  implementationPrompt?: string;
  harnessPrompt?: string;
  includeRecordedContent: boolean;
  defaults: { timeoutMs: number | null };
}
export interface ModelCatalogModel {
  id: string; model: string; displayName: string | null; hidden: boolean | null; isDefault: boolean | null;
  supportedReasoningEfforts: null | { reasoningEffort: string; description: string | null }[];
  defaultReasoningEffort: string | null; selectable?: boolean;
}
export interface ModelCatalogSnapshot {
  status: 'ready' | 'unavailable' | 'cancelled'; source: 'codex-model/list' | 'claude-agent-sdk/initialize' | 'copilot-models.list' | 'native-catalog';
  permissionModes?: PermissionMode[];
  capabilities?: { permissionModes?: PermissionMode[] };
  auto?: { defaultTier: string; tiers: { id: string; displayName: string; type: string; enabled: boolean; visible: boolean }[] };
  models: ModelCatalogModel[]; scope: Record<string, unknown> | null;
  discoveredAt: string | null; expiresAt: string | null; reason?: string; generation?: number;
}
export type PermissionMode = 'read-only' | 'workspace-write' | 'default' | 'acceptEdits' | 'plan' | 'manual' | 'assisted';
export interface ExecutionSelection { model?: string; reasoningEffort?: string; permissionMode?: PermissionMode; route?: string }
export interface ReviewTaskRequest {
  client?: NativeClientId;
  execution?: ExecutionSelection;
  profile: string;
  cwd?: string;
  prompt: string;
  includeRecordedContent: boolean;
  implementation?: boolean;
  implementationReviewId?: string;
  priorities?: string;
  includeCheckOutput?: boolean;
  timeoutMs: number | null;
}
export interface ReviewPacketPreview { packet: string; overlap: ('A' | 'B')[]; limitations: string[] }
export interface ReviewTaskPreview {
  ready: boolean;
  previewToken: string | null;
  blocked: { title: string; reason: string } | null;
  title: string;
  profile: string;
  client?: NativeClientId;
  surface?: 'cli'; executionLocation?: 'local'; rootMode?: 'explicit' | 'implicit';
  cwd: string;
  prompt: string;
  effectivePrompt: string;
  includeRecordedContent: boolean;
  executable: string;
  model: string | null;
  reasoningEffort: string | null;
  timeoutMs: number | null;
  inputs: { name: string; path: string; bytes: number; sha256: string; source: string }[];
  contentChoice: string;
  implementation?: ReviewPacketPreview;
  harness?: ReviewPacketPreview;
  summary: string;
  limits: string[];
  willDo: string[];
  never: string[];
  simulated: boolean;
}
export interface ReviewTaskSummary {
  id: string; status: ReviewTaskState; createdAt: string; profile: string; summary: string; client?: NativeClientId;
  stage?: 'implementation' | 'harness';
  implementationReviewId?: string;
  canReviewHarness?: boolean;
  execution?: ExecutionSelection; observedModel?: string | null; observedEffort?: string | null;
}
export interface ReviewTaskSummaries { tasks: ReviewTaskSummary[] }
export interface ReviewTaskPendingRequest {
  requestId: string;
  method: string;
  params: Record<string, unknown>;
  item?: Record<string, unknown> | null;
}
export interface ReviewRecommendation<AdditionalVerdict extends string = never> {
  verdict: 'candidate-1' | 'candidate-2' | 'neither' | 'unclear' | AdditionalVerdict;
  reason: string;
  citations: string[];
}
export interface ReviewTaskView {
  id: string;
  client?: NativeClientId | null;
  context?: { surface: string; rootMode: string; executionLocation: string };
  nativeReference?: { client: NativeClientId; jobId: string; profileId: string; sessionId: string | null;
    turnId: string | null; itemId: string | null; requestId: string | null } | null;
  threadId: string | null;
  turnId: string | null;
  status: ReviewTaskState;
  phase: string;
  createdAt: string;
  updatedAt: string;
  profile: string;
  cwd: string;
  reportRef: string;
  title: string;
  nativeSettings: Record<string, unknown> | null;
  execution?: ExecutionSelection;
  sourceRef?: string | null;
  sourceEvidenceFingerprint?: string | null;
  frozenPrompt?: string | null;
  inputFingerprint?: string | null;
  promptSha256?: string | null;
  includeRecordedContent?: boolean;
  response: { status: 'complete' | 'partial' | 'unavailable'; text: string | null; reason?: string; threadId: string | null; turnId: string | null } | null;
  implementation?: {
    packet: string | null;
    limitations: string[];
    recommendation: ReviewRecommendation<'both'> | null;
    note: string;
  };
  implementationReviewId?: string;
  groupId?: string;
  harness?: {
    packet: string | null;
    limitations: string[];
    recommendation: (ReviewRecommendation & { hypotheses: string[]; nextChange: string; inputSavings: 'candidate-1' | 'candidate-2' | null }) | null;
    note: string;
  };
  pendingRequests: ReviewTaskPendingRequest[];
  shutdown: { status: string; groupTerminated: boolean; processStatus?: string | null; exitCode?: number | null } | null;
  error: string | null;
  cancellation: { reason: 'user-cancel' | 'coordinator-shutdown'; requestedAt: string } | null;
  limits: string[];
}
export interface ReviewTaskStartResponse { id: string }
export interface ReviewGroupSummary { id: string; stage: 'implementation' | 'harness'; createdAt: string; reviewers: string[] }
export interface ReviewGroupPreview {
  ready: true; previewToken: string; stage: 'implementation' | 'harness'; title: string; packetSha256: string;
  /** `waitsFor` holds the 1-based numbers of earlier reviewers whose workspace overlaps. */
  reviewers: (ReviewTaskPreview & { waitsFor: number[] })[];
}
export interface ReviewGroupReviewer {
  id: string; number: number; profile: string; client: NativeClientId; cwd: string; execution: ExecutionSelection;
  status: ReviewTaskState | 'queued' | 'not-started';
  recommendation: ReviewRecommendation<'both'> | null;
  note: string | null; error: string | null; pendingRequests: number; hasTask: boolean;
}
export interface ReviewGroupView {
  id: string; stage: 'implementation' | 'harness'; title: string; sourceRef: string; createdAt: string;
  packetSha256: string; implementationReviewId?: string; reviewers: ReviewGroupReviewer[];
  agreement: { status: 'pending' | 'agree' | 'disagree' | 'insufficient'; pending: number; validated: number; total: number };
}
export interface ReviewTaskDecision {
  kind?: 'approve-once' | 'approve-for-session' | 'reject';
  decision?: string | Record<string, unknown>;
  permissions?: Record<string, unknown>;
  scope?: 'turn' | 'session';
  strictAutoReview?: boolean;
  answers?: Record<string, { answers: string[] }>;
}

/* Export and reopen */
export interface ExportPlan {
  href?: string;
  ref: string;
  title: string;
  folder: string;
  name: string;
  files: [string, string];
  included: string[];
  neverIncluded: string[];
  contentFiles: string[];
  replayAvailable?: boolean;
  reviewedEvidence?: boolean;
  privacy: string;
}
export interface ExportResult { warning?: string; recentId?: string; folder: string; files: string[]; contentIncluded: string; replayContentIncluded?: string; reviewPacketFingerprint?: string; reviewPacketRef?: string }
export interface SavedSummary {
  href?: string;
  origin?: 'claude-code-import' | 'copilot-import';
  id: string;
  title: string;
  recordedAt: string;
  savedAt: string;
  kept: { label: string; value: string }[];
  ref: string;
  cliCommand: string;
  sides?: SavedReportsView['recent'][number]['sides'];
}
export interface SavedReportsView { recent: { id: string; title: string; savedAt: string; folder: string; sides?: { side: string; profile: string; state: string; detail: string; checks: string }[] | null }[] }

/* Runs */
export type NativeClientId = 'codex' | 'claude-code' | 'copilot';
export interface ComparisonDefaults {
  execution: Pick<ExecutionSelection, 'model' | 'reasoningEffort' | 'route'>;
  temporary?: TemporarySetup;
}
export interface RunProfileOption { comparisonDefaults?: ComparisonDefaults; name: string; label?: string; client?: NativeClientId; readiness: string; ready: boolean;
  surface?: 'cli'; executionLocation?: 'local'; rootMode?: 'explicit' | 'implicit'; boundRepositories?: string[];
}
export interface RunOptions {
  profiles: RunProfileOption[];
  repositories: { path: string; commit: string }[];
  defaults: { timeMinutes: number; access: string; outputCap: string; outputMiB?: number; program: string; reasoningEffort?: string };
  simulated: boolean;
}
export interface RunAdvanced {
  timeMinutes: number | null;
  outputMiB: number;
  program: string;
  reasoningEffort?: string;
  networkAccess?: boolean;
  approvalsReviewer?: 'user' | 'auto_review';
  autonomous?: boolean;
  /** Draft only: Approvals was never chosen, so the form derives it again. */
  approvalsDefault?: boolean;
  /** Whole minutes from 1 to 60, per command. */
  setupTimeoutMinutes?: number;
  checkTimeoutMinutes?: number;
  setup: { name: string; command: string }[];
}
export interface TemporarySetup {
  instructions?: string;
  workflow?: 'solo' | 'delegated';
  outputMode?: 'conventional' | 'compact';
}
/** Where a draft came from. Reports identify imported sessions, which have no saved inputs. */
export interface TaskOrigin { run?: string; task?: { id: string; revision: number }; report?: string }
export interface SavedTask { id: string; revision: number; title: string; repository: string; commit: string; updatedAt: string }
export interface SavedTasks { tasks: SavedTask[]; unreadable: number }
export interface TaskNote { kind: string; side?: Side; text: string }
export interface TaskDraft {
  source: { kind: 'run' | 'task' | 'sessions'; title: string; savedAt: string | null; href?: string };
  request: RunRequest;
  changes: TaskNote[];
  missing: TaskNote[];
}
export interface TaskCommandSuggestion { name: string; command: string; source: string }
export interface TaskCheckSuggestions { commit: string; checks: TaskCommandSuggestion[]; setup: TaskCommandSuggestion[] }
export interface RunRequest {
  origin?: TaskOrigin;
  temporary?: Partial<Record<Side, TemporarySetup>>;
  clients?: Partial<Record<'a' | 'b', NativeClientId>>;
  execution?: Record<'a' | 'b', ExecutionSelection>;
  task: string;
  criteria?: string;
  files: string;
  fileRulesFormat?: 'lines';
  a: string;
  b: string;
  repository: string;
  commit: string;
  checks: { name: string; command: string }[];
  advanced?: RunAdvanced;
}
export interface RunPreview {
  guidance?: Partial<Record<Side, string>>;
  previewToken: string | null;
  ready: boolean;
  blocked: { title: string; reason: string } | null;
  summary: string;
  limit: string;
  task: string;
  files: string;
  runs: { side: Side; profile: string; text: string; note?: string }[];
  projectTrust?: { profile: string; client?: NativeClientId; paths: string[] }[];
  where: string[];
  checks: string[];
  limits: string[];
  willDo: string[];
  never: string[];
  cliCommand: string;
  simulated: boolean;
}
export interface RunStep { text: string; state: 'done' | 'active' | 'waiting' | 'failed' | 'skipped' }
export interface RunView {
  retryHref?: string | null;
  startedFromHref?: string;
  pendingRequests?: (ReviewTaskPendingRequest & { legId: string; side: 'a' | 'b' })[];
  id: string;
  task: string;
  meta: string;
  state: 'running' | 'finished' | 'finished-partial' | 'check-failed' | 'cancelled' | 'time-limit' | 'interrupted' | 'cannot-tidy' | 'failed';
  stateText: string;
  headline: string;
  elapsed: string;
  timeUsed: number | null;
  columns: { side: Side; profile: string; state: string; failure?: string | null; completion?: string[]; steps: RunStep[] }[];
  sofar: string;
  reportHref: string | null;
  recovery: { facts: string[]; previewToken?: string } | null;
  simulated: boolean;
}

/* Copy and create */
export interface CopyItem {
  id: string;
  name: string;
  kind: string;
  change: string;
  details?: { path: string; action: string; before: string | null; after: string | null; beforeMode: number | null; afterMode: number | null }[];
  note: string;
  selected: boolean;
}
export interface ManualCopyGuidance { id: string; label: string; steps: string[] }
export interface CopyPlan {
  comparisonDefaults?: ComparisonDefaults;
  limitations?: string[];
  client?: ProfileClient;
  executable?: string;
  manualOptions?: ManualCopyGuidance[];
  mode: 'copy' | 'create';
  source: string;
  target: string;
  title: string;
  intro: string;
  origin: string | null;
  items: CopyItem[];
  manual: string[];
  never: string[];
  blocked: { title: string; body: string } | null;
  planToken: string;
  simulated: boolean;
}
export interface CopyResult {
  guidance?: ManualCopyGuidance[];
  status: 'applied' | 'undone';
  title: string;
  changes: string[];
  note: string;
  undo: { id: string; explanation: string } | null;
}

export interface ApiErrorBody { error: { message: string; code: string; details?: unknown } }

export type InstallationObservation =
  | { kind: 'found'; label: string; location: string; version: string | null; identity: string }
  | { kind: 'unavailable'; label: string; reason: string };
export interface SetupObservation {
  inspectHref?: string;
  key: string;
  name: string;
  origin: string;
  kind: 'found' | 'not-found' | 'unavailable' | 'unbound' | 'unsupported';
  label: string;
  location: string | null;
  reason: string;
}
export interface DiscoveryView {
  checkedAt: string;
  scope: string[];
  registry: { kind: 'readable'; reason: null } | { kind: 'blocked'; reason: string };
  clients: {
    client: ProfileClient;
    name: string;
    cli: InstallationObservation;
    desktop: InstallationObservation;
    desktopNote: string;
    setups: SetupObservation[];
  }[];
  attention: SetupObservation[];
  limits: string[];
  simulated: boolean;
}
