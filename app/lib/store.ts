import type {
	AppSettings,
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
	QuotaProviderId,
	QuotaWindowCadence,
	ToolOperation,
} from "@shared/types";
import { create } from "zustand";
import type {
	UsageBucketUnit,
	UsageMetric,
} from "~/components/charts/usage-chart";
import {
	normalizeQuotaFilterTab,
	type QuotaFilterTab,
	type WeeklyTrendMode,
} from "~/components/quota-format";

export type { QuotaFilterTab };

// A null end follows the latest time while retaining the zoom level.
export interface QuotaViewport {
	span: number;
	end: number | null;
	earliest: number;
}

export type SessionSortKey =
	| "recent"
	| "cost"
	| "tokens"
	| "requests"
	| "title";
export type ExploreMetric = "tokens" | "cost" | "requests" | "sessions";
export type ExploreDimension = "harness" | "project" | "model";
export type ExploreMode = "time" | "dimension";
export type ExploreBucket = "hour" | "day" | "week" | "month";
export type ExploreChart = "bar" | "line" | "area";
export type ProjectSortKey =
	| "name"
	| "sessions"
	| "requests"
	| "tokens"
	| "cost"
	| "recent";
export type ModelSortKey =
	| "model"
	| "requests"
	| "tokens"
	| "cacheShare"
	| "cost"
	| "efficiency"
	| "recent";
export type HarnessSortKey =
	| "cost"
	| "costShare"
	| "sessions"
	| "requests"
	| "tokens"
	| "name";
export type SortDirection = "asc" | "desc";

export interface SessionsSlice {
	harness: HarnessName | null;
	projects: string[];
	models: string[];
	query: string;
	includeInternal: boolean | null;
	showEmpty: boolean;
	grouped: boolean;
	sort: SessionSortKey;
	expandedGroups: string[];
	expandedSignature: string | null;
	groupLimit: number;
	ungroupedLimit: number;
	expandedGroupLimits: Record<string, number>;
}

export interface ExploreSlice {
	mode: ExploreMode | null;
	metric: ExploreMetric | null;
	dimension: ExploreDimension | null;
	bucket: ExploreBucket | null;
	bucketSelection: {
		signature: string;
		unit: ExploreBucket;
	} | null;
	breakdown: (ExploreDimension | "none") | null;
	chart: ExploreChart | null;
	harnesses: string[];
	projects: string[];
	models: string[];
}

export interface OverviewSlice {
	metric: UsageMetric;
	bucketSelection: {
		signature: string;
		unit: UsageBucketUnit;
	} | null;
}

export interface ProjectsSlice {
	query: string;
	sort: { key: ProjectSortKey; direction: SortDirection };
}

export interface ModelsSlice {
	query: string;
	unpricedOnly: boolean;
	sort: { key: ModelSortKey; direction: SortDirection };
}

export interface QuotaTrendState {
	mode: WeeklyTrendMode;
	cadence: QuotaWindowCadence | null;
	models: string[] | null;
}

export interface QuotaCycleLedgerState {
	isOpen: boolean;
	poolFilter: string;
	cadenceFilter: string;
	modelFilter: string;
	offset: number;
	expandedKey: string | null;
}

export interface QuotasSlice {
	filter: QuotaFilterTab;
	query: string;
	quotaViewport: QuotaViewport | null;
	focusedQuotaSeries: string | null;
	historyProvider: QuotaProviderId | "all";
	valuePeriodDays: 30 | 90;
	selectedValueKey: string | null;
	selectedPoolByAccount: Record<string, string>;
	trendByPool: Record<string, QuotaTrendState>;
	modelBreakdownOpenByPool: Record<string, boolean>;
	cycleLedgerByAccount: Record<string, QuotaCycleLedgerState>;
}

export interface HarnessesSlice {
	query: string;
	open: string[];
	sort: { key: HarnessSortKey; direction: SortDirection };
}

export interface SessionDetailFilters {
	showTools: boolean;
	showReasoning: boolean;
	showIntermediate: boolean;
	showSystem: boolean;
	showOther: boolean;
	showRawIo: boolean;
}

export type TurnRangeMode = "all" | "custom";

export interface SessionExportRangeState {
	mode: TurnRangeMode;
	bounds: [number, number] | null;
}

export interface SessionDetailSlice {
	turnLimits: Record<string, number>;
	filters: SessionDetailFilters;
	filtersDirty: boolean;
	exportRanges: Record<string, SessionExportRangeState>;
}

export type InspectedTarget =
	| {
			kind: "tool";
			id: string;
			harness?: HarnessName;
			call: DetailItem;
			result?: DetailItem;
			operation?: ToolOperation;
			childSessions?: LinkedSessionSummary[];
	  }
	| {
			kind: "item";
			id: string;
			harness?: HarnessName;
			item: DetailItem;
	  }
	| {
			kind: "subagent";
			id: string;
			harness?: HarnessName;
			childSession: LinkedSessionSummary;
			cwd?: string | null;
	  }
	| {
			kind: "file";
			id: string;
			path: string;
			cwd?: string | null;
			lineStart?: number;
			lineEnd?: number;
	  };

export interface SessionWorkspaceSlice {
	leftSidebarOpen: boolean;
	leftSidebarDirty: boolean;
	leftSidebarWidth: number;
	inspectorOpen: boolean;
	inspectorWidth: number;
	inspectorTab: "structured" | "raw";
	codeWrap: boolean;
	inspectedTarget: InspectedTarget | null;
	inspectedHistory: InspectedTarget[];
}

export interface AppState {
	scrollOffsets: Record<string, number>;
	overview: OverviewSlice;
	explore: ExploreSlice;
	sessions: SessionsSlice;
	projectsPage: ProjectsSlice;
	modelsPage: ModelsSlice;
	harnessesPage: HarnessesSlice;
	quotasPage: QuotasSlice;
	sessionDetail: SessionDetailSlice;
	sessionWorkspace: SessionWorkspaceSlice;
	setScrollOffset: (path: string, offset: number) => void;
	setOverviewMetric: (metric: UsageMetric) => void;
	setOverviewBucketSelection: (
		selection: { signature: string; unit: UsageBucketUnit } | null,
	) => void;
	setExploreField: <K extends keyof ExploreSlice>(
		key: K,
		value: ExploreSlice[K],
	) => void;
	setExploreBucketSelection: (
		selection: { signature: string; unit: ExploreBucket } | null,
	) => void;
	applyExploreUrlState: (patch: Partial<ExploreSlice>) => void;
	resetExploreState: () => void;
	setSessionsPatch: (patch: Partial<SessionsSlice>) => void;
	applySessionsUrlFilters: (patch: {
		harness: HarnessName | null;
		projects: string[];
		models: string[];
		query: string;
		includeInternal: boolean | null;
		showEmpty: boolean;
	}) => void;
	clearSessionsFilters: () => void;
	setSessionsExpanded: (groups: string[], signature?: string | null) => void;
	toggleSessionGroup: (key: string) => void;
	setSessionGroupLimit: (limit: number) => void;
	setSessionUngroupedLimit: (limit: number) => void;
	setExpandedGroupRowLimit: (cwd: string, limit: number) => void;
	setProjectsQuery: (query: string) => void;
	setProjectsSort: (sort: {
		key: ProjectSortKey;
		direction: SortDirection;
	}) => void;
	setModelsQuery: (query: string) => void;
	setModelsUnpricedOnly: (value: boolean) => void;
	setModelsSort: (sort: {
		key: ModelSortKey;
		direction: SortDirection;
	}) => void;
	setHarnessesQuery: (query: string) => void;
	setHarnessesSort: (sort: {
		key: HarnessSortKey;
		direction: SortDirection;
	}) => void;
	toggleHarnessOpen: (harness: string) => void;
	setQuotasFilter: (filter: QuotaFilterTab) => void;
	setQuotasQuery: (query: string) => void;
	setQuotaViewport: (view: QuotaViewport | null) => void;
	setFocusedQuotaSeries: (key: string | null) => void;
	setQuotasHistoryProvider: (provider: QuotaProviderId | "all") => void;
	setQuotasValuePeriodDays: (days: 30 | 90) => void;
	setQuotasSelectedValueKey: (key: string | null) => void;
	setQuotasSelectedPool: (accountKey: string, poolKey: string) => void;
	setQuotasPoolTrend: (
		poolKey: string,
		patch: Partial<QuotaTrendState>,
	) => void;
	setQuotasModelBreakdownOpen: (poolKey: string, open: boolean) => void;
	setQuotasCycleLedger: (
		accountKey: string,
		patch: Partial<QuotaCycleLedgerState>,
	) => void;
	setSessionTurnLimit: (sessionKey: string, limit: number) => void;
	setSessionExportRange: (
		sessionKey: string,
		patch: Partial<SessionExportRangeState>,
	) => void;
	toggleSessionFilter: (key: keyof SessionDetailFilters) => void;
	setSessionFilter: (key: keyof SessionDetailFilters, value: boolean) => void;
	setSessionFilters: (filters: Partial<SessionDetailFilters>) => void;
	resetSessionFilters: (defaults?: Partial<SessionDetailFilters>) => void;
	setLeftSidebarOpen: (open: boolean) => void;
	toggleLeftSidebar: () => void;
	setLeftSidebarWidth: (width: number) => void;
	openInspector: (
		target: InspectedTarget,
		tab?: "structured" | "raw",
		options?: { pushHistory?: boolean },
	) => void;
	backInspector: () => void;
	clearInspectorHistory: () => void;
	resetInspectorTarget: () => void;
	closeInspector: () => void;
	toggleInspector: () => void;
	setInspectorWidth: (width: number) => void;
	setInspectorTab: (tab: "structured" | "raw") => void;
	setCodeWrap: (wrap: boolean) => void;
	toggleCodeWrap: () => void;
	applySettingsDefaults: (settings: AppSettings) => void;
	resetAll: () => void;
}

const DEFAULT_SESSIONS: SessionsSlice = {
	harness: null,
	projects: [],
	models: [],
	query: "",
	includeInternal: null,
	showEmpty: false,
	grouped: true,
	sort: "recent",
	expandedGroups: [],
	expandedSignature: null,
	groupLimit: 30,
	ungroupedLimit: 80,
	expandedGroupLimits: {},
};

const DEFAULT_EXPLORE: ExploreSlice = {
	mode: null,
	metric: null,
	dimension: null,
	bucket: null,
	bucketSelection: null,
	breakdown: null,
	chart: null,
	harnesses: [],
	projects: [],
	models: [],
};

const DEFAULT_OVERVIEW: OverviewSlice = {
	metric: "cost",
	bucketSelection: null,
};

const DEFAULT_PROJECTS: ProjectsSlice = {
	query: "",
	sort: { key: "cost", direction: "desc" },
};

const DEFAULT_MODELS: ModelsSlice = {
	query: "",
	unpricedOnly: false,
	sort: { key: "cost", direction: "desc" },
};

const DEFAULT_HARNESSES: HarnessesSlice = {
	query: "",
	open: [],
	sort: { key: "cost", direction: "desc" },
};

const DEFAULT_QUOTA_TREND: QuotaTrendState = {
	mode: "normalized",
	cadence: null,
	models: null,
};

const DEFAULT_QUOTA_CYCLE_LEDGER: QuotaCycleLedgerState = {
	isOpen: false,
	poolFilter: "all",
	cadenceFilter: "all",
	modelFilter: "all",
	offset: 0,
	expandedKey: null,
};

function createDefaultQuotas(): QuotasSlice {
	return {
		filter: "all",
		query: "",
		historyProvider: "all",
		quotaViewport: null,
		focusedQuotaSeries: null,
		valuePeriodDays: 30,
		selectedValueKey: null,
		selectedPoolByAccount: {},
		trendByPool: {},
		modelBreakdownOpenByPool: {},
		cycleLedgerByAccount: {},
	};
}

const DEFAULT_SESSION_DETAIL_FILTERS: SessionDetailFilters = {
	showTools: true,
	showReasoning: true,
	showIntermediate: true,
	showSystem: false,
	showOther: false,
	showRawIo: false,
};

function createDefaultSessionDetail(): SessionDetailSlice {
	return {
		turnLimits: {},
		filters: { ...DEFAULT_SESSION_DETAIL_FILTERS },
		filtersDirty: false,
		exportRanges: {},
	};
}

export const LEFT_SIDEBAR_MIN_WIDTH = 220;
export const LEFT_SIDEBAR_MAX_WIDTH = 420;
export const LEFT_SIDEBAR_DEFAULT_WIDTH = 260;

export const INSPECTOR_MIN_WIDTH = 360;
export const INSPECTOR_MAX_WIDTH = 860;
export const INSPECTOR_DEFAULT_WIDTH = 440;

function clampWidth(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) return min;
	return Math.min(max, Math.max(min, Math.round(value)));
}

const DEFAULT_SESSION_WORKSPACE: SessionWorkspaceSlice = {
	leftSidebarOpen: true,
	leftSidebarDirty: false,
	leftSidebarWidth: LEFT_SIDEBAR_DEFAULT_WIDTH,
	inspectorOpen: false,
	inspectorWidth: INSPECTOR_DEFAULT_WIDTH,
	inspectorTab: "structured",
	codeWrap: true,
	inspectedTarget: null,
	inspectedHistory: [],
};

export const useAppStore = create<AppState>((set) => ({
	scrollOffsets: {},
	overview: { ...DEFAULT_OVERVIEW },
	explore: { ...DEFAULT_EXPLORE },
	sessions: { ...DEFAULT_SESSIONS },
	projectsPage: { ...DEFAULT_PROJECTS },
	modelsPage: { ...DEFAULT_MODELS },
	harnessesPage: { ...DEFAULT_HARNESSES },
	quotasPage: createDefaultQuotas(),
	sessionDetail: createDefaultSessionDetail(),
	sessionWorkspace: { ...DEFAULT_SESSION_WORKSPACE },

	setScrollOffset: (path, offset) =>
		set((state) => {
			const normalized = Math.max(0, Math.round(offset));
			if (state.scrollOffsets[path] === normalized) return state;
			return {
				scrollOffsets: { ...state.scrollOffsets, [path]: normalized },
			};
		}),

	setOverviewMetric: (metric) =>
		set((state) => ({
			overview: { ...state.overview, metric },
		})),

	setOverviewBucketSelection: (bucketSelection) =>
		set((state) => ({
			overview: { ...state.overview, bucketSelection },
		})),

	setExploreField: (key, value) =>
		set((state) => ({
			explore: { ...state.explore, [key]: value },
		})),

	setExploreBucketSelection: (bucketSelection) =>
		set((state) => ({
			explore: { ...state.explore, bucketSelection },
		})),

	applyExploreUrlState: (patch) =>
		set((state) => ({
			explore: { ...state.explore, ...patch },
		})),

	resetExploreState: () =>
		set({
			explore: { ...DEFAULT_EXPLORE },
		}),

	setSessionsPatch: (patch) =>
		set((state) => ({
			sessions: { ...state.sessions, ...patch },
		})),

	applySessionsUrlFilters: (patch) =>
		set((state) => ({
			sessions: {
				...state.sessions,
				harness: patch.harness,
				projects: patch.projects,
				models: patch.models,
				query: patch.query,
				includeInternal: patch.includeInternal,
				showEmpty: patch.showEmpty,
				groupLimit: DEFAULT_SESSIONS.groupLimit,
				ungroupedLimit: DEFAULT_SESSIONS.ungroupedLimit,
				expandedGroupLimits: {},
			},
		})),

	clearSessionsFilters: () =>
		set((state) => ({
			sessions: {
				...state.sessions,
				harness: null,
				projects: [],
				models: [],
				query: "",
				includeInternal: false,
				showEmpty: false,
				groupLimit: DEFAULT_SESSIONS.groupLimit,
				ungroupedLimit: DEFAULT_SESSIONS.ungroupedLimit,
				expandedGroupLimits: {},
			},
		})),

	setSessionsExpanded: (expandedGroups, expandedSignature) =>
		set((state) => ({
			sessions: {
				...state.sessions,
				expandedGroups,
				...(expandedSignature !== undefined ? { expandedSignature } : {}),
			},
		})),

	toggleSessionGroup: (key) =>
		set((state) => {
			const exists = state.sessions.expandedGroups.includes(key);
			const next = exists
				? state.sessions.expandedGroups.filter((item) => item !== key)
				: [...state.sessions.expandedGroups, key];
			return {
				sessions: { ...state.sessions, expandedGroups: next },
			};
		}),

	setSessionGroupLimit: (groupLimit) =>
		set((state) => ({
			sessions: { ...state.sessions, groupLimit },
		})),

	setSessionUngroupedLimit: (ungroupedLimit) =>
		set((state) => ({
			sessions: { ...state.sessions, ungroupedLimit },
		})),

	setExpandedGroupRowLimit: (cwd, limit) =>
		set((state) => ({
			sessions: {
				...state.sessions,
				expandedGroupLimits: {
					...state.sessions.expandedGroupLimits,
					[cwd]: limit,
				},
			},
		})),

	setProjectsQuery: (query) =>
		set((state) => ({
			projectsPage: { ...state.projectsPage, query },
		})),

	setProjectsSort: (sort) =>
		set((state) => ({
			projectsPage: { ...state.projectsPage, sort },
		})),

	setModelsQuery: (query) =>
		set((state) => ({
			modelsPage: { ...state.modelsPage, query },
		})),

	setModelsUnpricedOnly: (unpricedOnly) =>
		set((state) => ({
			modelsPage: { ...state.modelsPage, unpricedOnly },
		})),

	setModelsSort: (sort) =>
		set((state) => ({
			modelsPage: { ...state.modelsPage, sort },
		})),

	setHarnessesQuery: (query) =>
		set((state) => ({
			harnessesPage: { ...state.harnessesPage, query },
		})),

	setHarnessesSort: (sort) =>
		set((state) => ({
			harnessesPage: { ...state.harnessesPage, sort },
		})),

	toggleHarnessOpen: (harness) =>
		set((state) => {
			const exists = state.harnessesPage.open.includes(harness);
			const next = exists
				? state.harnessesPage.open.filter((item) => item !== harness)
				: [...state.harnessesPage.open, harness];
			return {
				harnessesPage: { ...state.harnessesPage, open: next },
			};
		}),

	setQuotasFilter: (filter) =>
		set((state) => ({
			quotasPage: {
				...state.quotasPage,
				filter: normalizeQuotaFilterTab(filter),
			},
		})),
	setQuotasQuery: (query) =>
		set((state) => ({
			quotasPage: { ...state.quotasPage, query },
		})),

	setQuotaViewport: (quotaViewport) =>
		set((state) => ({ quotasPage: { ...state.quotasPage, quotaViewport } })),
	setFocusedQuotaSeries: (focusedQuotaSeries) =>
		set((state) => ({
			quotasPage: { ...state.quotasPage, focusedQuotaSeries },
		})),
	setQuotasHistoryProvider: (historyProvider) =>
		set((state) => ({
			quotasPage: {
				...state.quotasPage,
				historyProvider,
				focusedQuotaSeries: null,
			},
		})),
	setQuotasValuePeriodDays: (valuePeriodDays) =>
		set((state) => ({
			quotasPage: { ...state.quotasPage, valuePeriodDays },
		})),
	setQuotasSelectedValueKey: (selectedValueKey) =>
		set((state) => ({
			quotasPage: { ...state.quotasPage, selectedValueKey },
		})),
	setQuotasSelectedPool: (accountKey, poolKey) =>
		set((state) => ({
			quotasPage: {
				...state.quotasPage,
				selectedPoolByAccount: {
					...state.quotasPage.selectedPoolByAccount,
					[accountKey]: poolKey,
				},
			},
		})),
	setQuotasPoolTrend: (poolKey, patch) =>
		set((state) => {
			const prev = state.quotasPage.trendByPool[poolKey] ?? DEFAULT_QUOTA_TREND;
			return {
				quotasPage: {
					...state.quotasPage,
					trendByPool: {
						...state.quotasPage.trendByPool,
						[poolKey]: { ...prev, ...patch },
					},
				},
			};
		}),
	setQuotasModelBreakdownOpen: (poolKey, open) =>
		set((state) => ({
			quotasPage: {
				...state.quotasPage,
				modelBreakdownOpenByPool: {
					...state.quotasPage.modelBreakdownOpenByPool,
					[poolKey]: open,
				},
			},
		})),
	setQuotasCycleLedger: (accountKey, patch) =>
		set((state) => {
			const prev =
				state.quotasPage.cycleLedgerByAccount[accountKey] ??
				DEFAULT_QUOTA_CYCLE_LEDGER;
			return {
				quotasPage: {
					...state.quotasPage,
					cycleLedgerByAccount: {
						...state.quotasPage.cycleLedgerByAccount,
						[accountKey]: { ...prev, ...patch },
					},
				},
			};
		}),

	setSessionTurnLimit: (sessionKey, limit) =>
		set((state) => ({
			sessionDetail: {
				...state.sessionDetail,
				turnLimits: {
					...state.sessionDetail.turnLimits,
					[sessionKey]: limit,
				},
			},
		})),

	setSessionExportRange: (sessionKey, patch) =>
		set((state) => {
			const prev = state.sessionDetail.exportRanges[sessionKey] ?? {
				mode: "all",
				bounds: null,
			};
			return {
				sessionDetail: {
					...state.sessionDetail,
					exportRanges: {
						...state.sessionDetail.exportRanges,
						[sessionKey]: { ...prev, ...patch },
					},
				},
			};
		}),

	toggleSessionFilter: (key) =>
		set((state) => ({
			sessionDetail: {
				...state.sessionDetail,
				filtersDirty: true,
				filters: {
					...state.sessionDetail.filters,
					[key]: !state.sessionDetail.filters[key],
				},
			},
		})),

	setSessionFilter: (key, value) =>
		set((state) => ({
			sessionDetail: {
				...state.sessionDetail,
				filtersDirty: true,
				filters: {
					...state.sessionDetail.filters,
					[key]: value,
				},
			},
		})),

	setSessionFilters: (filters) =>
		set((state) => ({
			sessionDetail: {
				...state.sessionDetail,
				filtersDirty: true,
				filters: {
					...state.sessionDetail.filters,
					...filters,
				},
			},
		})),

	resetSessionFilters: (defaults) =>
		set((state) => ({
			sessionDetail: {
				...state.sessionDetail,
				filtersDirty: false,
				filters: {
					...DEFAULT_SESSION_DETAIL_FILTERS,
					...defaults,
				},
			},
		})),

	setLeftSidebarOpen: (open) =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				leftSidebarOpen: open,
				leftSidebarDirty: true,
			},
		})),

	toggleLeftSidebar: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				leftSidebarOpen: !state.sessionWorkspace.leftSidebarOpen,
				leftSidebarDirty: true,
			},
		})),

	setLeftSidebarWidth: (width) =>
		set((state) => {
			const next = clampWidth(
				width,
				LEFT_SIDEBAR_MIN_WIDTH,
				LEFT_SIDEBAR_MAX_WIDTH,
			);
			if (state.sessionWorkspace.leftSidebarWidth === next) return state;
			return {
				sessionWorkspace: {
					...state.sessionWorkspace,
					leftSidebarWidth: next,
				},
			};
		}),

	openInspector: (target, tab = "structured", options) =>
		set((state) => {
			const current = state.sessionWorkspace.inspectedTarget;
			const prevHistory = state.sessionWorkspace.inspectedHistory;
			const nextHistory = options?.pushHistory
				? current && current.id !== target.id
					? [...prevHistory, current].slice(-20)
					: prevHistory
				: [];
			return {
				sessionWorkspace: {
					...state.sessionWorkspace,
					inspectorOpen: true,
					inspectorTab: tab,
					inspectedTarget: target,
					inspectedHistory: nextHistory,
				},
			};
		}),

	backInspector: () =>
		set((state) => {
			const history = state.sessionWorkspace.inspectedHistory;
			if (history.length === 0) return state;
			const previous = history[history.length - 1] ?? null;
			return {
				sessionWorkspace: {
					...state.sessionWorkspace,
					inspectorOpen: true,
					inspectorTab: "structured",
					inspectedTarget: previous,
					inspectedHistory: history.slice(0, -1),
				},
			};
		}),

	clearInspectorHistory: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				inspectedHistory: [],
			},
		})),

	resetInspectorTarget: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				inspectedTarget: null,
				inspectedHistory: [],
			},
		})),

	closeInspector: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				inspectorOpen: false,
			},
		})),

	toggleInspector: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				inspectorOpen: !state.sessionWorkspace.inspectorOpen,
			},
		})),

	setInspectorWidth: (width) =>
		set((state) => {
			const next = clampWidth(width, INSPECTOR_MIN_WIDTH, INSPECTOR_MAX_WIDTH);
			if (state.sessionWorkspace.inspectorWidth === next) return state;
			return {
				sessionWorkspace: {
					...state.sessionWorkspace,
					inspectorWidth: next,
				},
			};
		}),

	setInspectorTab: (inspectorTab) =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				inspectorTab,
			},
		})),

	setCodeWrap: (codeWrap) =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				codeWrap,
			},
		})),

	toggleCodeWrap: () =>
		set((state) => ({
			sessionWorkspace: {
				...state.sessionWorkspace,
				codeWrap: !state.sessionWorkspace.codeWrap,
			},
		})),

	applySettingsDefaults: (settings) =>
		set((state) => ({
			sessionDetail: state.sessionDetail.filtersDirty
				? state.sessionDetail
				: {
						...state.sessionDetail,
						filters: {
							showTools:
								settings.defaultShowTools ??
								DEFAULT_SESSION_DETAIL_FILTERS.showTools,
							showReasoning:
								settings.defaultShowReasoning ??
								DEFAULT_SESSION_DETAIL_FILTERS.showReasoning,
							showIntermediate:
								settings.defaultShowIntermediate ??
								DEFAULT_SESSION_DETAIL_FILTERS.showIntermediate,
							showSystem:
								settings.defaultShowSystem ??
								DEFAULT_SESSION_DETAIL_FILTERS.showSystem,
							showOther:
								settings.defaultShowOther ??
								DEFAULT_SESSION_DETAIL_FILTERS.showOther,
							showRawIo:
								settings.defaultShowRawIo ??
								DEFAULT_SESSION_DETAIL_FILTERS.showRawIo,
						},
					},
			sessionWorkspace: state.sessionWorkspace.leftSidebarDirty
				? state.sessionWorkspace
				: {
						...state.sessionWorkspace,
						leftSidebarOpen: settings.defaultSessionSidebarOpen ?? true,
					},
		})),

	resetAll: () =>
		set({
			scrollOffsets: {},
			overview: { ...DEFAULT_OVERVIEW },
			explore: { ...DEFAULT_EXPLORE },
			sessions: { ...DEFAULT_SESSIONS },
			projectsPage: { ...DEFAULT_PROJECTS },
			modelsPage: { ...DEFAULT_MODELS },
			harnessesPage: { ...DEFAULT_HARNESSES },
			quotasPage: createDefaultQuotas(),
			sessionDetail: createDefaultSessionDetail(),
			sessionWorkspace: { ...DEFAULT_SESSION_WORKSPACE },
		}),
}));
