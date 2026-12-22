import type {
	AppSettings,
	AppUpdateState,
	CustomModelPriceRule,
	DetailItem,
	ExploreBucket,
	ExploreDimension,
	ExploreMetric,
	ExploreMode,
	ExplorePayload,
	LiveSessionDeltaEvent,
	QuotaProviderId,
	QuotaStatusPayload,
	SessionDetailPayload,
	SessionSummary,
	SessionsPayload,
	StatusPayload,
	SyncBatchEvent,
	SyncDoneEvent,
	TurnSummary,
} from "@shared/types";
import {
	keepPreviousData,
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { ResolvedRange } from "./time-range";

export const queryKeys = {
	status: ["status"] as const,
	settings: ["settings"] as const,
	pricing: ["pricing"] as const,
	pricingCatalog: (query: string) => ["pricingCatalog", query] as const,
	overview: (
		from: number | null,
		until: number | null,
		bucket?: "hour" | "day" | "week" | "month",
	) => ["overview", from, until, bucket ?? "auto"] as const,
	sessions: (from: number | null, until: number | null) =>
		["sessions", from, until] as const,
	projects: (from: number | null, until: number | null) =>
		["projects", from, until] as const,
	models: (from: number | null, until: number | null) =>
		["models", from, until] as const,
	harnesses: (from: number | null, until: number | null) =>
		["harnesses", from, until] as const,
	heatmap: ["heatmap"] as const,
	session: (harness: string, sessionId: string) =>
		["session", harness, sessionId] as const,
	filePreview: (path: string, cwd?: string | null) =>
		["filePreview", path, cwd ?? null] as const,
	search: (query: string, includeInternal = false) =>
		["search", query, includeInternal] as const,
	sessionsSearch: (
		from: number | null,
		until: number | null,
		query: string,
		includeInternal = false,
	) => ["sessionsSearch", from, until, query, includeInternal] as const,
	explore: (key: string) => ["explore", key] as const,
	quotas: ["quotas"] as const,
	codexbarImportStatus: ["codexbarImportStatus"] as const,
	quotaHistory: (params: {
		providerId?: QuotaProviderId;
		accountKey?: string;
		windowId?: string;
		from?: number;
		until?: number;
	}) =>
		[
			"quotaHistory",
			params.providerId ?? "all",
			params.accountKey ?? "",
			params.windowId ?? "",
			params.from ?? null,
			params.until ?? null,
		] as const,
	quotaValue: (
		params: {
			providerId?: QuotaProviderId;
			periodDays?: number;
			historyDays?: number;
		} = {},
	) =>
		[
			"quotaValue",
			params.providerId ?? "all",
			params.periodDays ?? 30,
			params.historyDays ?? 90,
		] as const,
};

export function useStatus() {
	return useQuery({
		queryKey: queryKeys.status,
		queryFn: ({ signal }) => api.status({ signal }),
		refetchInterval: (query) => {
			if (query.state.status === "error") return 3000;
			return query.state.data?.indexing || !query.state.data?.ready
				? 1200
				: 60_000;
		},
		refetchOnWindowFocus: true,
		staleTime: 0,
	});
}

export function useOverview(
	range: ResolvedRange,
	bucket?: "hour" | "day" | "week" | "month",
) {
	return useQuery({
		queryKey: queryKeys.overview(range.from, range.until, bucket),
		queryFn: ({ signal }) => api.overview(range, bucket, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 5 * 60_000,
	});
}

export function useSessions(range: ResolvedRange) {
	return useQuery({
		queryKey: queryKeys.sessions(range.from, range.until),
		queryFn: ({ signal }) => api.sessions(range, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 5 * 60_000,
	});
}

export function useProjects(range: ResolvedRange) {
	return useQuery({
		queryKey: queryKeys.projects(range.from, range.until),
		queryFn: ({ signal }) => api.projects(range, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 5 * 60_000,
	});
}

export function useModels(range: ResolvedRange) {
	return useQuery({
		queryKey: queryKeys.models(range.from, range.until),
		queryFn: ({ signal }) => api.models(range, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 5 * 60_000,
	});
}

export function useHarnesses(range: ResolvedRange) {
	return useQuery({
		queryKey: queryKeys.harnesses(range.from, range.until),
		queryFn: ({ signal }) => api.harnesses(range, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 5 * 60_000,
	});
}

export function useHeatmap() {
	return useQuery({
		queryKey: queryKeys.heatmap,
		queryFn: ({ signal }) => api.heatmap(53, { signal }),
		staleTime: 5 * 60_000,
	});
}

export function useSessionDetail(harness: string, sessionId: string) {
	return useQuery({
		queryKey: queryKeys.session(harness, sessionId),
		queryFn: ({ signal }) =>
			api.sessionDetail(harness, sessionId, "agent_full", { signal }),
		enabled: Boolean(harness && sessionId),
		staleTime: 5 * 60_000,
		retry: 1,
	});
}

export function useFilePreview(
	path: string | null | undefined,
	cwd?: string | null,
) {
	const trimmed = path?.trim() ?? "";
	return useQuery({
		queryKey: queryKeys.filePreview(trimmed, cwd),
		queryFn: ({ signal }) => api.filePreview(trimmed, cwd, { signal }),
		enabled: Boolean(trimmed),
		staleTime: 60_000,
		retry: false,
	});
}

export function useResolveSession(id: string, enabled: boolean) {
	const trimmed = id.trim();
	return useQuery({
		queryKey: ["resolve-session", trimmed] as const,
		queryFn: ({ signal }) => api.resolveSession(trimmed, { signal }),
		enabled: enabled && Boolean(trimmed),
		staleTime: 30_000,
	});
}

export function useSearch(
	query: string,
	enabled: boolean,
	includeInternal = false,
) {
	return useQuery({
		queryKey: queryKeys.search(query, includeInternal),
		queryFn: ({ signal }) => api.search(query, 15, { includeInternal, signal }),
		enabled,
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});
}

export function useSessionsSearch(
	range: ResolvedRange,
	query: string,
	enabled: boolean,
	includeInternal = false,
) {
	const trimmed = query.trim();
	return useQuery({
		queryKey: queryKeys.sessionsSearch(
			range.from,
			range.until,
			trimmed,
			includeInternal,
		),
		queryFn: ({ signal }) =>
			api.sessionsSearch(range, trimmed, { includeInternal, signal }),
		enabled: enabled && Boolean(trimmed),
		staleTime: 30_000,
		placeholderData: keepPreviousData,
	});
}

export function useRefreshData() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.refresh,
		onSuccess: async () => {
			if (typeof window !== "undefined") {
				window.dispatchEvent(new Event("coding-tokens:refresh-now"));
			}
			await queryClient.invalidateQueries({ queryKey: queryKeys.status });
		},
	});
}

export function useCancelRefresh() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.cancelRefresh,
		onSuccess: (result) => {
			if (result?.status) {
				queryClient.setQueryData(queryKeys.status, result.status);
			} else {
				void queryClient.invalidateQueries({ queryKey: queryKeys.status });
			}
		},
	});
}

function mergeSessionBatchIntoList(
	existing: SessionSummary[],
	batch: SyncBatchEvent,
): SessionSummary[] {
	const removed = new Set(batch.removedKeys);
	const byKey = new Map<string, SessionSummary>();
	for (const session of existing) {
		if (!removed.has(session.key)) {
			byKey.set(session.key, session);
		}
	}
	for (const session of batch.sessions) {
		byKey.set(session.key, session);
	}
	return [...byKey.values()].sort(
		(left, right) =>
			(right.lastActivityAt ?? right.startedAt ?? 0) -
			(left.lastActivityAt ?? left.startedAt ?? 0),
	);
}

export function useSyncStream(
	enabled: boolean,
	onDesktopNavigate?: (path: string) => void,
): void {
	const queryClient = useQueryClient();
	const lastInvalidateRef = useRef(0);
	const onDesktopNavigateRef = useRef(onDesktopNavigate);
	onDesktopNavigateRef.current = onDesktopNavigate;

	useEffect(() => {
		if (!enabled || typeof EventSource === "undefined") return;
		let closed = false;
		const source = new EventSource("/api/events");

		const onStatus = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const payload = JSON.parse(event.data) as StatusPayload;
				queryClient.setQueryData(queryKeys.status, payload);
			} catch {}
		};

		const onBatch = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const batch = JSON.parse(event.data) as SyncBatchEvent;
				queryClient.setQueryData<StatusPayload>(queryKeys.status, (prev) => {
					if (!prev) return prev;
					return {
						...prev,
						indexing: true,
						syncState: "syncing",
						progress: {
							...prev.progress,
							completed: batch.completedSessions,
							total: Math.max(prev.progress.total, batch.totalSessions),
							unit: "sessions",
							activeHarness: batch.harness,
						},
					};
				});
				queryClient.setQueriesData<SessionsPayload>(
					{ queryKey: ["sessions"] },
					(prev) => {
						if (!prev) return prev;
						return {
							...prev,
							sessions: mergeSessionBatchIntoList(prev.sessions, batch),
						};
					},
				);
				const now = Date.now();
				if (now - lastInvalidateRef.current > 2500) {
					lastInvalidateRef.current = now;
					void queryClient.invalidateQueries({
						predicate: (query) =>
							query.queryKey[0] === "overview" ||
							query.queryKey[0] === "projects" ||
							query.queryKey[0] === "models" ||
							query.queryKey[0] === "harnesses",
					});
				}
			} catch {}
		};

		const onTerminal = () => {
			if (closed) return;
			void queryClient.invalidateQueries({
				predicate: (query) => query.queryKey[0] !== "settings",
			});
		};

		const onDone = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const done = JSON.parse(event.data) as SyncDoneEvent;
				queryClient.setQueryData<StatusPayload>(queryKeys.status, (prev) =>
					prev
						? {
								...prev,
								indexing: false,
								syncState: "idle",
								canCancel: false,
								indexedAt: done.indexedAt,
								durationMs: done.durationMs,
								warnings: done.warnings,
							}
						: prev,
				);
			} catch {}
			onTerminal();
		};

		const onQuotaUpdated = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const payload = JSON.parse(event.data) as QuotaStatusPayload;
				queryClient.setQueryData(queryKeys.quotas, payload);
				void queryClient.invalidateQueries({ queryKey: ["quotaHistory"] });
				void queryClient.invalidateQueries({ queryKey: ["quotaValue"] });
				void queryClient.invalidateQueries({
					queryKey: queryKeys.codexbarImportStatus,
				});
			} catch {}
		};

		const onSettingsUpdated = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const payload = JSON.parse(event.data) as AppSettings;
				queryClient.setQueryData(queryKeys.settings, payload);
			} catch {}
		};

		const onDesktopNavigate = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const payload = JSON.parse(event.data) as { path?: string };
				if (typeof payload.path === "string" && payload.path.startsWith("/")) {
					onDesktopNavigateRef.current?.(payload.path);
				}
			} catch {}
		};

		source.addEventListener("sync:status", onStatus as EventListener);
		source.addEventListener("sync:batch", onBatch as EventListener);
		source.addEventListener("sync:done", onDone as EventListener);
		source.addEventListener("sync:cancelled", onTerminal);
		source.addEventListener("sync:error", onTerminal);
		source.addEventListener("quota:updated", onQuotaUpdated as EventListener);
		source.addEventListener(
			"settings:updated",
			onSettingsUpdated as EventListener,
		);
		source.addEventListener(
			"desktop:navigate",
			onDesktopNavigate as EventListener,
		);

		return () => {
			closed = true;
			source.close();
		};
	}, [enabled, queryClient]);
}

function mergeDetailItems(
	existing: DetailItem[],
	incoming: DetailItem[],
): DetailItem[] {
	const byId = new Map<string, DetailItem>();
	for (const item of existing) byId.set(item.id, item);
	for (const item of incoming) byId.set(item.id, item);
	return [...byId.values()].sort((left, right) => left.order - right.order);
}

function mergeTurnSummaries(
	existing: TurnSummary[],
	incoming: TurnSummary[],
): TurnSummary[] {
	const byId = new Map<string, TurnSummary>();
	for (const turn of existing) byId.set(turn.id, turn);
	for (const turn of incoming) byId.set(turn.id, turn);
	return [...byId.values()].sort((left, right) => left.index - right.index);
}

export function useLiveSessionStream(
	harness: string,
	sessionId: string,
	enabled: boolean,
): { isLive: boolean; lastPulseAt: number | null } {
	const queryClient = useQueryClient();
	const [isLive, setIsLive] = useState(false);
	const [lastPulseAt, setLastPulseAt] = useState<number | null>(null);

	useEffect(() => {
		setIsLive(false);
		setLastPulseAt(null);
		if (
			!enabled ||
			!harness ||
			!sessionId ||
			typeof EventSource === "undefined"
		) {
			return;
		}
		let closed = false;
		const url = `/api/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(sessionId)}/stream?level=agent_full`;
		const source = new EventSource(url);

		const onDelta = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const delta = JSON.parse(event.data) as LiveSessionDeltaEvent;
				setIsLive(delta.isLive);
				setLastPulseAt(delta.timestamp);
				queryClient.setQueryData<SessionDetailPayload>(
					queryKeys.session(harness, sessionId),
					(prev) => {
						if (!prev) return prev;
						const nextItems =
							delta.mode === "replace"
								? delta.items
								: mergeDetailItems(prev.items, delta.items);
						const nextTurns =
							delta.mode === "replace"
								? delta.turns
								: mergeTurnSummaries(prev.turns, delta.turns);
						return {
							...prev,
							summary: delta.summary,
							stats: delta.stats,
							items: nextItems,
							turns: nextTurns,
							totalItems: nextItems.length,
							...(delta.childSessions !== undefined
								? { childSessions: delta.childSessions }
								: {}),
							...(delta.subagentTotals !== undefined
								? { subagentTotals: delta.subagentTotals }
								: {}),
							...(delta.combinedTotals !== undefined
								? { combinedTotals: delta.combinedTotals }
								: {}),
						};
					},
				);
			} catch {}
		};

		const onHeartbeat = (event: MessageEvent<string>) => {
			if (closed) return;
			try {
				const payload = JSON.parse(event.data) as {
					isLive?: boolean;
					timestamp?: number;
				};
				if (typeof payload.isLive === "boolean") setIsLive(payload.isLive);
				if (typeof payload.timestamp === "number")
					setLastPulseAt(payload.timestamp);
			} catch {}
		};

		source.addEventListener("session:delta", onDelta as EventListener);
		source.addEventListener("session:heartbeat", onHeartbeat as EventListener);

		return () => {
			closed = true;
			source.close();
		};
	}, [harness, sessionId, enabled, queryClient]);

	return { isLive, lastPulseAt };
}

export function usePrefetchTabs(range: ResolvedRange, enabled: boolean): void {
	const queryClient = useQueryClient();
	const from = range.from;
	const until = range.until;
	const rangeRef = useRef(range);
	rangeRef.current = range;

	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		const prefetchKeys = [
			queryKeys.overview(from, until),
			queryKeys.sessions(from, until),
			queryKeys.projects(from, until),
			queryKeys.models(from, until),
			queryKeys.harnesses(from, until),
			queryKeys.heatmap,
		] as const;
		const timer = window.setTimeout(() => {
			if (cancelled) return;
			const targetRange = { ...rangeRef.current, from, until };
			const staleTime = 5 * 60_000;
			const tasks: Array<() => Promise<void>> = [
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.overview(from, until),
						queryFn: ({ signal }) =>
							api.overview(targetRange, undefined, { signal }),
						staleTime,
					}),
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.sessions(from, until),
						queryFn: ({ signal }) => api.sessions(targetRange, { signal }),
						staleTime,
					}),
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.projects(from, until),
						queryFn: ({ signal }) => api.projects(targetRange, { signal }),
						staleTime,
					}),
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.models(from, until),
						queryFn: ({ signal }) => api.models(targetRange, { signal }),
						staleTime,
					}),
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.harnesses(from, until),
						queryFn: ({ signal }) => api.harnesses(targetRange, { signal }),
						staleTime,
					}),
				() =>
					queryClient.prefetchQuery({
						queryKey: queryKeys.heatmap,
						queryFn: ({ signal }) => api.heatmap(53, { signal }),
						staleTime,
					}),
			];

			let nextIndex = 0;
			const runWorker = async () => {
				while (!cancelled) {
					const current = nextIndex;
					nextIndex += 1;
					const task = tasks[current];
					if (!task) return;
					try {
						await task();
					} catch {
						// ignore aborted or failed background prefetches
					}
				}
			};
			void Promise.all([runWorker(), runWorker()]);
		}, 250);

		return () => {
			cancelled = true;
			window.clearTimeout(timer);
			for (const queryKey of prefetchKeys) {
				void queryClient.cancelQueries(
					{
						queryKey,
						exact: true,
						predicate: (query) => query.getObserversCount() === 0,
					},
					{ revert: true, silent: true },
				);
			}
		};
	}, [enabled, from, until, queryClient]);
}

export interface ExploreQueryOptions {
	from: number | null;
	until: number | null;
	mode: ExploreMode;
	metric: ExploreMetric;
	dimension: ExploreDimension;
	bucket?: ExploreBucket;
	breakdown: ExploreDimension | "none";
	harnesses: string[];
	projects: string[];
	models: string[];
}

export function useExplore(
	options: ExploreQueryOptions,
): ReturnType<typeof useQuery<ExplorePayload>>;
export function useExplore(
	range: ResolvedRange,
	options: Omit<ExploreQueryOptions, "from" | "until">,
): ReturnType<typeof useQuery<ExplorePayload>>;
export function useExplore(
	rangeOrOptions: ResolvedRange | ExploreQueryOptions,
	maybeOptions?: Omit<ExploreQueryOptions, "from" | "until">,
) {
	const options: ExploreQueryOptions = maybeOptions
		? {
				...maybeOptions,
				from: (rangeOrOptions as ResolvedRange).from,
				until: (rangeOrOptions as ResolvedRange).until,
			}
		: (rangeOrOptions as ExploreQueryOptions);
	const key = JSON.stringify({
		...options,
		bucket: options.bucket ?? "auto",
		harnesses: [...options.harnesses].sort(),
		projects: [...options.projects].sort(),
		models: [...options.models].sort(),
	});
	return useQuery({
		queryKey: queryKeys.explore(key),
		queryFn: ({ signal }) => api.explore(options, { signal }),
		placeholderData: keepPreviousData,
		staleTime: 60_000,
	});
}

export function useAppSettings() {
	return useQuery({
		queryKey: queryKeys.settings,
		queryFn: ({ signal }) => api.settings({ signal }),
		staleTime: Number.POSITIVE_INFINITY,
	});
}

export function useUpdateAppSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.updateSettings,
		onMutate: async (partial) => {
			await queryClient.cancelQueries({ queryKey: queryKeys.settings });
			const previous = queryClient.getQueryData<AppSettings>(
				queryKeys.settings,
			);
			if (previous)
				queryClient.setQueryData<AppSettings>(queryKeys.settings, {
					...previous,
					...partial,
				});
			return { previous };
		},
		onError: (_error, _partial, context) => {
			if (context?.previous)
				queryClient.setQueryData(queryKeys.settings, context.previous);
		},
		onSuccess: (next) => queryClient.setQueryData(queryKeys.settings, next),
	});
}

function invalidatePricingDependents(
	queryClient: ReturnType<typeof useQueryClient>,
): Promise<void> {
	return queryClient.invalidateQueries({
		predicate: (query) =>
			query.queryKey[0] !== "settings" && query.queryKey[0] !== "pricing",
	});
}

export function usePricing() {
	return useQuery({
		queryKey: queryKeys.pricing,
		queryFn: ({ signal }) => api.pricing({ signal }),
		staleTime: 30_000,
		refetchInterval: (query) =>
			query.state.data?.status?.fetching ? 1000 : false,
	});
}

export function useSearchPricingCatalog(query: string, enabled: boolean) {
	return useQuery({
		queryKey: queryKeys.pricingCatalog(query),
		queryFn: ({ signal }) => api.searchPricingCatalog(query, 30, { signal }),
		enabled,
		placeholderData: keepPreviousData,
		staleTime: 60_000,
	});
}

export function useRefreshPricing() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.refreshPricing,
		onSuccess: async (data) => {
			queryClient.setQueryData(queryKeys.pricing, {
				status: data.status,
				settings: data.settings,
			});
			await invalidatePricingDependents(queryClient);
		},
	});
}

export function useUpdatePricingSettings() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.updatePricingSettings,
		onSuccess: async (data) => {
			queryClient.setQueryData(queryKeys.pricing, data);
			await invalidatePricingDependents(queryClient);
		},
	});
}

export function useUpsertPricingRule() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.upsertPricingRule,
		onSuccess: async (data) => {
			queryClient.setQueryData(queryKeys.pricing, data);
			await invalidatePricingDependents(queryClient);
		},
	});
}

export function useImportPricingRules() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({
			rules,
			replace,
		}: {
			rules: Record<string, CustomModelPriceRule>;
			replace?: boolean;
		}) => api.importPricingRules(rules, replace),
		onSuccess: async (data) => {
			queryClient.setQueryData(queryKeys.pricing, data);
			await invalidatePricingDependents(queryClient);
		},
	});
}

export function useDeletePricingRule() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.deletePricingRule,
		onSuccess: async (data) => {
			queryClient.setQueryData(queryKeys.pricing, data);
			await invalidatePricingDependents(queryClient);
		},
	});
}

function applyUpdateStateToStatusCache(
	queryClient: ReturnType<typeof useQueryClient>,
	updateState: AppUpdateState,
) {
	queryClient.setQueryData<StatusPayload>(queryKeys.status, (prev) => {
		if (!prev) return prev;
		return {
			...prev,
			appVersion: updateState.currentVersion,
			update: updateState,
		};
	});
}

export function useCheckForUpdate() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.checkForUpdate,
		onSuccess: (next) => applyUpdateStateToStatusCache(queryClient, next),
	});
}

export function useDownloadUpdate() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.downloadUpdate,
		onSuccess: (next) => applyUpdateStateToStatusCache(queryClient, next),
	});
}

export function useApplyUpdate() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: api.applyUpdate,
		onSuccess: (next) => applyUpdateStateToStatusCache(queryClient, next),
	});
}

export function useQuotas() {
	return useQuery({
		queryKey: queryKeys.quotas,
		queryFn: ({ signal }) => api.quotas({ signal }),
		staleTime: 30_000,
		refetchInterval: (query) => (query.state.data?.refreshing ? 1500 : false),
	});
}

function invalidateQuotaImportCaches(client: QueryClient) {
	return Promise.all([
		client.invalidateQueries({ queryKey: queryKeys.quotas }),
		client.invalidateQueries({ queryKey: ["quotaHistory"] }),
		client.invalidateQueries({ queryKey: ["quotaValue"] }),
		client.invalidateQueries({ queryKey: queryKeys.codexbarImportStatus }),
	]);
}

export function useCodexBarImportStatus(enabled = true) {
	return useQuery({
		queryKey: queryKeys.codexbarImportStatus,
		queryFn: ({ signal }) => api.getCodexBarImportStatus({ signal }),
		enabled,
		staleTime: 30_000,
	});
}

export function useImportCodexBarHistory() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: api.importCodexBarHistory,
		onSuccess: () => invalidateQuotaImportCaches(client),
	});
}

export function useClearCodexBarHistory() {
	const client = useQueryClient();
	return useMutation({
		mutationFn: () => api.clearCodexBarHistory(),
		onSuccess: () => invalidateQuotaImportCaches(client),
	});
}
export function useRefreshQuotas() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (providerIds?: QuotaProviderId[]) =>
			api.refreshQuotas(providerIds),
		onSuccess: async (payload) => {
			queryClient.setQueryData(queryKeys.quotas, payload);
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ["quotaHistory"] }),
				queryClient.invalidateQueries({ queryKey: ["quotaValue"] }),
			]);
		},
	});
}

export function useQuotaValue(
	params: {
		providerId?: QuotaProviderId;
		periodDays?: number;
		historyDays?: number;
	} = {},
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.quotaValue(params),
		queryFn: ({ signal }) => api.quotaValue(params, { signal }),
		enabled,
		staleTime: 60_000,
	});
}

export function useQuotaHistory(
	params: {
		providerId?: QuotaProviderId;
		accountKey?: string;
		windowId?: string;
		from?: number;
		until?: number;
	},
	enabled = true,
) {
	return useQuery({
		queryKey: queryKeys.quotaHistory(params),
		queryFn: ({ signal }) => api.quotaHistory(params, { signal }),
		enabled,

		staleTime: 60_000,
	});
}

export function useUpdateQuotaConfig() {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (patch: {
			providerId: QuotaProviderId;
			enabled?: boolean;
			region?: string;
			apiKey?: string | null;
			monthlyPriceUsd?: number | null;
		}) => api.updateQuotaConfig(patch),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: queryKeys.quotas }),
				queryClient.invalidateQueries({ queryKey: ["quotaValue"] }),
			]);
		},
	});
}
