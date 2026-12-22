import { matchesSessionQuery, parseSearchQuery } from "@shared/search";
import type { HarnessName, SessionSummary } from "@shared/types";
import { HARNESS_LABELS } from "@shared/types";
import {
	useCallback,
	useDeferredValue,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useNavigationType, useSearchParams } from "react-router";
import type { FacetOption } from "~/components/facet-filter";
import { totalTokens } from "~/lib/format";
import { useResolvedRange } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import {
	useResolveSession,
	useSessions,
	useSessionsSearch,
	useStatus,
} from "~/lib/queries";
import { useRangeLabel } from "~/lib/range";
import { useSettings } from "~/lib/settings";
import { type SessionSortKey, useAppStore } from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";

const SESSION_FILTER_KEYS = [
	"harness",
	"project",
	"model",
	"q",
	"internal",
	"empty",
] as const;

function hasUrlSessionFilters(params: URLSearchParams): boolean {
	return SESSION_FILTER_KEYS.some((key) => params.has(key));
}

const EMPTY_SNIPPETS: Record<string, string> = {};

function sortSessions(
	rows: SessionSummary[],
	key: SessionSortKey,
	direction: "asc" | "desc" = key === "title" ? "asc" : "desc",
): SessionSummary[] {
	const sign = direction === "asc" ? 1 : -1;
	return [...rows].sort((left, right) => {
		if (key === "title") {
			return sign * left.title.localeCompare(right.title);
		}
		if (key === "cost") {
			return sign * (left.totals.costUsd - right.totals.costUsd);
		}
		if (key === "tokens") {
			return sign * (totalTokens(left.totals) - totalTokens(right.totals));
		}
		if (key === "requests") {
			return sign * (left.totals.requests - right.totals.requests);
		}
		return (
			sign *
			((left.lastActivityAt ?? left.startedAt ?? 0) -
				(right.lastActivityAt ?? right.startedAt ?? 0))
		);
	});
}

function groupMaxActivity(rows: SessionSummary[]): number {
	let max = 0;
	for (const row of rows) {
		const ts = row.lastActivityAt ?? row.startedAt ?? 0;
		if (ts > max) max = ts;
	}
	return max;
}

export function useSessionsFilter(options?: { syncUrl?: boolean }) {
	const syncUrl = options?.syncUrl ?? true;
	const range = useResolvedRange();
	const sessions = useSessions(range);
	const status = useStatus();
	const [searchParams, setSearchParams] = useSearchParams();
	const navigationType = useNavigationType();
	const { settings, update: updateSettings } = useSettings();
	const t = useT();
	const rangeLabel = useRangeLabel();

	const storeSessions = useAppStore((state) => state.sessions);
	const applySessionsUrlFilters = useAppStore(
		(state) => state.applySessionsUrlFilters,
	);
	const setSessionsPatch = useAppStore((state) => state.setSessionsPatch);
	const clearSessionsFilters = useAppStore(
		(state) => state.clearSessionsFilters,
	);
	const setSessionsExpanded = useAppStore((state) => state.setSessionsExpanded);
	const toggleSessionGroup = useAppStore((state) => state.toggleSessionGroup);

	const ownSyncRef = useRef<string | null>(null);
	const mountedRef = useRef(false);

	const buildSessionParams = useCallback(
		(
			base: URLSearchParams,
			slice: {
				harness: HarnessName | null;
				projects: string[];
				models: string[];
				query: string;
				includeInternal: boolean | null;
				showEmpty: boolean;
			},
		): URLSearchParams => {
			const next = new URLSearchParams();
			for (const key of ["range", "from", "to"]) {
				const value = base.get(key);
				if (value) next.set(key, value);
			}
			if (slice.harness) next.set("harness", slice.harness);
			for (const project of slice.projects) next.append("project", project);
			for (const model of slice.models) next.append("model", model);
			if (slice.query) next.set("q", slice.query);
			if (slice.includeInternal === true) next.set("internal", "1");
			else if (slice.includeInternal === false) next.set("internal", "0");
			if (slice.showEmpty) next.set("empty", "1");
			return next;
		},
		[],
	);

	useLayoutEffect(() => {
		if (!syncUrl) return;
		const rawSearch = searchParams.toString();
		if (ownSyncRef.current === rawSearch) {
			ownSyncRef.current = null;
			mountedRef.current = true;
			return;
		}
		if (
			hasUrlSessionFilters(searchParams) &&
			(!mountedRef.current || navigationType !== "POP")
		) {
			mountedRef.current = true;
			applySessionsUrlFilters({
				harness: (searchParams.get("harness") as HarnessName | null) ?? null,
				projects: searchParams.getAll("project"),
				models: searchParams.getAll("model"),
				query: (searchParams.get("q") ?? "").trim(),
				includeInternal: searchParams.has("internal")
					? searchParams.get("internal") === "1"
					: null,
				showEmpty: searchParams.get("empty") === "1",
			});
			return;
		}
		mountedRef.current = true;
		const current = useAppStore.getState().sessions;
		const mirrored = buildSessionParams(searchParams, current);
		const mirroredStr = mirrored.toString();
		if (mirroredStr !== rawSearch) {
			ownSyncRef.current = mirroredStr;
			setSearchParams(mirrored, { replace: true });
		}
	}, [
		syncUrl,
		searchParams,
		navigationType,
		applySessionsUrlFilters,
		buildSessionParams,
		setSearchParams,
	]);

	const harness = storeSessions.harness;
	const projects = storeSessions.projects;
	const models = storeSessions.models;
	const includeInternal =
		storeSessions.includeInternal !== null
			? storeSessions.includeInternal
			: settings.includeInternal;
	const showEmpty = storeSessions.showEmpty;
	const committedQuery = storeSessions.query;
	const [draftQuery, setDraftQuery] = useState(committedQuery);

	useEffect(() => {
		setDraftQuery(committedQuery);
	}, [committedQuery]);

	const bodySearch = useSessionsSearch(
		range,
		committedQuery,
		Boolean(committedQuery),
		includeInternal,
	);
	const grouped = storeSessions.grouped;
	const sort = storeSessions.sort;
	const [sortDirection, setSortDirection] = useState<"asc" | "desc">(
		sort === "title" ? "asc" : "desc",
	);
	const handleSetSort = useCallback(
		(nextSort: SessionSortKey) => {
			setSessionsPatch({ sort: nextSort });
			setSortDirection(nextSort === "title" ? "asc" : "desc");
		},
		[setSessionsPatch],
	);
	const toggleSortDirection = useCallback(() => {
		setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
	}, []);
	const expandedGroups = useMemo(
		() => new Set(storeSessions.expandedGroups),
		[storeSessions.expandedGroups],
	);

	const parsed = useMemo(
		() => parseSearchQuery(committedQuery),
		[committedQuery],
	);
	const hasFreshBodySearch =
		Boolean(committedQuery) && bodySearch.data?.query.trim() === committedQuery;
	const isBodySearching =
		Boolean(committedQuery) &&
		!hasFreshBodySearch &&
		!bodySearch.isError &&
		(bodySearch.isLoading || bodySearch.isFetching);
	const bodyMatchKeys = useMemo(() => {
		if (!hasFreshBodySearch || !bodySearch.data) return null;
		return new Set(bodySearch.data.keys);
	}, [hasFreshBodySearch, bodySearch.data]);
	const bodySnippets =
		hasFreshBodySearch && bodySearch.data
			? bodySearch.data.snippets
			: EMPTY_SNIPPETS;

	const all = sessions.data?.sessions ?? [];
	const childrenByParentKey = useMemo(() => {
		const map = new Map<string, SessionSummary[]>();
		for (const session of all) {
			if (!session.parentSessionId) continue;
			const parentKey = `${session.harness}:${session.parentSessionId}`;
			const list = map.get(parentKey) ?? [];
			list.push(session);
			map.set(parentKey, list);
		}
		for (const list of map.values()) {
			list.sort(
				(left, right) =>
					(left.startedAt ?? left.lastActivityAt ?? 0) -
					(right.startedAt ?? right.lastActivityAt ?? 0),
			);
		}
		return map;
	}, [all]);
	const projectSet = useMemo(() => new Set(projects), [projects]);
	const modelSet = useMemo(() => new Set(models), [models]);

	const matchesFilters = useCallback(
		(
			session: SessionSummary,
			omit?: "harness" | "project" | "model",
		): boolean => {
			if (omit !== "harness" && harness && session.harness !== harness)
				return false;
			if (
				omit !== "project" &&
				projectSet.size &&
				!projectSet.has(session.cwd ?? UNKNOWN_PROJECT_KEY)
			)
				return false;
			if (
				omit !== "model" &&
				modelSet.size &&
				!session.models.some((model) => modelSet.has(model))
			)
				return false;
			if (!includeInternal && (session.isSubagent || session.isReview))
				return false;
			if (!showEmpty && session.totals.requests === 0) return false;
			if (!committedQuery) return true;
			if (bodyMatchKeys) return bodyMatchKeys.has(session.key);
			return matchesSessionQuery(
				{
					key: session.key,
					title: session.title,
					projectName: session.projectName,
					cwd: session.cwd,
					harness: `${session.harness} ${HARNESS_LABELS[session.harness]}`,
					models: session.models,
					sessionId: session.sessionId,
					isSubagent: session.isSubagent,
					hasTranscript: session.hasTranscript,
					costUsd: session.totals.costUsd,
				},
				parsed,
			);
		},
		[
			harness,
			projectSet,
			modelSet,
			includeInternal,
			showEmpty,
			committedQuery,
			bodyMatchKeys,
			parsed,
		],
	);

	const filtered = useMemo(() => {
		const rows = all.filter((session) => matchesFilters(session));
		return sortSessions(rows, sort, sortDirection);
	}, [all, matchesFilters, sort, sortDirection]);

	const directIdLookup = useResolveSession(
		committedQuery,
		Boolean(committedQuery) && filtered.length === 0,
	);
	const directIdMatches = directIdLookup.data?.matches ?? [];

	const harnessBaseSessions = useMemo(
		() => all.filter((session) => matchesFilters(session, "harness")),
		[all, matchesFilters],
	);

	const counts = useMemo(() => {
		const map = new Map<HarnessName, number>();
		for (const session of harnessBaseSessions) {
			map.set(session.harness, (map.get(session.harness) ?? 0) + 1);
		}
		return map;
	}, [harnessBaseSessions]);

	const groups = useMemo(() => {
		if (!grouped) return null;
		const map = new Map<string, SessionSummary[]>();
		for (const session of filtered) {
			const key = session.cwd ?? UNKNOWN_PROJECT_KEY;
			const list = map.get(key) ?? [];
			list.push(session);
			map.set(key, list);
		}
		return [...map.entries()].sort(
			(left, right) => groupMaxActivity(right[1]) - groupMaxActivity(left[1]),
		);
	}, [filtered, grouped]);

	const deferredFiltered = useDeferredValue(filtered);
	const deferredGroups = useDeferredValue(groups);

	const projectOptions = useMemo<FacetOption[]>(() => {
		const labels = new Map<string, string>();
		for (const session of all) {
			const projectKey = session.cwd ?? UNKNOWN_PROJECT_KEY;
			if (!labels.has(projectKey)) {
				labels.set(
					projectKey,
					session.cwd
						? localizeLabel(t, session.projectName)
						: t("projects.unknown"),
				);
			}
		}
		const map = new Map<string, FacetOption>();
		for (const session of all) {
			if (!matchesFilters(session, "project")) continue;
			const projectKey = session.cwd ?? UNKNOWN_PROJECT_KEY;
			const current = map.get(projectKey);
			if (current) current.count += 1;
			else {
				map.set(projectKey, {
					value: projectKey,
					label: session.cwd
						? localizeLabel(t, session.projectName)
						: t("projects.unknown"),
					count: 1,
				});
			}
		}
		for (const selectedCwd of projects) {
			if (!map.has(selectedCwd)) {
				map.set(selectedCwd, {
					value: selectedCwd,
					label:
						selectedCwd === UNKNOWN_PROJECT_KEY
							? t("projects.unknown")
							: (labels.get(selectedCwd) ??
								(selectedCwd.split("/").at(-1) || selectedCwd)),
					count: 0,
				});
			}
		}
		return [...map.values()].sort((left, right) => right.count - left.count);
	}, [all, matchesFilters, projects, t]);

	const modelOptions = useMemo<FacetOption[]>(() => {
		const map = new Map<string, FacetOption>();
		for (const session of all) {
			if (!matchesFilters(session, "model")) continue;
			for (const model of session.models) {
				const current = map.get(model);
				if (current) current.count += 1;
				else map.set(model, { value: model, label: model, count: 1 });
			}
		}
		for (const selectedModel of models) {
			if (!map.has(selectedModel)) {
				map.set(selectedModel, {
					value: selectedModel,
					label: selectedModel,
					count: 0,
				});
			}
		}
		return [...map.values()].sort((left, right) => right.count - left.count);
	}, [all, matchesFilters, models]);

	const hasFilters = Boolean(
		harness ||
			projects.length ||
			models.length ||
			includeInternal ||
			showEmpty ||
			committedQuery,
	);

	const filterSignature = `${range.from ?? ""}\n${range.until ?? ""}\n${harness ?? ""}\n${projects.join(",")}\n${models.join(",")}\n${includeInternal}\n${showEmpty}\n${committedQuery}`;
	useEffect(() => {
		if (!grouped || !groups?.length) return;
		if (storeSessions.expandedSignature === filterSignature) return;
		const firstGroup = groups[0]?.[0];
		setSessionsExpanded(firstGroup ? [firstGroup] : [], filterSignature);
	}, [
		filterSignature,
		storeSessions.expandedSignature,
		grouped,
		groups,
		setSessionsExpanded,
	]);

	const allGroupKeys = groups?.map(([key]) => key) ?? [];
	const allExpanded =
		allGroupKeys.length > 0 &&
		allGroupKeys.every((key) => expandedGroups.has(key));

	function updateSessionFilters(
		patch: Partial<{
			harness: HarnessName | null;
			projects: string[];
			models: string[];
			query: string;
			includeInternal: boolean | null;
			showEmpty: boolean;
		}>,
	): void {
		setSessionsPatch({
			...patch,
			groupLimit: 30,
			ungroupedLimit: 80,
			expandedGroupLimits: {},
		});
		if (syncUrl) {
			const nextSlice = { ...useAppStore.getState().sessions, ...patch };
			const nextParams = buildSessionParams(searchParams, nextSlice);
			ownSyncRef.current = nextParams.toString();
			setSearchParams(nextParams, { replace: true });
		}
	}

	function commitSearch(value: string): void {
		updateSessionFilters({ query: value.trim() });
	}

	function clearSearch(): void {
		setDraftQuery("");
		updateSessionFilters({ query: "" });
	}

	function clearFilters(): void {
		setDraftQuery("");
		clearSessionsFilters();
		if (syncUrl) {
			const next = new URLSearchParams();
			for (const key of ["range", "from", "to"]) {
				const value = searchParams.get(key);
				if (value) next.set(key, value);
			}
			ownSyncRef.current = next.toString();
			setSearchParams(next, { replace: true });
		}
	}

	function toggleInternal(): void {
		const next = !includeInternal;
		updateSessionFilters({ includeInternal: next });
		updateSettings({ includeInternal: next });
	}

	return {
		range,
		rangeLabel,
		sessions,
		status,
		harness,
		projects,
		models,
		includeInternal,
		showEmpty,
		committedQuery,
		draftQuery,
		setDraftQuery,
		grouped,
		sort,
		sortDirection,
		setSort: handleSetSort,
		toggleSortDirection,
		expandedGroups,
		parsed,
		isBodySearching,
		bodySnippets,
		allSessions: all,
		childrenByParentKey,
		filtered,
		deferredFiltered,
		groups,
		deferredGroups,
		directIdMatches,
		harnessBaseSessions,
		counts,
		projectOptions,
		modelOptions,
		hasFilters,
		allGroupKeys,
		allExpanded,
		setSessionsPatch,
		setSessionsExpanded,
		toggleGroup: toggleSessionGroup,
		updateSessionFilters,
		commitSearch,
		clearSearch,
		clearFilters,
		toggleInternal,
		defaultDetailLevel: settings.defaultDetailLevel,
	};
}
