import type { SessionSummary } from "@shared/types";
import { cn } from "cn";
import { ChevronRight, GitBranch } from "lucide-react";
import { memo, useState } from "react";
import { Link } from "react-router";
import { EmptyState } from "~/components/empty-state";
import { HarnessDot } from "~/components/harness-badge";
import { Highlight } from "~/components/highlight";
import { ModelBrandIcon } from "~/components/model-badge";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { formatCompactSubagentTitle } from "~/components/tool-renderers";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import {
	formatCost,
	formatNumber,
	formatSmartDate,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useProgressiveLimit } from "~/lib/hooks";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useAppStore } from "~/lib/store";
import { UNKNOWN_PROJECT_KEY } from "~/lib/time-range";

const EMPTY_CHILDREN: SessionSummary[] = [];

const SessionRow = memo(function SessionRow({
	session,
	snippet,
	terms,
	childrenSessions = EMPTY_CHILDREN,
	defaultChildrenOpen = false,
	nested = false,
}: {
	session: SessionSummary;
	snippet?: string;
	terms: string[];
	childrenSessions?: SessionSummary[];
	defaultChildrenOpen?: boolean;
	nested?: boolean;
}) {
	const t = useT();
	const [childrenOpen, setChildrenOpen] = useState(defaultChildrenOpen);
	const findParam = terms[0] ? `?find=${encodeURIComponent(terms[0])}` : "";
	const sessionTo = `/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}${findParam}`;
	const modelSummary = session.models.length
		? session.models
				.slice(0, 2)
				.map((model) => localizeLabel(t, model))
				.join(", ")
		: null;
	const hasChildren = childrenSessions.length > 0;
	const isChildrenExpanded =
		hasChildren && (childrenOpen || defaultChildrenOpen);
	const roleLabel = session.subagentRole || session.subagentType || null;
	const localizedTitle = localizeLabel(t, session.title);
	const displayTitle = nested
		? formatCompactSubagentTitle(localizedTitle, roleLabel)
		: localizedTitle;

	return (
		<div>
			<div
				className={cn(
					"group flex items-center gap-3.5 rounded-xl px-3.5 transition-colors hover:bg-hover/75",
					nested ? "py-2" : "py-2.5",
				)}
			>
				<HarnessDot harness={session.harness} />
				{session.isLive ? (
					<span
						className="size-1.5 shrink-0 rounded-full bg-success"
						title={t("session.live")}
					/>
				) : null}
				<div className="min-w-0 flex-1">
					<Link to={sessionTo} className="flex min-w-0 items-center gap-2">
						<span
							className={cn(
								"truncate font-medium text-foreground",
								nested ? "text-[12.5px]" : "text-[13px]",
							)}
						>
							<Highlight text={displayTitle} terms={terms} />
						</span>
						{nested ? (
							<>
								{session.isReview ? (
									<Badge
										variant="subtle"
										className="rounded-md px-1.5 py-0 text-[9.5px]"
									>
										{t("session.review")}
									</Badge>
								) : null}
								{roleLabel &&
								displayTitle.toLowerCase() !== roleLabel.toLowerCase() ? (
									<Badge
										variant="secondary"
										className="max-w-32 truncate rounded-md px-1.5 py-0 font-mono text-[9.5px]"
										title={roleLabel}
									>
										{roleLabel}
									</Badge>
								) : null}
							</>
						) : (
							<SessionRoleBadge
								isReview={session.isReview}
								isSubagent={session.isSubagent}
								subagentRole={session.subagentRole}
								subagentType={session.subagentType}
							/>
						)}
					</Link>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
						<Link
							to={sessionTo}
							className="truncate transition-colors hover:text-foreground"
						>
							{localizeLabel(t, session.projectName)}
						</Link>
						{modelSummary ? (
							<span className="inline-flex min-w-0 items-center gap-1.5 truncate">
								<ModelBrandIcon model={session.models[0]} className="size-3" />
								<span className="truncate">{modelSummary}</span>
							</span>
						) : null}
						<span>{formatSmartDate(session.lastActivityAt)}</span>
						{hasChildren ? (
							<button
								type="button"
								aria-expanded={isChildrenExpanded}
								aria-label={t("session.subagents")}
								title={t("count.subagents", {
									count: childrenSessions.length,
									formatted: formatNumber(childrenSessions.length),
								})}
								onClick={() => setChildrenOpen((prev) => !prev)}
								className={cn(
									"inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-surface hover:text-foreground tabular",
									isChildrenExpanded && "bg-surface text-foreground",
								)}
							>
								<GitBranch className="size-2.5" />
								<span>{formatNumber(childrenSessions.length)}</span>
								<ChevronRight
									className={cn(
										"size-2.5 transition-transform duration-150",
										isChildrenExpanded && "rotate-90",
									)}
								/>
							</button>
						) : null}
					</div>
					{snippet ? (
						<Link
							to={sessionTo}
							className="mt-1 block truncate text-[11px] text-muted-foreground/90"
						>
							<Highlight text={snippet} terms={terms} />
						</Link>
					) : null}
				</div>
				<Link
					to={sessionTo}
					className="hidden shrink-0 items-center gap-5 text-right text-[12px] tabular sm:flex"
				>
					<div className="w-20 text-foreground/85">
						{formatTokens(totalTokens(session.totals))}
					</div>
					<div className="w-16 font-medium text-foreground">
						{formatCost(session.totals.costUsd)}
					</div>
				</Link>
			</div>

			{isChildrenExpanded ? (
				<div className="ml-6 mt-0.5 space-y-0.5 border-l border-border/50 pl-3">
					{childrenSessions.map((child) => (
						<SessionRow key={child.key} session={child} terms={terms} nested />
					))}
				</div>
			) : null}
		</div>
	);
});

function buildTopLevelRows(
	rows: SessionSummary[],
	includeInternal: boolean,
	childrenByParentKey?: Map<string, SessionSummary[]>,
): {
	topRows: SessionSummary[];
	nestedChildrenFor: (session: SessionSummary) => SessionSummary[];
} {
	if (!childrenByParentKey || childrenByParentKey.size === 0) {
		return {
			topRows: rows,
			nestedChildrenFor: () => EMPTY_CHILDREN,
		};
	}

	const rowKeySet = new Set(rows.map((row) => row.key));
	const hiddenChildKeys = new Set<string>();
	if (includeInternal) {
		for (const row of rows) {
			if (!row.parentSessionId) continue;
			const parentKey = `${row.harness}:${row.parentSessionId}`;
			if (rowKeySet.has(parentKey)) {
				hiddenChildKeys.add(row.key);
			}
		}
	}

	const topRows = includeInternal
		? rows.filter((row) => !hiddenChildKeys.has(row.key))
		: rows;

	return {
		topRows,
		nestedChildrenFor: (session) =>
			childrenByParentKey.get(session.key) ?? EMPTY_CHILDREN,
	};
}

function ExpandedGroupRows({
	cwd,
	rows,
	snippets,
	terms,
	includeInternal,
	childrenByParentKey,
}: {
	cwd: string;
	rows: SessionSummary[];
	snippets: Record<string, string>;
	terms: string[];
	includeInternal: boolean;
	childrenByParentKey?: Map<string, SessionSummary[]>;
}) {
	const { topRows, nestedChildrenFor } = buildTopLevelRows(
		rows,
		includeInternal,
		childrenByParentKey,
	);
	const storedLimit = useAppStore(
		(state) => state.sessions.expandedGroupLimits[cwd] ?? 60,
	);
	const setExpandedGroupRowLimit = useAppStore(
		(state) => state.setExpandedGroupRowLimit,
	);
	const { limit, hasMore, sentinelRef } = useProgressiveLimit(
		topRows.length,
		60,
		60,
		terms.length > 0,
		undefined,
		{
			limit: storedLimit,
			onLimitChange: (next) => setExpandedGroupRowLimit(cwd, next),
		},
	);
	const visible = topRows.slice(0, limit);
	return (
		<div className="mt-0.5 space-y-0.5 pl-3">
			{visible.map((session) => (
				<SessionRow
					key={session.key}
					session={session}
					snippet={snippets[session.key]}
					terms={terms}
					childrenSessions={nestedChildrenFor(session)}
					defaultChildrenOpen={includeInternal}
				/>
			))}
			{hasMore ? <div ref={sentinelRef} className="h-px" /> : null}
		</div>
	);
}

export function SessionList({
	loading,
	error,
	filtered,
	groups,
	expandedGroups,
	forceExpand,
	snippets,
	terms,
	hasFilters,
	includeInternal = false,
	childrenByParentKey,
	onToggleGroup,
	onClearFilters,
}: {
	loading: boolean;
	error?: string | null;
	filtered: SessionSummary[];
	groups: Array<[string, SessionSummary[]]> | null;
	expandedGroups: Set<string>;
	forceExpand: boolean;
	snippets: Record<string, string>;
	terms: string[];
	hasFilters: boolean;
	includeInternal?: boolean;
	childrenByParentKey?: Map<string, SessionSummary[]>;
	onToggleGroup: (cwd: string) => void;
	onClearFilters: () => void;
}) {
	const t = useT();
	const ungroupedLimit = useAppStore((state) => state.sessions.ungroupedLimit);
	const groupLimit = useAppStore((state) => state.sessions.groupLimit);
	const setSessionUngroupedLimit = useAppStore(
		(state) => state.setSessionUngroupedLimit,
	);
	const setSessionGroupLimit = useAppStore(
		(state) => state.setSessionGroupLimit,
	);
	const { topRows: flatTopRows, nestedChildrenFor: flatNestedChildrenFor } =
		buildTopLevelRows(filtered, includeInternal, childrenByParentKey);
	const ungroupedWindow = useProgressiveLimit(
		flatTopRows.length,
		80,
		80,
		false,
		undefined,
		{ limit: ungroupedLimit, onLimitChange: setSessionUngroupedLimit },
	);
	const groupWindow = useProgressiveLimit(
		groups?.length ?? 0,
		30,
		30,
		false,
		undefined,
		{ limit: groupLimit, onLimitChange: setSessionGroupLimit },
	);

	if (loading) {
		return (
			<div className="mt-4 space-y-2">
				{Array.from({ length: 8 }, (_, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: static placeholder list
					<Skeleton key={index} className="h-14 rounded-xl" />
				))}
			</div>
		);
	}

	if (error) {
		return (
			<div className="mt-4 rounded-xl bg-destructive-surface p-4 text-sm text-destructive">
				{t("error.usageLoad")} {error}
			</div>
		);
	}

	if (filtered.length === 0) {
		return (
			<EmptyState
				className="mt-6"
				title={t("empty.sessionsFilters")}
				description={t("empty.trySearch")}
				action={
					hasFilters ? (
						<Button variant="subtle" size="sm" onClick={onClearFilters}>
							{t("common.clear")}
						</Button>
					) : undefined
				}
			/>
		);
	}

	if (!groups) {
		const visibleRows = flatTopRows.slice(0, ungroupedWindow.limit);
		return (
			<>
				<div className="mt-3 space-y-0.5">
					{visibleRows.map((session) => (
						<SessionRow
							key={session.key}
							session={session}
							snippet={snippets[session.key]}
							terms={terms}
							childrenSessions={flatNestedChildrenFor(session)}
							defaultChildrenOpen={includeInternal}
						/>
					))}
				</div>
				{ungroupedWindow.hasMore ? (
					<div ref={ungroupedWindow.sentinelRef} className="h-px" />
				) : null}
			</>
		);
	}

	const visibleGroups = groups.slice(0, groupWindow.limit);
	return (
		<div className="mt-3 space-y-3">
			{visibleGroups.map(([cwd, rows]) => {
				const open = forceExpand || expandedGroups.has(cwd);
				const cost = rows.reduce(
					(sum, session) => sum + session.totals.costUsd,
					0,
				);
				const tokens = rows.reduce(
					(sum, session) => sum + totalTokens(session.totals),
					0,
				);
				return (
					<div key={cwd}>
						<button
							type="button"
							onClick={() => onToggleGroup(cwd)}
							aria-expanded={open}
							className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-hover/65"
						>
							<ChevronRight
								className={cn(
									"size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
									open && "rotate-90",
								)}
							/>
							<span className="text-[12.5px] font-semibold text-foreground">
								{cwd === UNKNOWN_PROJECT_KEY
									? t("projects.unknown")
									: localizeLabel(t, rows[0]?.projectName)}
							</span>
							{cwd !== UNKNOWN_PROJECT_KEY ? (
								<span className="truncate font-mono text-[10.5px] text-muted-foreground/75">
									{cwd}
								</span>
							) : null}
							<span className="ml-auto flex shrink-0 items-center gap-3 text-[11px] text-muted-foreground tabular">
								<span>
									{t("count.sessions", {
										count: rows.length,
										formatted: formatNumber(rows.length),
									})}
								</span>
								<span>{formatTokens(tokens)}</span>
								<span className="font-medium text-foreground/85">
									{formatCost(cost)}
								</span>
							</span>
						</button>
						{open ? (
							<ExpandedGroupRows
								cwd={cwd}
								rows={rows}
								snippets={snippets}
								terms={terms}
								includeInternal={includeInternal}
								childrenByParentKey={childrenByParentKey}
							/>
						) : null}
					</div>
				);
			})}
			{groupWindow.hasMore ? (
				<div ref={groupWindow.sentinelRef} className="h-px" />
			) : null}
		</div>
	);
}
