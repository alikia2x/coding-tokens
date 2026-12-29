/**
 * Currently active built-in harness names for backward compatibility and enumeration.
 */
export const BUILTIN_HARNESS_NAMES = [
	"codex",
	"dsh",
	"opencode",
	"commandcode",
	"antigravity",
] as const;

export type BuiltinHarnessName = (typeof BUILTIN_HARNESS_NAMES)[number];

/**
 * All known built-in mainstream harnesses.
 */
export const KNOWN_HARNESS_NAMES = [
	"codex",
	"dsh",
	"opencode",
	"commandcode",
	"antigravity",
	"claude",
	"cline",
	"roo",
	"continue",
	"cursor",
	"copilot",
	"aider",
	"windsurf",
	"goose",
	"openhands",
	"gemini",
	"qwen",
	"kimi",
	"vibe",
	"zed",
	"crush",
	"hermes",
	"pi",
	"omp",
	"kilo",
	"openclaw",
	"codebuff",
	"forge",
	"gptme",
	"iflow",
	"mux",
	"factory",
	"amp",
	"kiro",
	"junie",
	"augment",
] as const;

export type KnownHarnessName = (typeof KNOWN_HARNESS_NAMES)[number];

/**
 * Open harness identifier allowing dynamic plugins and future harnesses
 * while retaining IDE autocompletion for known harnesses.
 */
export type HarnessId = KnownHarnessName | (string & {});

/**
 * Backward-compatible harness name type, widened to open HarnessId.
 */
export type HarnessName = HarnessId;

/**
 * Known harness names for backward compatibility and fallback enumeration.
 */
export const HARNESS_NAMES = KNOWN_HARNESS_NAMES;

/**
 * Core harness metadata model conforming to HarnessProvider plugin interface.
 */
export interface HarnessMetadata {
	id: HarnessId;
	displayName: string;
	shortLabel: string;
	color: string;
	description?: string;
	defaultEnabled?: boolean;
}

export {
	getHarnessLabel,
	getHarnessShortLabel,
	HARNESS_LABELS,
	HARNESS_SHORT_LABELS,
} from "./colors";

export interface UsageRecord {
	harness: HarnessName;
	sessionId: string;
	messageId: string;
	turnId?: string;
	/** Marks usage recorded by a subagent. */
	isSubagent?: boolean;
	/** Marks internal review traffic such as Codex guardian reviews. */
	isReview?: boolean;
	/** Parent session id when this record belongs to a subagent session. */
	parentSessionId?: string | null;
	/** Subagent role or nickname (e.g. "explorer", "reviewer"). */
	subagentRole?: string | null;
	/** Subagent type or origin kind (e.g. "thread_spawn", "task"). */
	subagentType?: string | null;
	cwd: string | null;
	model: string;
	/** Original model identifier from the harness log before display normalization. */
	rawModel?: string | null;
	/** Provider-qualified model id kept for price matching. */
	pricingModel?: string | null;
	timestamp: number | null;
	inputTokens: number;
	/** Includes reasoning tokens. */
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** A breakdown of outputTokens, not an additional token count. */
	reasoningTokens: number;
	costUsd: number | null;
	/** Original harness-recorded cost (null when missing/unrecorded or originally estimated). */
	rawCostUsd?: number | null;
	costEstimated: boolean;
}

export interface SourceStateRow {
	fingerprint: string;
	indexedAt: number;
	available: number;
	warnings: string;
}

export interface SourceResult {
	harness: HarnessName;
	records: UsageRecord[];
	warnings: string[];
	available: boolean;
	/** User messages per session id, for top-level sessions only. */
	messages: Map<string, number>;
}

export interface UsageTotals {
	sessions: number;
	messages: number;
	requests: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	reasoningTokens: number;
	costUsd: number;
	estimatedRequests: number;
	unpricedRequests: number;
}

export type SessionDetailLevel =
	| "user_only"
	| "chat_compact"
	| "chat"
	| "chat_tools"
	| "agent"
	| "agent_full";

export const SESSION_DETAIL_LEVELS: Array<{
	value: SessionDetailLevel;
	label: string;
	description: string;
}> = [
	{
		value: "user_only",
		label: "detail.user.label",
		description: "detail.user.description",
	},
	{
		value: "chat_compact",
		label: "detail.replies.label",
		description: "detail.replies.description",
	},
	{
		value: "chat",
		label: "detail.chat.label",
		description: "detail.chat.description",
	},
	{
		value: "chat_tools",
		label: "detail.tools.label",
		description: "detail.tools.description",
	},
	{
		value: "agent",
		label: "detail.agent.label",
		description: "detail.agent.description",
	},
	{
		value: "agent_full",
		label: "detail.full.label",
		description: "detail.full.description",
	},
];

export interface SessionSummary {
	key: string;
	harness: HarnessName;
	sessionId: string;
	title: string;
	cwd: string | null;
	projectName: string;
	models: string[];
	startedAt: number | null;
	lastActivityAt: number | null;
	durationMs: number | null;
	totals: UsageTotals;
	subagentTotals?: UsageTotals;
	combinedTotals?: UsageTotals;
	subagentCount?: number;
	isSubagent: boolean;
	isReview: boolean;
	hasTranscript: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	isLive?: boolean;
}

export interface UsageBucket {
	key: string;
	label: string;
	start: number;
	end: number;
	totals: UsageTotals;
}

export interface BreakdownRow {
	key: string;
	label: string;
	harness?: HarnessName;
	totals: UsageTotals;
}

export interface ProjectSummary {
	cwd: string | null;
	name: string;
	totals: UsageTotals;
	lastActivityAt: number | null;
	harnesses: HarnessName[];
}

export interface OverviewPayload {
	range: { from: number | null; until: number | null };
	totals: UsageTotals;
	previous: UsageTotals | null;
	bucketUnit: "hour" | "day" | "week" | "month";
	buckets: UsageBucket[];
	harnesses: BreakdownRow[];
	models: BreakdownRow[];
	projects: ProjectSummary[];
	recentSessions: SessionSummary[];
	warnings: string[];
	indexedAt: number | null;
}

export interface SessionsPayload {
	sessions: SessionSummary[];
	indexedAt: number | null;
	warnings: string[];
}

export interface HeatmapDay {
	date: string;
	start: number;
	requests: number;
	tokens: number;
	costUsd: number;
	sessions: number;
}

export interface HeatmapPayload {
	from: number;
	until: number;
	days: HeatmapDay[];
	totals: {
		requests: number;
		tokens: number;
		costUsd: number;
		sessions: number;
	};
	maxTokens: number;
}

export interface ProjectReportRow extends ProjectSummary {
	sparkline: number[];
	models: string[];
}

export interface ProjectReportPayload {
	rows: ProjectReportRow[];
	totals: UsageTotals;
	warnings: string[];
}

export interface TokenRates {
	input: number;
	output: number;
	cacheRead: number | null;
	cacheWrite: number | null;
	reasoning: number | null;
}

export type ModelPricingSource =
	| "custom"
	| "custom_alias"
	| "models_dev"
	| "fallback"
	| "recorded"
	| "unpriced";

export interface CustomModelPriceRule {
	model: string;
	mode: "rates" | "alias";
	rates?: TokenRates;
	aliasTarget?: string;
	mergeUsage?: boolean;
	overrideRecorded: boolean;
	note?: string;
	updatedAt: number;
}

export interface PricingSettings {
	autoFetch: boolean;
	endpoint: string;
	cacheTtlHours: number;
	customRules: Record<string, CustomModelPriceRule>;
}

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
	autoFetch: true,
	endpoint: "https://models.dev/api.json",
	cacheTtlHours: 24,
	customRules: {},
};

export interface PricingFetchAttempt {
	timestamp: number;
	trigger: "auto" | "manual";
	endpoint: string;
	status: "ok" | "error";
	httpStatus: number | null;
	durationMs: number;
	modelCount: number | null;
	providerCount: number | null;
	error: string | null;
}

export interface PricingCatalogSummary {
	activeModels: number;
	customModels: number;
	catalogModels: number;
	recordedOnlyModels: number;
	fallbackModels: number;
	unpricedModels: number;
	unpricedRequests: number;
}

export interface PricingCatalogStatus {
	state: "fresh" | "stale" | "missing" | "fetching" | "offline";
	endpoint: string;
	cachePath: string;
	autoFetch: boolean;
	cacheTtlHours: number;
	fetchedAt: number | null;
	expiresAt: number | null;
	modelCount: number;
	providerCount: number;
	lastError: string | null;
	fetching: boolean;
	history: PricingFetchAttempt[];
	summary: PricingCatalogSummary;
}

export interface PricingPayload {
	status: PricingCatalogStatus;
	settings: PricingSettings;
}

export interface PricingCatalogSearchItem {
	key: string;
	provider: string;
	id: string;
	name: string;
	rates: TokenRates | null;
}

export interface ModelPricingMeta {
	source: ModelPricingSource;
	matchedCatalogId: string | null;
	matchedCatalogName: string | null;
	effectiveRates: TokenRates | null;
	catalogRates: TokenRates | null;
	customRule: CustomModelPriceRule | null;
	rawModelIds: string[];
	recordedRequests: number;
	estimatedRequests: number;
	unpricedRequests: number;
}

export interface ModelReportRow {
	model: string;
	provider: string | null;
	harnesses: HarnessName[];
	totals: UsageTotals;
	lastActivityAt: number | null;
	costPerMillionTokens: number | null;
	cacheReadShare: number | null;
	sparkline: number[];
	pricing?: ModelPricingMeta;
}

export interface ModelReportPayload {
	rows: ModelReportRow[];
	totals: UsageTotals;
	warnings: string[];
}

export interface HarnessReportRow {
	harness: HarnessName;
	label: string;
	color?: string;
	available: boolean;
	paths: string[];
	warnings: string[];
	totals: UsageTotals;
	costShare: number;
	tokenShare: number;
	topModels: Array<{ model: string; costUsd: number; tokens: number }>;
	sparkline: number[];
}

export interface HarnessReportPayload {
	rows: HarnessReportRow[];
	totals: UsageTotals;
	warnings: string[];
	indexedAt: number | null;
}

export interface HarnessInfo {
	harness: HarnessName;
	label: string;
	color?: string;
	available: boolean;
	records: number;
	sessions: number;
	paths: string[];
	warnings: string[];
}

export type SyncState =
	| "idle"
	| "discovering"
	| "syncing"
	| "saving"
	| "cancelling"
	| "error";

export interface StatusProgress {
	completed: number;
	total: number;
	unit?: "harnesses" | "sessions";
	activeHarness?: HarnessName;
	activeWorkers?: number;
}

export type AutoUpdateMode = "auto" | "notify" | "off";

export type AppUpdateStage =
	| "idle"
	| "checking"
	| "up-to-date"
	| "available"
	| "downloading"
	| "ready"
	| "applying"
	| "error"
	| "disabled";

export interface AppUpdateState {
	supported: boolean;
	channel: string;
	currentVersion: string;
	latestVersion: string | null;
	stage: AppUpdateStage;
	message: string | null;
	error: string | null;
	progress: number | null;
	bytesDownloaded: number | null;
	totalBytes: number | null;
	checkedAt: number | null;
	releaseUrl: string;
}

export interface StatusPayload {
	ready: boolean;
	indexing: boolean;
	phase: string;
	progress: StatusProgress;
	syncState?: SyncState;
	canCancel?: boolean;
	generation?: number;
	indexedAt: number | null;
	durationMs: number | null;
	error: string | null;
	appVersion?: string;
	desktopPlatform?: string;
	canPickDirectory?: boolean;
	update?: AppUpdateState;
	totals: { sessions: number; records: number };
	harnesses: HarnessInfo[];
	warnings: string[];
	pricingVersion?: number;
	pricing?: {
		state: PricingCatalogStatus["state"];
		fetchedAt: number | null;
		modelCount: number;
		lastError: string | null;
		fetching: boolean;
		unpricedModels: number;
		customRuleCount: number;
	};
}

export interface SyncBatchEvent {
	generation: number;
	harness: HarnessName;
	completedSessions: number;
	totalSessions: number;
	updatedKeys: string[];
	removedKeys: string[];
	sessions: SessionSummary[];
}

export interface SyncDoneEvent {
	generation: number;
	durationMs: number;
	indexedAt: number;
	updatedHarnesses: HarnessName[];
	warnings: string[];
}

export type ToolVerb =
	| "read"
	| "search"
	| "find"
	| "list"
	| "edit"
	| "write"
	| "command"
	| "webSearch"
	| "fetchUrl"
	| "openPage"
	| "subagent"
	| "mcp"
	| "todo"
	| "question"
	| "plan"
	| "skill"
	| "other";

export interface ToolDiffInfo {
	added: number;
	removed: number;
	targetPreview?: string;
	replacementPreview?: string;
	unifiedDiff?: string;
	movePath?: string;
}

export interface ToolSearchMatch {
	filePath: string;
	line?: number;
	text: string;
}

export interface ToolTodoItem {
	id?: string;
	content: string;
	status: "pending" | "in_progress" | "completed" | "cancelled";
	priority?: string;
}

export type ToolCommandKind =
	| "read"
	| "search"
	| "list"
	| "test"
	| "build"
	| "git"
	| "shell";

export interface ToolSubagentRef {
	sessionId?: string;
	harness?: HarnessName;
	role?: string;
	type?: string;
	title?: string;
	prompt?: string;
	message?: string;
	recipient?: string;
	isMessage?: boolean;
}

export interface ToolOperation {
	verb: ToolVerb;
	rawName: string;
	target: string;
	fullTarget?: string;
	meta?: string;
	errorBadge?: string;
	detailKind?:
		| "file_read"
		| "file_write"
		| "file_edit"
		| "search"
		| "command"
		| "subagent"
		| "web"
		| "todo"
		| "mcp"
		| "other";
	filePath?: string;
	lineRange?: string;
	startLine?: number;
	endLine?: number;
	language?: string;
	diff?: ToolDiffInfo;
	contentPreview?: string;
	command?: string;
	commandKind?: ToolCommandKind;
	cwd?: string;
	exitCode?: number;
	outputPreview?: string;
	query?: string;
	scope?: string;
	matchSummary?: string;
	matches?: ToolSearchMatch[];
	todos?: ToolTodoItem[];
	subagent?: ToolSubagentRef;
}

export interface LiveSessionDeltaEvent {
	key: string;
	harness: HarnessName;
	sessionId: string;
	mode: "append" | "replace";
	items: DetailItem[];
	turns: TurnSummary[];
	summary: SessionSummary;
	stats: SessionStats;
	childSessions?: LinkedSessionSummary[];
	subagentTotals?: UsageTotals;
	combinedTotals?: UsageTotals;
	isLive: boolean;
	cursor: string;
	timestamp: number;
}

export interface GenerationMetrics {
	avgTtftMs: number | null;
	p50TtftMs: number | null;
	tokensPerSecond: number | null;
	modelDurationMs: number | null;
	toolDurationMs: number | null;
	measuredToolCalls: number;
	avgToolDurationMs: number | null;
	measuredTurns: number;
}

export type MessageQuoteKind = "quote" | "file" | "review" | "side_question";

export interface MessageQuote {
	kind: MessageQuoteKind;
	/** Quoted text or code snippet. */
	text?: string;
	/** Optional user comment specifically attached to this quote. */
	comment?: string;
	/** Source file path for file or review quotes. */
	filePath?: string;
	/** 1-based inclusive line bounds for file or review quotes. */
	startLine?: number;
	endLine?: number;
	/** Optional label such as a side-question conversation context. */
	label?: string;
}

export type MessageSegment =
	| { type: "text"; text: string }
	| { type: "quote"; quote: MessageQuote };

export interface DetailItem {
	id: string;
	order: number;
	turnId: string;
	role: "user" | "assistant" | "tool" | "system" | "developer" | "other";
	kind: "message" | "reasoning" | "tool_call" | "tool_result" | "other";
	phase: "final" | "intermediate" | "unknown";
	text: string | null;
	segments?: MessageSegment[];
	name: string | null;
	inputText: string | null;
	outputText: string | null;
	toolCallId: string | null;
	category: "command" | "read" | "write" | "other" | null;
	status: string | null;
	operations?: ToolOperation[];
	timestamp: number | null;
	durationMs?: number | null;
	truncated: boolean;
}

export interface TurnSummary {
	id: string;
	index: number;
	startedAt: number | null;
	endedAt: number | null;
	durationMs?: number | null;
	ttftMs?: number | null;
	modelDurationMs?: number | null;
	toolDurationMs?: number | null;
	tokensPerSecond?: number | null;
	requests: number;
	totals: UsageTotals;
	models: string[];
}

export interface LinkedSessionSummary {
	key: string;
	harness: HarnessName;
	sessionId: string;
	title: string;
	isSubagent: boolean;
	isReview: boolean;
	subagentRole?: string | null;
	subagentType?: string | null;
	startedAt: number | null;
	lastActivityAt: number | null;
	totals: UsageTotals;
	hasTranscript: boolean;
}

export interface SessionDetailPayload {
	summary: SessionSummary;
	stats: SessionStats;
	level: SessionDetailLevel;
	items: DetailItem[];
	turns: TurnSummary[];
	totalItems: number;
	truncated: boolean;
	warnings: string[];
	parentSession?: LinkedSessionSummary | null;
	childSessions?: LinkedSessionSummary[];
	subagentTotals?: UsageTotals;
	combinedTotals?: UsageTotals;
}

export interface SearchSessionResult {
	key: string;
	harness: HarnessName;
	sessionId: string;
	title: string;
	projectName: string;
	cwd: string | null;
	models: string[];
	lastActivityAt: number | null;
	costUsd: number;
	score: number;
	snippet?: string | null;
}

export interface SessionsSearchPayload {
	query: string;
	keys: string[];
	snippets: Record<string, string>;
}

export interface SearchPayload {
	query: string;
	sessions: SearchSessionResult[];
	projects: Array<{
		cwd: string | null;
		name: string;
		sessions: number;
		costUsd: number;
	}>;
	models: Array<{ model: string; costUsd: number; requests: number }>;
	harnesses: Array<{ harness: HarnessName; sessions: number; costUsd: number }>;
}

export type BatchExportOrganization =
	| "flat"
	| "harness"
	| "date"
	| "project"
	| "custom";

export interface BatchSessionExportResult {
	directory: string;
	outputPath: string;
	zipPath?: string;
	filename: string;
	bytes: number;
	filesWritten: number;
	skippedCount: number;
	warnings: string[];
}

export interface ApiError {
	error: string;
}

export interface RefreshPayload {
	started: boolean;
	status: StatusPayload;
}

export interface SessionExportOptions {
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	includeSubagents?: boolean;
	scopeSubagentsToRange?: boolean;
	turnStart?: number;
	turnEnd?: number;
}

export interface SessionExportResult {
	path: string;
	filename: string;
	bytes: number;
	filesWritten?: number;
	subagentCount?: number;
}

export interface PricingCatalogSearchPayload {
	items: PricingCatalogSearchItem[];
}

export interface DialogDirectoryPayload {
	supported: boolean;
	path: string | null;
	cancelled: boolean;
}

export interface DialogRevealPayload {
	ok: boolean;
}

export interface FilePreviewPayload {
	path: string;
	resolvedPath: string;
	content: string;
	truncated: boolean;
	lineCount: number;
	sizeBytes: number;
	binary: boolean;
}

export type ExploreMetric = "tokens" | "cost" | "requests" | "sessions";
export type ExploreDimension = "harness" | "project" | "model";
export type ExploreBreakdown = ExploreDimension | "none";
export type ExploreBucket = "hour" | "day" | "week" | "month";
export type ExploreBucketSetting = ExploreBucket | "auto";
export type ExploreMode = "time" | "dimension";
export type SessionContentWidth = "narrow" | "standard" | "wide" | "full";

export interface ExplorePoint {
	label: string;
	value: number;
}

export interface ExploreSeries {
	key: string;
	label: string;
	points: ExplorePoint[];
	totals: UsageTotals;
}

export interface ExploreRow {
	key: string;
	label: string;
	totals: UsageTotals;
}

export interface ExplorePayload {
	from: number | null;
	until: number | null;
	mode: ExploreMode;
	metric: ExploreMetric;
	dimension: ExploreDimension;
	bucket: ExploreBucket;
	breakdown: ExploreBreakdown;
	series: ExploreSeries[];
	rows: ExploreRow[];
	totals: UsageTotals;
	xLabels: string[];
	starts: number[];
}

export interface SessionModelUsage {
	model: string;
	totals: UsageTotals;
}

export interface SessionStats {
	turns: number;
	toolCalls: number;
	commandCalls: number;
	readCalls: number;
	writeCalls: number;
	otherCalls: number;
	models: SessionModelUsage[];
	metrics?: GenerationMetrics;
}

export const QUOTA_PROVIDER_IDS = [
	"claude",
	"codex",
	"gemini",
	"copilot",
	"cursor",
	"antigravity",
	"kiro",
	"amp",
	"kimi",
	"zai",
	"minimax",
	"opencode-go",
	"kilo",
	"factory",
	"devin",
	"windsurf",
	"jetbrains",
	"zed",
	"commandcode",
	"mimo",
	"zenmux",
	"ollama-cloud",
	"volcengine",
	"alibaba",
	"qwencloud",
	"openrouter",
	"grok",
	"augment",
	"warp",
] as const;

export type QuotaProviderId = (typeof QUOTA_PROVIDER_IDS)[number];

export type QuotaCredentialStatus =
	| "valid"
	| "missing"
	| "expired"
	| "refresh_pending"
	| "discontinued"
	| "parse_error";

export type QuotaFetchStatus =
	| "ok"
	| "not_configured"
	| "rate_limited"
	| "unavailable"
	| "error";

export type QuotaAuthSource =
	| "credential_file"
	| "keychain"
	| "env_var"
	| "cli_probe"
	| "local_rpc"
	| "local_db"
	| "manual_config"
	| "none";

export interface QuotaWindow {
	id: string;
	label: string;
	poolKey?: string;
	poolLabel?: string;
	isSubWindow?: boolean;
	usedPercent: number | null;
	remainingPercent: number | null;
	windowMinutes: number | null;
	resetsAt: number | null;
	resetDescription: string | null;
	usedAmount: number | null;
	limitAmount: number | null;
	unit: string | null;
	isPrimary: boolean;
	paceExpectedPercent: number | null;
}

export interface QuotaExtraUsage {
	enabled: boolean;
	usedAmount: number | null;
	limitAmount: number | null;
	remainingAmount: number | null;
	currency: string | null;
	unit: string | null;
	label: string | null;
}

export interface QuotaResetCredit {
	id: string;
	expiresAt: number | null;
	grantedAt: number | null;
	resetType: string | null;
}

export interface QuotaSessionEquivalent {
	estimatedSessionsLeft: number;
	windowsUntilReset: number;
	medianWeeklyBurnPerSession: number;
	sampleCount: number;
}

export type QuotaPaceStage =
	| "on_track"
	| "slightly_ahead"
	| "ahead"
	| "far_ahead"
	| "slightly_behind"
	| "behind"
	| "far_behind";

export interface QuotaPaceDetail {
	expectedUsedPercent: number;
	actualUsedPercent: number;
	deltaPercent: number;
	stage: QuotaPaceStage;
	willLastToReset: boolean;
	etaSeconds: number | null;
	speedMultiplierToReset: number | null;
	showsHeadroomHint: boolean;
}

export interface QuotaDailyTarget {
	amount: number;
	unit: string;
	dayCount: number;
}

export interface QuotaProviderSnapshot {
	providerId: QuotaProviderId;
	accountKey: string;
	displayName: string;
	harnessId: HarnessName | null;
	credentialStatus: QuotaCredentialStatus;
	fetchStatus: QuotaFetchStatus;
	authSource: QuotaAuthSource;
	planName: string | null;
	accountLabel: string | null;
	windows: QuotaWindow[];
	extraUsage: QuotaExtraUsage | null;
	resetCreditsCount: number | null;
	resetCredits?: QuotaResetCredit[];
	sessionEquivalent?: QuotaSessionEquivalent | null;
	errorCode: string | null;
	errorMessage: string | null;
	fetchedAt: number;
	lastValidAt: number | null;
	stale: boolean;
}

export interface QuotaProviderSettingEntry {
	enabled?: boolean;
	region?: string;
	apiKey?: string | null;
	monthlyPriceUsd?: number | null;
}

export interface QuotaProviderConfig {
	providerId: QuotaProviderId;
	enabled: boolean;
	region?: string;
	hasManualKey: boolean;
	maskedKey?: string | null;
	monthlyPriceUsd?: number | null;
}

export interface QuotaMetricDistribution {
	sampleCount: number;
	mean: number;
	median: number;
	p25: number;
	p75: number;
	min: number;
	max: number;
}

export type QuotaWindowCadence =
	| "five_hour"
	| "daily"
	| "weekly"
	| "monthly"
	| "other";

export interface QuotaCycleModelUsage {
	model: string;
	usageUsd: number;
	tokens: number;
	requests: number;
}

export interface QuotaCapacityObservation {
	windowId: string;
	windowLabel: string;
	windowMinutes: number;
	poolKey: string;
	poolLabel?: string;
	isSubWindow?: boolean;
	cycleStartMs: number;
	cycleEndMs: number;
	resetsAt: number;
	startPercent: number;
	endPercent: number;
	deltaPercent: number;
	usageUsd: number;
	tokens: number;
	requests: number;
	sessions: number;
	pricedRecordRatio: number;
	dominantModel?: string | null;
	models?: QuotaCycleModelUsage[];
	impliedCapacityUsd: number;
	impliedCapacityTokens: number;
	impliedCapacityRequests: number;
	impliedCapacitySessions: number;
}

export interface QuotaModelCapacityEstimate {
	model: string;
	isOther: boolean;
	sampleCount: number;
	pureSampleCount: number;
	totalUsageUsd: number;
	totalTokens: number;
	totalRequests: number;
	periodMixShare: number;
	estimatedCapacityUsd: number | null;
	estimatedCapacityTokens: number | null;
	estimatedCapacityRequests: number | null;
	pureMedianUsd: number | null;
	pureP25Usd: number | null;
	pureP75Usd: number | null;
	pureUsdDistribution: QuotaMetricDistribution | null;
}

export interface QuotaSolverDiagnostics {
	sampleCount: number;
	modelCount: number;
	lambda: number;
	r2: number | null;
	cvRmsePercent: number | null;
	priorCapacityUsd: number | null;
}

export interface QuotaWindowCapacityEstimate {
	windowId: string;
	windowLabel: string;
	windowMinutes: number;
	cadence: QuotaWindowCadence;
	poolKey: string;
	poolLabel?: string;
	isSubWindow: boolean;
	hasUsageData: boolean;
	hasExplicitLimit?: boolean;
	sampleCount: number;
	totalSampleCount?: number;
	totalDeltaPercent: number;
	estimatedCapacityUsd: number;
	effectiveCapacityUsd?: number | null;
	effectiveMultiplier?: number | null;
	diagnostics?: QuotaSolverDiagnostics | null;
	models?: QuotaModelCapacityEstimate[];
	usdDistribution: QuotaMetricDistribution;
	tokensDistribution: QuotaMetricDistribution;
	requestsDistribution: QuotaMetricDistribution;
	sessionsDistribution: QuotaMetricDistribution;
	latestObservationAt: number;
	impliedMonthlyUsd: number | null;
}

export interface QuotaPoolValueSummary {
	poolKey: string;
	poolLabel: string;
	hasUsageData: boolean;
	sampleCount: number;
	bindingCadence: QuotaWindowCadence | null;
	bindingWindowId: string | null;
	estimatedMonthlyCapacityUsd: number | null;
	planMultiplier: number | null;
	periodUsageUsd: number;
	periodTokens: number;
	periodRequests: number;
	windows: QuotaWindowCapacityEstimate[];
}

export interface QuotaValueHistoryPoint {
	timestamp: number;
	resetsAt: number;
	windowId: string;
	windowLabel: string;
	cadence: QuotaWindowCadence;
	poolKey: string;
	deltaPercent: number;
	impliedCapacityUsd: number;
	impliedMonthlyUsd: number | null;
	impliedPlanMultiplier: number | null;
	normalizedCapacityIndex?: number | null;
	normalizedCapacityUsd?: number | null;
	sampleCount?: number;
	tokens: number;
	requests: number;
	sessions: number;
	dominantModel?: string | null;
}

export interface QuotaValueWeeklyModelPoint {
	weekStartMs: number;
	poolKey: string;
	windowId: string;
	windowLabel: string;
	cadence: QuotaWindowCadence;
	model: string;
	sampleCount: number;
	usageUsd: number;
	attributedDeltaPercent: number;
	impliedCapacityUsd: number;
	impliedMonthlyUsd: number | null;
	impliedPlanMultiplier: number | null;
}

export interface QuotaValueWeeklyIndexPoint {
	weekStartMs: number;
	poolKey: string;
	windowId: string;
	windowLabel: string;
	cadence: QuotaWindowCadence;
	sampleCount: number;
	usageUsd: number;
	deltaPercent: number;
	rawCapacityUsd: number;
	normalizedCapacityIndex: number;
	normalizedCapacityUsd: number;
	normalizedMonthlyUsd: number | null;
	normalizedPlanMultiplier: number | null;
	dominantModel: string | null;
}

export type QuotaValuePriceSource = "user" | "plan_default" | "none";
export type QuotaValueConfidence = "none" | "low" | "medium" | "high";

export interface QuotaProviderValueReport {
	providerId: QuotaProviderId;
	accountKey: string;
	displayName: string;
	harnessId: HarnessName | null;
	planName: string | null;
	monthlyPriceUsd: number | null;
	priceSource: QuotaValuePriceSource;
	inferredMonthlyPriceUsd: number | null;
	estimatedMonthlyCapacityUsd: number | null;
	planMultiplier: number | null;
	bindingCadence: QuotaWindowCadence | null;
	actualPeriodDays: number;
	actualUsageUsd: number;
	actualTokens: number;
	actualRequests: number;
	actualSessions: number;
	realizedMultiplier: number | null;
	utilizationRatio: number | null;
	totalObservations: number;
	confidence: QuotaValueConfidence;
	windows: QuotaWindowCapacityEstimate[];
	pools?: QuotaPoolValueSummary[];
	history: QuotaValueHistoryPoint[];
	weeklyModelSeries?: QuotaValueWeeklyModelPoint[];
	weeklyNormalizedHistory?: QuotaValueWeeklyIndexPoint[];
}

export interface QuotaValuePayload {
	generatedAt: number;
	periodDays: number;
	historyDays: number;
	providers: QuotaProviderValueReport[];
}

export interface QuotaValueCycleRow {
	providerId: QuotaProviderId;
	displayName: string;
	harnessId: HarnessName | null;
	accountKey: string;
	windowId: string;
	windowLabel: string;
	windowMinutes: number;
	windowType: QuotaWindowCadence;
	poolKey: string;
	poolLabel: string;
	isSubWindow: boolean;
	cycleStartMs: number;
	cycleEndMs: number;
	resetsAt: number;
	startPercent: number;
	endPercent: number;
	deltaPercent: number;
	usageUsd: number;
	tokens: number;
	requests: number;
	sessions: number;
	pricedRecordRatio: number;
	dominantModel: string | null;
	impliedCapacityUsd: number;
	impliedCapacityTokens: number;
	impliedCapacityRequests: number;
	impliedCapacitySessions: number;
	isClean: boolean;
	models: QuotaCycleModelUsage[];
}

export interface QuotaValueCyclesPayload {
	total: number;
	limit: number;
	offset: number;
	cycles: QuotaValueCycleRow[];
}

export interface QuotaCycleSessionRow {
	key: string;
	harness: HarnessName;
	sessionId: string;
	title: string;
	cwd: string | null;
	projectName: string;
	hasTranscript: boolean;
	isSubagent: boolean;
	isReview: boolean;
	firstActivityAt: number;
	lastActivityAt: number;
	usageUsd: number;
	tokens: number;
	requests: number;
	models: QuotaCycleModelUsage[];
}

export interface QuotaValueCycleSessionsPayload {
	providerId: QuotaProviderId;
	poolKey: string | null;
	startMs: number;
	endMs: number;
	sessions: QuotaCycleSessionRow[];
}

export interface QuotaStatusPayload {
	providers: QuotaProviderSnapshot[];
	configs: QuotaProviderConfig[];
	refreshing: boolean;
	lastRefreshedAt: number | null;
	nextRefreshAt: number | null;
}

export interface QuotaHistoryPoint {
	capturedAt: number;
	windowId: string;
	usedPercent: number;
	resetsAt: number | null;
	planName: string | null;
}

export interface QuotaHistorySeries {
	providerId: QuotaProviderId;
	windowId: string;
	windowLabel: string;
	points: QuotaHistoryPoint[];
}

export interface QuotaHistoryPayload {
	from: number;
	until: number;
	series: QuotaHistorySeries[];
}

export interface CodexBarImportStatus {
	totalPoints: number;
	providerCount: number;
	providers: QuotaProviderId[];
	earliestAt: number | null;
	latestAt: number | null;
	importedAt: number | null;
	logicVersion: number;
}

export interface CodexBarClearResult {
	deletedPoints: number;
	clearedProviders: number;
}

export type TrayDisplayMode =
	| "current_selection"
	| "auto"
	| "lowest_remaining"
	| "primary_provider"
	| "icon_only";

export type TrayIconStyle = "brand_with_text" | "meter" | "meter_with_text";
export type TrayTextMode =
	| "percent"
	| "reset_time"
	| "both"
	| "pace"
	| "icon_only";
export type TrayResetTimeStyle = "countdown" | "clock";
export type TrayMergedSource =
	| "current_selection"
	| "auto"
	| "lowest_remaining"
	| "primary_provider";

export type DesktopPopoverActionType =
	| "open-quotas"
	| "open-tray-settings"
	| "toggle-window"
	| "select-provider"
	| "resize"
	| "hide"
	| "quit";

export interface DesktopPopoverAction {
	type: DesktopPopoverActionType;
	providerId?: QuotaProviderId;
	height?: number;
}

export type StoreStreamEvent =
	| { event: "sync:status"; data: StatusPayload }
	| { event: "sync:batch"; data: SyncBatchEvent }
	| { event: "sync:done"; data: SyncDoneEvent }
	| { event: "sync:cancelled"; data: { generation: number } }
	| { event: "sync:error"; data: { generation: number; error: string } }
	| { event: "quota:updated"; data: QuotaStatusPayload }
	| { event: "settings:updated"; data: AppSettings }
	| { event: "desktop:navigate"; data: { path: string } };

export type AppLocale =
	| "en"
	| "zh-CN"
	| "zh-TW"
	| "ja"
	| "ko"
	| "es"
	| "fr"
	| "de";

export interface AppSettings {
	theme: "light" | "dark" | "system";
	locale: AppLocale;
	defaultRange: string;
	defaultDetailLevel: SessionDetailLevel;
	includeInternal: boolean;
	exploreMode: ExploreMode;
	exploreMetric: ExploreMetric;
	exploreDimension: ExploreDimension;
	exploreBucket: ExploreBucketSetting;
	exploreBreakdown: ExploreBreakdown;
	exploreChart: "bar" | "line" | "area";
	autoRefreshMinutes: number;
	overviewModelsMetric: "cost" | "tokens";
	overviewShareDimension: "project" | "harness";
	batchExportDetailLevel?: SessionDetailLevel;
	batchExportOrganization: BatchExportOrganization;
	batchExportPathTemplate: string;
	batchExportIncludeTimestamps: boolean;
	batchExportIncludeTokenStats: boolean;
	batchExportIncludeReasoning?: boolean;
	batchExportIncludeAgentMessages?: boolean;
	batchExportIncludeSubagents?: boolean;
	batchExportAsZip: boolean;
	singleExportDetailLevel?: SessionDetailLevel;
	singleExportIncludeTimestamps: boolean;
	singleExportIncludeTokenStats: boolean;
	singleExportIncludeReasoning?: boolean;
	singleExportIncludeAgentMessages?: boolean;
	singleExportIncludeSubagents?: boolean;
	singleExportScopeSubagentsToRange?: boolean;
	liveTrackingEnabled?: boolean;
	autoUpdateMode?: AutoUpdateMode;
	syncConcurrency?: number | "auto";
	defaultSessionSidebarOpen?: boolean;
	inspectorDefaultMode?: "side" | "inline";
	workBlockMaxHeight?: "compact" | "standard" | "tall";
	sessionContentWidth?: SessionContentWidth;
	defaultShowTools?: boolean;
	defaultShowReasoning?: boolean;
	defaultShowIntermediate?: boolean;
	defaultShowSystem?: boolean;
	defaultShowOther?: boolean;
	defaultShowRawIo?: boolean;
	quotaAutoRefreshMinutes?: number;
	quotaHistoryRetentionDays?: number;
	launchAtLogin?: boolean;
	closeToTray?: boolean;
	alwaysHideDockIcon?: boolean;
	pageZoom?: number;
	showTrayWindowTitle?: boolean;
	trayDisplayMode?: TrayDisplayMode;
	trayPrimaryProvider?: QuotaProviderId | null;
	trayMergeIcons?: boolean;
	trayHiddenProviders?: QuotaProviderId[];
	trayIconStyle?: TrayIconStyle;
	trayTextMode?: TrayTextMode;
	trayMergedSource?: TrayMergedSource;
	trayShowUsed?: boolean;
	trayResetTimeStyle?: TrayResetTimeStyle;
	trayShowWindowLabel?: boolean;
	trayProviderWindows?: Partial<Record<QuotaProviderId, string>>;
	traySelectedProvider?: QuotaProviderId | null;
	quotaProviderConfigs?: Partial<
		Record<QuotaProviderId, QuotaProviderSettingEntry>
	>;
}

export const DEFAULT_SETTINGS: AppSettings = {
	theme: "system",
	locale: "en",
	defaultRange: "30d",
	defaultDetailLevel: "chat",
	includeInternal: false,
	exploreMode: "time",
	exploreMetric: "cost",
	exploreDimension: "model",
	exploreBucket: "auto",
	exploreBreakdown: "harness",
	exploreChart: "line",
	autoRefreshMinutes: 0,
	overviewModelsMetric: "cost",
	overviewShareDimension: "project",
	batchExportOrganization: "flat",
	batchExportPathTemplate: "{harness}/{date}/{title}-{id}.md",
	batchExportIncludeTimestamps: true,
	batchExportIncludeTokenStats: false,
	batchExportIncludeReasoning: false,
	batchExportIncludeAgentMessages: false,
	batchExportIncludeSubagents: false,
	batchExportAsZip: false,
	singleExportIncludeTimestamps: true,
	singleExportIncludeTokenStats: false,
	singleExportIncludeReasoning: false,
	singleExportIncludeAgentMessages: false,
	singleExportIncludeSubagents: false,
	singleExportScopeSubagentsToRange: true,
	liveTrackingEnabled: true,
	autoUpdateMode: "auto",
	syncConcurrency: "auto",
	defaultSessionSidebarOpen: true,
	inspectorDefaultMode: "side",
	workBlockMaxHeight: "standard",
	sessionContentWidth: "standard",
	defaultShowTools: true,
	defaultShowReasoning: true,
	defaultShowIntermediate: true,
	defaultShowSystem: false,
	defaultShowOther: false,
	defaultShowRawIo: false,
	quotaAutoRefreshMinutes: 5,
	quotaHistoryRetentionDays: 90,
	launchAtLogin: false,
	closeToTray: true,
	alwaysHideDockIcon: false,
	pageZoom: 1,
	showTrayWindowTitle: true,
	trayDisplayMode: "auto",
	trayPrimaryProvider: null,
	trayMergeIcons: true,
	trayHiddenProviders: [],
	trayIconStyle: "brand_with_text",
	trayTextMode: "percent",
	trayMergedSource: "current_selection",
	trayShowUsed: false,
	trayResetTimeStyle: "countdown",
	trayShowWindowLabel: true,
	trayProviderWindows: {},
	traySelectedProvider: null,
};
