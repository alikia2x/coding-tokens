import type {
	DetailItem,
	HarnessName,
	LinkedSessionSummary,
	SessionDetailLevel,
	TurnSummary,
} from "@shared/types";
import { cn } from "cn";
import { ChevronRight, PanelRightOpen, Send, Wrench } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { CodeViewer } from "~/components/code/code-viewer";
import { ChatMarkdown } from "~/components/markdown/chat-markdown";
import { MessageQuoteBlock } from "~/components/message-quote";
import { TurnWorkGroup } from "~/components/work-group";
import {
	formatCost,
	formatDateTime,
	formatLatency,
	formatThroughput,
	formatTokens,
	totalTokens,
} from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useAppStore } from "~/lib/store";

type Block =
	| { kind: "item"; item: DetailItem }
	| { kind: "work"; items: DetailItem[] };

function blocksOf(items: DetailItem[]): Block[] {
	const blocks: Block[] = [];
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

function roleLabelKey(role: DetailItem["role"]): TranslationKey {
	if (role === "system") return "session.system";
	if (role === "developer") return "session.developer";
	return "common.other";
}

const SystemMetaBlock = memo(function SystemMetaBlock({
	item,
	harness,
}: {
	item: DetailItem;
	harness?: HarnessName;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const isInspected = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget?.id === item.id,
	);

	return (
		<div className="py-1 text-[11px]" data-item-id={item.id}>
			<div
				className={cn(
					"group/row flex items-center gap-1 rounded-lg px-2 transition-colors hover:bg-hover/65",
					isInspected && "bg-active-surface text-foreground",
				)}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
					className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2 py-1 text-left text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:outline-none"
				>
					<Wrench className="size-3.5 shrink-0" />
					<span>{t(roleLabelKey(item.role))}</span>
					<ChevronRight
						className={cn(
							"ml-auto size-3.5 shrink-0 transition-transform duration-150",
							open && "rotate-90",
						)}
					/>
				</button>
				{item.text ? (
					<button
						type="button"
						onClick={() =>
							openInspector({ kind: "item", id: item.id, harness, item })
						}
						aria-label={t("inspector.open")}
						title={t("inspector.open")}
						className={cn(
							"inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100",
							isInspected && "opacity-100 text-foreground",
						)}
					>
						<PanelRightOpen className="size-3" />
					</button>
				) : null}
			</div>
			{open && item.text ? (
				<div className="mt-1 ml-3 border-l-2 border-border/50 pl-3">
					<CodeViewer
						code={item.text}
						language="plain"
						showLineNumbers={false}
						stripPrefixes={false}
						maxHeightClass="max-h-72"
					/>
				</div>
			) : null}
		</div>
	);
});

function buildSegmentKeys(item: DetailItem): string[] {
	if (!item.segments?.length) return [];
	const seen = new Map<string, number>();
	return item.segments.map((segment) => {
		const base =
			segment.type === "quote"
				? `q:${segment.quote.kind}:${segment.quote.filePath ?? ""}:${segment.quote.startLine ?? ""}:${segment.quote.text?.slice(0, 32) ?? ""}`
				: `t:${segment.text.slice(0, 32)}`;
		const count = seen.get(base) ?? 0;
		seen.set(base, count + 1);
		return `${item.id}:${base}:${count}`;
	});
}

function extractIncomingAgentSender(inputText: string | null): string | null {
	if (!inputText) return null;
	try {
		const parsed = JSON.parse(inputText) as Record<string, unknown>;
		if (
			parsed &&
			typeof parsed === "object" &&
			typeof parsed.sender === "string" &&
			parsed.sender.trim()
		) {
			return parsed.sender.trim();
		}
	} catch {}
	return null;
}

const IncomingAgentMessageBlock = memo(function IncomingAgentMessageBlock({
	item,
	harness,
	sessionCwd,
	childSessions,
}: {
	item: DetailItem;
	harness?: HarnessName;
	sessionCwd?: string | null;
	childSessions?: LinkedSessionSummary[];
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const isInspected = useAppStore(
		(state) => state.sessionWorkspace.inspectedTarget?.id === item.id,
	);
	const sender = useMemo(
		() => extractIncomingAgentSender(item.inputText),
		[item.inputText],
	);
	const matchedSender = useMemo(
		() =>
			sender && childSessions
				? childSessions.find((child) => child.sessionId === sender)
				: undefined,
		[sender, childSessions],
	);
	const senderLabel = matchedSender?.title ?? sender;
	const preview = useMemo(() => {
		const line = item.text?.replace(/\s+/gu, " ").trim() ?? "";
		return line.length > 80 ? `${line.slice(0, 79)}…` : line;
	}, [item.text]);

	return (
		<div className="py-1 text-[11px]" data-item-id={item.id}>
			<div
				className={cn(
					"group/row flex items-center gap-1 rounded-lg px-2 transition-colors hover:bg-hover/65",
					isInspected && "bg-active-surface text-foreground",
				)}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
					className="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-2 py-1 text-left text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:outline-none"
				>
					<Send className="size-3.5 shrink-0" />
					<span className="shrink-0">{t("tool.action.agentMessage")}</span>
					{senderLabel ? (
						<span className="shrink-0 truncate font-mono text-[10.5px] text-foreground/85">
							{senderLabel}
						</span>
					) : null}
					{preview && !open ? (
						<span className="min-w-0 truncate text-[10.5px] text-muted-foreground/75">
							{preview}
						</span>
					) : null}
					<ChevronRight
						className={cn(
							"ml-auto size-3.5 shrink-0 transition-transform duration-150",
							open && "rotate-90",
						)}
					/>
				</button>
				{item.text ? (
					<button
						type="button"
						onClick={() =>
							openInspector({ kind: "item", id: item.id, harness, item })
						}
						aria-label={t("inspector.open")}
						title={t("inspector.open")}
						className={cn(
							"inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-opacity hover:bg-hover hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100",
							isInspected && "opacity-100 text-foreground",
						)}
					>
						<PanelRightOpen className="size-3" />
					</button>
				) : null}
			</div>
			{open && item.text ? (
				<div className="mt-1 ml-3 border-l-2 border-border/50 pl-3">
					<ChatMarkdown
						content={item.text}
						sessionCwd={sessionCwd}
						childSessions={childSessions}
						harness={harness}
						codeMaxHeightClass="max-h-72"
						className="text-[12.5px] leading-6"
					/>
				</div>
			) : null}
		</div>
	);
});

const MessageBlock = memo(function MessageBlock({
	item,
	harness,
	sessionCwd,
	childSessions,
}: {
	item: DetailItem;
	harness?: HarnessName;
	sessionCwd?: string | null;
	childSessions?: LinkedSessionSummary[];
}) {
	const segmentKeys = useMemo(() => buildSegmentKeys(item), [item]);

	if (item.kind === "other" && item.name === "agent_message") {
		return (
			<IncomingAgentMessageBlock
				item={item}
				harness={harness}
				sessionCwd={sessionCwd}
				childSessions={childSessions}
			/>
		);
	}

	if (
		item.role === "system" ||
		item.role === "developer" ||
		item.kind === "other" ||
		item.role === "other"
	) {
		return <SystemMetaBlock item={item} harness={harness} />;
	}

	const body =
		item.segments && item.segments.length > 0 ? (
			<div className="space-y-2.5">
				{item.segments.map((segment, index) => {
					const segmentKey = segmentKeys[index] ?? item.id;
					return segment.type === "quote" ? (
						<MessageQuoteBlock
							key={segmentKey}
							quote={segment.quote}
							sessionCwd={sessionCwd}
							childSessions={childSessions}
							harness={harness}
						/>
					) : (
						<ChatMarkdown
							key={segmentKey}
							content={segment.text}
							sessionCwd={sessionCwd}
							childSessions={childSessions}
							harness={harness}
						/>
					);
				})}
			</div>
		) : item.text ? (
			<ChatMarkdown
				content={item.text}
				sessionCwd={sessionCwd}
				childSessions={childSessions}
				harness={harness}
			/>
		) : null;

	if (item.role === "user") {
		return (
			<div className="group/user flex justify-end py-3" data-item-id={item.id}>
				<div className="max-w-[82%] rounded-2xl bg-user-bubble px-4 py-2.5 text-foreground">
					{body}
					{item.timestamp !== null ? (
						<div className="mt-1 select-none text-right text-[10px] text-muted-foreground/75 opacity-0 transition-opacity group-hover/user:opacity-100 tabular">
							{formatDateTime(item.timestamp)}
						</div>
					) : null}
				</div>
			</div>
		);
	}

	return (
		<div className="py-2.5" data-item-id={item.id}>
			{body}
		</div>
	);
});

export const SessionTurn = memo(function SessionTurn({
	turn,
	items,
	harness,
	sessionCwd,
	showRawIo = false,
	childSessions,
}: {
	turn: TurnSummary;
	items: DetailItem[];
	harness?: HarnessName;
	sessionCwd?: string | null;
	showRawIo?: boolean;
	childSessions?: LinkedSessionSummary[];
	level?: SessionDetailLevel;
}) {
	const t = useT();
	const blocks = useMemo(() => blocksOf(items), [items]);
	const turnLabel =
		turn.index >= 0
			? t("session.turnNumber", { index: turn.index + 1 })
			: t("session.untracked");
	const turnTokens = totalTokens(turn.totals);

	return (
		<section
			data-turn-id={turn.id}
			data-turn-index={turn.index}
			className="session-turn-section group/turn mt-2 border-t border-border-subtle/45 pb-3 pt-5 first:mt-0 first:border-t-0 first:pt-1"
		>
			<div className="space-y-1">
				{blocks.map((block, index) =>
					block.kind === "work" ? (
						<TurnWorkGroup
							key={`work-${block.items[0]?.order ?? index}`}
							items={block.items}
							harness={harness}
							sessionCwd={sessionCwd}
							showRawIo={showRawIo}
							childSessions={childSessions}
						/>
					) : (
						<MessageBlock
							key={`${block.item.order}-${block.item.id}`}
							item={block.item}
							harness={harness}
							sessionCwd={sessionCwd}
							childSessions={childSessions}
						/>
					),
				)}
			</div>
			<div className="mt-2 flex select-none flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground/85 transition-colors group-hover/turn:text-muted-foreground">
				<span className="font-medium text-foreground/80">{turnLabel}</span>
				{turn.startedAt ? (
					<span className="tabular">{formatDateTime(turn.startedAt)}</span>
				) : null}
				{turn.requests ? (
					<span>
						{t("count.tokens", {
							count: turnTokens,
							formatted: formatTokens(turnTokens),
						})}
					</span>
				) : null}
				{turn.requests ? <span>{formatCost(turn.totals.costUsd)}</span> : null}
				{turn.durationMs !== null &&
				turn.durationMs !== undefined &&
				turn.durationMs > 0 ? (
					<span className="tabular">{formatLatency(turn.durationMs)}</span>
				) : null}
				{turn.ttftMs !== null && turn.ttftMs !== undefined ? (
					<span className="tabular">
						{t("metric.ttft")} {formatLatency(turn.ttftMs)}
					</span>
				) : null}
				{turn.tokensPerSecond !== null &&
				turn.tokensPerSecond !== undefined &&
				turn.tokensPerSecond > 0 ? (
					<span className="tabular">
						{formatThroughput(turn.tokensPerSecond)}
					</span>
				) : null}
				{turn.models.length > 0 ? (
					<span className="truncate font-mono text-[10.5px] text-muted-foreground/80">
						{turn.models
							.slice(0, 2)
							.map((model) => localizeLabel(t, model))
							.join(", ")}
					</span>
				) : null}
			</div>
		</section>
	);
});
