import {
	type DetailItem,
	getHarnessLabel,
	type TurnSummary,
} from "@shared/types";
import { ArrowUpRight } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { EmptyState } from "~/components/empty-state";
import { HarnessDot } from "~/components/harness-badge";
import { ChatMarkdown } from "~/components/markdown/chat-markdown";
import { SessionRoleBadge } from "~/components/session-role-badge";
import { InspectorPushHistoryProvider } from "~/components/sessions/inspector-context";
import { formatCompactSubagentTitle } from "~/components/tool-renderers";
import { Skeleton } from "~/components/ui/skeleton";
import { TurnWorkGroup } from "~/components/work-group";
import {
	formatCost,
	formatDateTime,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useSessionDetail } from "~/lib/queries";
import type { InspectedTarget } from "~/lib/store";

type SubagentBlock =
	| { kind: "item"; item: DetailItem }
	| { kind: "work"; items: DetailItem[] };

function groupTurnBlocks(items: DetailItem[]): SubagentBlock[] {
	const blocks: SubagentBlock[] = [];
	let work: DetailItem[] = [];
	const flush = () => {
		if (work.length) blocks.push({ kind: "work", items: work });
		work = [];
	};
	for (const item of items) {
		if (
			item.kind === "reasoning" ||
			item.kind === "tool_call" ||
			item.kind === "tool_result"
		) {
			work.push(item);
		} else {
			flush();
			blocks.push({ kind: "item", item });
		}
	}
	flush();
	return blocks;
}

export function InspectorSubagentView({
	target,
}: {
	target: Extract<InspectedTarget, { kind: "subagent" }>;
}) {
	const t = useT();
	const resolvedHarness = target.harness ?? target.childSession.harness;
	const detail = useSessionDetail(
		resolvedHarness,
		target.childSession.sessionId,
	);

	const data = detail.data;
	const summary = data?.summary;
	const totals = summary?.totals ?? target.childSession.totals;
	const tokens = totalTokens(totals);
	const rawTitle = summary?.title ?? target.childSession.title;
	const roleLabel =
		summary?.subagentRole ??
		target.childSession.subagentRole ??
		summary?.subagentType ??
		target.childSession.subagentType ??
		null;
	const displayTitle = formatCompactSubagentTitle(
		localizeLabel(t, rawTitle),
		roleLabel,
	);
	const models = summary?.models ?? [];
	const sessionCwd = summary?.cwd ?? target.cwd ?? null;
	const childSessions = data?.childSessions;

	const turnGroups = useMemo(() => {
		if (!data)
			return [] as Array<{ turn: TurnSummary; blocks: SubagentBlock[] }>;
		const map = new Map<string, DetailItem[]>();
		for (const item of data.items) {
			if (
				item.role === "system" ||
				item.role === "developer" ||
				item.kind === "other" ||
				item.role === "other"
			) {
				continue;
			}
			const list = map.get(item.turnId) ?? [];
			list.push(item);
			map.set(item.turnId, list);
		}
		const ordered = data.turns.filter((turn) => map.has(turn.id));
		if (map.has("untracked")) {
			ordered.push({
				id: "untracked",
				index: -1,
				startedAt: null,
				endedAt: null,
				requests: 0,
				totals: data.summary.totals,
				models: [],
			});
		}
		return ordered.map((turn) => ({
			turn,
			blocks: groupTurnBlocks(map.get(turn.id) ?? []),
		}));
	}, [data]);

	return (
		<div className="flex flex-col">
			<div className="space-y-2 border-b border-border-subtle/60 px-3.5 py-2.5">
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0 flex-1 space-y-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<HarnessDot harness={resolvedHarness} />
							<span className="text-[11px] text-muted-foreground">
								{getHarnessLabel(resolvedHarness)}
							</span>
							<SessionRoleBadge
								isReview={summary?.isReview ?? target.childSession.isReview}
								isSubagent={
									summary?.isSubagent ?? target.childSession.isSubagent
								}
								subagentRole={
									summary?.subagentRole ?? target.childSession.subagentRole
								}
								subagentType={
									summary?.subagentType ?? target.childSession.subagentType
								}
								title={displayTitle}
							/>
						</div>
						<div
							className="select-text truncate text-[12.5px] font-medium text-foreground"
							title={rawTitle}
						>
							{displayTitle}
						</div>
					</div>
					<Link
						to={`/sessions/${resolvedHarness}/${encodeURIComponent(target.childSession.sessionId)}`}
						className="inline-flex shrink-0 items-center gap-1 rounded-md bg-surface px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-hover"
					>
						<span>{t("inspector.openInMainView")}</span>
						<ArrowUpRight className="size-3" />
					</Link>
				</div>

				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular">
					<span className="select-text">{formatCost(totals.costUsd)}</span>
					<span className="select-text">
						{t("count.tokens", {
							count: tokens,
							formatted: formatTokens(tokens),
						})}
					</span>
					{models.length > 0 ? (
						<span className="select-text truncate font-mono text-[10.5px]">
							{models
								.slice(0, 2)
								.map((model) => localizeLabel(t, model))
								.join(", ")}
						</span>
					) : null}
				</div>
			</div>

			<InspectorPushHistoryProvider value={true}>
				<div className="px-3.5 py-3">
					{detail.isLoading && !data ? (
						<div className="space-y-3">
							<Skeleton className="ml-auto h-10 w-4/5 rounded-2xl" />
							<Skeleton className="h-4 w-32 rounded-md" />
							<Skeleton className="h-24 w-full rounded-xl" />
						</div>
					) : detail.isError ? (
						<EmptyState
							title={t("error.sessionLoad")}
							description={detail.error.message}
							descriptionClassName="select-text"
						/>
					) : turnGroups.length === 0 ? (
						<EmptyState title={t("session.emptySession")} />
					) : (
						<div className="space-y-4">
							{turnGroups.map(({ turn, blocks }) => (
								<section
									key={turn.id}
									className="border-t border-border-subtle/45 pt-3 first:border-t-0 first:pt-0"
								>
									<div className="space-y-1">
										{blocks.map((block, index) => {
											if (block.kind === "work") {
												return (
													<TurnWorkGroup
														key={`work-${block.items[0]?.order ?? index}`}
														items={block.items}
														harness={resolvedHarness}
														sessionCwd={sessionCwd}
														childSessions={childSessions}
													/>
												);
											}
											const item = block.item;
											if (!item.text) return null;
											if (item.role === "user") {
												return (
													<div
														key={`${item.order}-${item.id}`}
														className="flex justify-end py-1.5"
													>
														<div className="max-w-[90%] rounded-2xl bg-user-bubble px-3 py-2 text-[12.5px] text-foreground">
															<ChatMarkdown
																content={item.text}
																sessionCwd={sessionCwd}
																childSessions={childSessions}
																harness={resolvedHarness}
																codeMaxHeightClass="max-h-60"
															/>
															{item.timestamp !== null ? (
																<div className="mt-1 select-none text-right text-[10px] text-muted-foreground/75 tabular">
																	{formatDateTime(item.timestamp)}
																</div>
															) : null}
														</div>
													</div>
												);
											}
											return (
												<div
													key={`${item.order}-${item.id}`}
													className="py-1.5"
												>
													<ChatMarkdown
														content={item.text}
														sessionCwd={sessionCwd}
														childSessions={childSessions}
														harness={resolvedHarness}
														className="text-[12.5px] leading-6"
														codeMaxHeightClass="max-h-60"
													/>
												</div>
											);
										})}
									</div>
								</section>
							))}
						</div>
					)}
				</div>
			</InspectorPushHistoryProvider>
		</div>
	);
}
