import { cn } from "cn";
import { ChevronDown, ChevronUp } from "lucide-react";
import {
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { type DateLocaleCode, useDateLocale } from "~/lib/date-locale";
import { useT } from "~/lib/i18n";

export interface TurnMinimapEntry {
	id: string;
	index: number;
	startedAt: number | null;
	promptText: string;
}

interface PositionedEntry {
	entry: TurnMinimapEntry;
	position: number;
	turnNumber: number;
}

interface TurnGroup {
	id: string;
	items: PositionedEntry[];
	startNumber: number;
	endNumber: number;
	startedAt: number | null;
	endedAt: number | null;
}

type HoveredTarget =
	| { kind: "dot"; position: number }
	| { kind: "group"; groupIndex: number }
	| null;

const TARGET_GROUP_SIZE = 12;
const DOT_STRIDE_PX = 14;
const PREVIEW_VIEWPORT_MARGIN_PX = 12;
const PREVIEW_POPOVER_BASE_CLASS =
	"absolute left-7 z-30 -translate-y-1/2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-lg animate-in fade-in-0 slide-in-from-left-1 duration-150";

function getHoveredTargetKey(target: HoveredTarget): string | null {
	if (!target) return null;
	return target.kind === "dot"
		? `dot:${target.position}`
		: `group:${target.groupIndex}`;
}

function formatTurnTime(
	timestamp: number | null,
	localeCode: DateLocaleCode,
): string {
	if (timestamp === null || !Number.isFinite(timestamp)) return "";
	return new Intl.DateTimeFormat(localeCode, {
		hour: "numeric",
		minute: "2-digit",
	}).format(new Date(timestamp));
}

function formatTimeSpan(
	startedAt: number | null | undefined,
	endedAt: number | null | undefined,
	localeCode: DateLocaleCode,
): string | null {
	const start =
		startedAt !== null && startedAt !== undefined && Number.isFinite(startedAt)
			? new Date(startedAt)
			: null;
	const end =
		endedAt !== null && endedAt !== undefined && Number.isFinite(endedAt)
			? new Date(endedAt)
			: null;

	if (!start && !end) return null;
	if (start && !end) {
		return new Intl.DateTimeFormat(localeCode, {
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
		}).format(start);
	}
	if (!start && end) {
		return new Intl.DateTimeFormat(localeCode, {
			month: "short",
			day: "numeric",
			hour: "numeric",
			minute: "2-digit",
		}).format(end);
	}
	if (!start || !end) return null;

	const sameDay =
		start.getFullYear() === end.getFullYear() &&
		start.getMonth() === end.getMonth() &&
		start.getDate() === end.getDate();

	if (sameDay) {
		const datePart = new Intl.DateTimeFormat(localeCode, {
			month: "short",
			day: "numeric",
		}).format(start);
		const startTime = formatTurnTime(start.getTime(), localeCode);
		const endTime = formatTurnTime(end.getTime(), localeCode);
		if (startTime === endTime) return `${datePart}, ${startTime}`;
		return `${datePart}, ${startTime} - ${endTime}`;
	}

	const shortDate = new Intl.DateTimeFormat(localeCode, {
		month: "short",
		day: "numeric",
	});
	return `${shortDate.format(start)} - ${shortDate.format(end)}`;
}

function groupCapsuleHeightClass(count: number, maxCount: number): string {
	const ratio = maxCount > 0 ? count / maxCount : 1;
	if (ratio >= 0.85) return "h-6";
	if (ratio >= 0.6) return "h-5";
	if (ratio >= 0.35) return "h-4";
	return "h-3.5";
}

function buildTurnGroups(entries: TurnMinimapEntry[]): TurnGroup[] {
	const positioned: PositionedEntry[] = entries.map((entry, position) => ({
		entry,
		position,
		turnNumber: entry.index >= 0 ? entry.index + 1 : position + 1,
	}));

	const total = positioned.length;
	if (total === 0) return [];
	const chunkCount = Math.max(1, Math.round(total / TARGET_GROUP_SIZE));
	const baseSize = Math.floor(total / chunkCount);
	const remainder = total % chunkCount;

	const groups: TurnGroup[] = [];
	let cursor = 0;
	for (let chunkIdx = 0; chunkIdx < chunkCount; chunkIdx += 1) {
		const size = baseSize + (chunkIdx < remainder ? 1 : 0);
		const slice = positioned.slice(cursor, cursor + size);
		cursor += size;
		const first = slice[0];
		const last = slice.at(-1);
		if (!first || !last) continue;
		const timestamps = slice
			.map((item) => item.entry.startedAt)
			.filter((ts): ts is number => ts !== null && Number.isFinite(ts));
		groups.push({
			id: `${first.entry.id}-${last.entry.id}`,
			items: slice,
			startNumber: first.turnNumber,
			endNumber: last.turnNumber,
			startedAt: timestamps.length > 0 ? Math.min(...timestamps) : null,
			endedAt: timestamps.length > 0 ? Math.max(...timestamps) : null,
		});
	}
	return groups;
}

export const TurnMinimap = memo(function TurnMinimap({
	entries,
	activeTurnIndex,
	onSelectTurn,
}: {
	entries: TurnMinimapEntry[];
	activeTurnIndex: number;
	onSelectTurn: (turnIndex: number) => void;
}) {
	const t = useT();
	const { code: localeCode } = useDateLocale();
	const [viewportHeight, setViewportHeight] = useState(() =>
		typeof window !== "undefined" ? window.innerHeight : 900,
	);
	const [manuallyExpandedGroupId, setManuallyExpandedGroupId] = useState<
		string | null
	>(null);
	const [hoveredTarget, setHoveredTarget] = useState<HoveredTarget>(null);
	const [hoveredRowPos, setHoveredRowPos] = useState<number | null>(null);
	const [previewAnchor, setPreviewAnchor] = useState<{
		key: string;
		top: number;
	} | null>(null);
	const [scrollState, setScrollState] = useState({
		canScrollUp: false,
		canScrollDown: false,
	});
	const closeTimerRef = useRef<number | null>(null);
	const navRef = useRef<HTMLElement>(null);
	const wrapperRef = useRef<HTMLDivElement>(null);
	const trackRef = useRef<HTMLDivElement>(null);
	const popoverRef = useRef<HTMLElement>(null);

	const firstEntryId = entries[0]?.id ?? "";
	useEffect(() => {
		if (!firstEntryId) return;
		setManuallyExpandedGroupId(null);
		setHoveredTarget(null);
		setHoveredRowPos(null);
		setPreviewAnchor(null);
	}, [firstEntryId]);

	useEffect(() => {
		const onResize = () => setViewportHeight(window.innerHeight);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("resize", onResize);
			if (closeTimerRef.current !== null) {
				window.clearTimeout(closeTimerRef.current);
			}
		};
	}, []);

	const maxRailHeight = Math.max(220, Math.floor(viewportHeight * 0.58));
	const maxVisibleDots = Math.max(
		12,
		Math.floor(maxRailHeight / DOT_STRIDE_PX),
	);

	const activePosition = useMemo(() => {
		const idx = entries.findIndex((entry) => entry.index === activeTurnIndex);
		return Math.max(0, idx);
	}, [entries, activeTurnIndex]);

	const isGrouped = entries.length > maxVisibleDots;
	const groups = useMemo(
		() => (isGrouped ? buildTurnGroups(entries) : []),
		[isGrouped, entries],
	);

	const activeGroupId = useMemo(() => {
		if (!isGrouped) return null;
		const match = groups.find((group) =>
			group.items.some((item) => item.position === activePosition),
		);
		return match?.id ?? groups[0]?.id ?? null;
	}, [isGrouped, groups, activePosition]);

	useEffect(() => {
		if (!activeGroupId) return;
		setManuallyExpandedGroupId(null);
	}, [activeGroupId]);

	const cancelClose = useCallback(() => {
		if (closeTimerRef.current !== null) {
			window.clearTimeout(closeTimerRef.current);
			closeTimerRef.current = null;
		}
	}, []);

	const scheduleClose = useCallback(() => {
		cancelClose();
		closeTimerRef.current = window.setTimeout(() => {
			setHoveredTarget(null);
			setHoveredRowPos(null);
			setPreviewAnchor(null);
		}, 140);
	}, [cancelClose]);

	const syncScrollState = useCallback(() => {
		const el = trackRef.current;
		if (!el) return;
		const nextUp = el.scrollTop > 2;
		const nextDown = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
		setScrollState((prev) =>
			prev.canScrollUp === nextUp && prev.canScrollDown === nextDown
				? prev
				: { canScrollUp: nextUp, canScrollDown: nextDown },
		);
	}, []);

	const computePreviewTop = useCallback(
		(target: Exclude<HoveredTarget, null>, buttonEl?: HTMLElement | null) => {
			const wrapperEl = wrapperRef.current;
			if (!wrapperEl) return null;
			const targetEl =
				buttonEl ??
				trackRef.current?.querySelector<HTMLElement>(
					target.kind === "dot"
						? `[data-minimap-dot="${target.position}"]`
						: `[data-minimap-group="${target.groupIndex}"]`,
				);
			if (!targetEl) return null;

			const wrapperRect = wrapperEl.getBoundingClientRect();
			const buttonRect = targetEl.getBoundingClientRect();
			if (wrapperRect.height === 0 && buttonRect.height === 0) {
				return 0;
			}

			const buttonCenterY = buttonRect.top + buttonRect.height / 2;
			const popoverHeight =
				popoverRef.current?.getBoundingClientRect().height ?? 0;
			const halfHeight = popoverHeight / 2;

			const vpTop = PREVIEW_VIEWPORT_MARGIN_PX;
			const vpBottom = Math.max(
				vpTop,
				viewportHeight - PREVIEW_VIEWPORT_MARGIN_PX,
			);
			const navRect = navRef.current?.getBoundingClientRect();
			let boundsTop = vpTop;
			let boundsBottom = vpBottom;
			if (navRect && navRect.height > 0) {
				const intersectedTop = Math.max(vpTop, navRect.top);
				const intersectedBottom = Math.min(vpBottom, navRect.bottom);
				if (intersectedBottom > intersectedTop) {
					boundsTop = intersectedTop;
					boundsBottom = intersectedBottom;
				}
			}

			const minCenter = boundsTop + halfHeight;
			const maxCenter = boundsBottom - halfHeight;
			const clampedViewportCenter =
				minCenter > maxCenter
					? (boundsTop + boundsBottom) / 2
					: Math.min(maxCenter, Math.max(minCenter, buttonCenterY));

			return Math.round((clampedViewportCenter - wrapperRect.top) * 10) / 10;
		},
		[viewportHeight],
	);

	const syncPreviewPosition = useCallback(() => {
		if (!hoveredTarget) return;
		const key = getHoveredTargetKey(hoveredTarget);
		if (!key) return;
		const nextTop = computePreviewTop(hoveredTarget);
		if (nextTop === null) {
			setPreviewAnchor(null);
			return;
		}
		setPreviewAnchor((prev) =>
			prev && prev.key === key && Math.abs(prev.top - nextTop) < 0.5
				? prev
				: { key, top: nextTop },
		);
	}, [hoveredTarget, computePreviewTop]);

	const openPreviewTarget = useCallback(
		(target: Exclude<HoveredTarget, null>, buttonEl?: HTMLElement | null) => {
			cancelClose();
			const key = getHoveredTargetKey(target);
			const nextTop = computePreviewTop(target, buttonEl);
			setHoveredTarget(target);
			setHoveredRowPos(null);
			setPreviewAnchor(
				key !== null && nextTop !== null ? { key, top: nextTop } : null,
			);
		},
		[cancelClose, computePreviewTop],
	);

	const handleTrackScroll = useCallback(() => {
		syncScrollState();
		syncPreviewPosition();
	}, [syncScrollState, syncPreviewPosition]);

	const layoutKey = `${entries.length}:${isGrouped}:${manuallyExpandedGroupId ?? ""}:${activeGroupId ?? ""}:${maxRailHeight}`;
	const hoveredTargetKey = getHoveredTargetKey(hoveredTarget);

	useEffect(() => {
		const el = trackRef.current;
		if (!el || entries.length < 2) return;
		syncScrollState();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(syncScrollState);
		observer.observe(el);
		return () => observer.disconnect();
	}, [entries.length, syncScrollState]);

	useEffect(() => {
		if (!layoutKey) return;
		syncScrollState();
	}, [layoutKey, syncScrollState]);

	useLayoutEffect(() => {
		if (!layoutKey || !hoveredTargetKey) return;
		syncPreviewPosition();
	}, [hoveredTargetKey, layoutKey, syncPreviewPosition]);

	useEffect(() => {
		const trackNode = trackRef.current;
		if (!trackNode) return;
		const activeEl = trackNode.querySelector<HTMLElement>(
			`[data-minimap-dot="${activePosition}"]`,
		);
		if (activeEl && trackNode.clientHeight > 0) {
			const top = activeEl.offsetTop;
			const bottom = top + activeEl.offsetHeight;
			const viewTop = trackNode.scrollTop;
			const viewBottom = viewTop + trackNode.clientHeight;
			if (top < viewTop) {
				trackNode.scrollTop = top;
			} else if (bottom > viewBottom) {
				trackNode.scrollTop = bottom - trackNode.clientHeight;
			}
		}
		syncScrollState();
		syncPreviewPosition();
	}, [activePosition, syncScrollState, syncPreviewPosition]);

	if (entries.length < 2) return null;

	const maxGroupLen = groups.reduce(
		(max, group) => Math.max(max, group.items.length),
		0,
	);

	const inspectedGroup =
		hoveredTarget?.kind === "group"
			? groups[hoveredTarget.groupIndex]
			: undefined;
	const inspectedSingle =
		hoveredTarget?.kind === "dot" ? entries[hoveredTarget.position] : undefined;
	const inspectedSinglePos =
		hoveredTarget?.kind === "dot" ? hoveredTarget.position : 0;

	const groupFocusIndex = inspectedGroup
		? Math.max(
				0,
				inspectedGroup.items.findIndex(
					(item) =>
						item.position ===
						(hoveredRowPos !== null ? hoveredRowPos : activePosition),
				),
			)
		: 0;

	const resolvedPreviewTop =
		hoveredTargetKey !== null && previewAnchor?.key === hoveredTargetKey
			? previewAnchor.top
			: 0;

	const renderDotButton = (entry: TurnMinimapEntry, position: number) => {
		const isActive = position === activePosition;
		const isHovered =
			hoveredTarget?.kind === "dot" && hoveredTarget.position === position;
		const turnNumber = entry.index >= 0 ? entry.index + 1 : position + 1;
		return (
			<button
				key={entry.id}
				type="button"
				data-minimap-dot={position}
				data-minimap-active={isActive ? "true" : undefined}
				aria-label={t("session.turnNumber", { index: turnNumber })}
				aria-current={isActive ? "step" : undefined}
				onMouseEnter={(e) =>
					openPreviewTarget({ kind: "dot", position }, e.currentTarget)
				}
				onFocus={(e) =>
					openPreviewTarget({ kind: "dot", position }, e.currentTarget)
				}
				onClick={() => onSelectTurn(entry.index)}
				className="group flex h-2.5 w-5 shrink-0 items-center justify-center outline-none"
			>
				<span
					className={cn(
						"block size-1.5 rounded-full transition-all duration-150",
						isActive
							? "scale-110 bg-foreground shadow-2xs"
							: isHovered
								? "bg-foreground/80"
								: "bg-muted-foreground/45 group-hover:bg-muted-foreground/70",
					)}
				/>
			</button>
		);
	};

	return (
		<nav
			ref={navRef}
			aria-label={t("session.jumpToTurn")}
			onMouseEnter={cancelClose}
			onMouseLeave={scheduleClose}
			className="pointer-events-none absolute inset-y-12 left-2.5 z-20 hidden items-center xl:flex"
		>
			<div
				ref={wrapperRef}
				className="pointer-events-auto relative flex flex-col items-center"
			>
				{scrollState.canScrollUp ? (
					<button
						type="button"
						aria-label={t("inspector.previousStep")}
						onClick={() =>
							trackRef.current?.scrollBy({ top: -160, behavior: "smooth" })
						}
						className="mb-1 flex size-4 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:text-foreground"
					>
						<ChevronUp className="size-3" />
					</button>
				) : null}

				<div
					ref={trackRef}
					onScroll={handleTrackScroll}
					style={{ maxHeight: `${maxRailHeight}px` }}
					className="no-scrollbar flex flex-col items-center gap-1 overflow-y-auto py-0.5"
				>
					{isGrouped
						? groups.map((group, groupIdx) => {
								const expanded =
									group.id === activeGroupId ||
									group.id === manuallyExpandedGroupId;
								if (expanded) {
									return group.items.map(({ entry, position }) =>
										renderDotButton(entry, position),
									);
								}
								const isHovered =
									hoveredTarget?.kind === "group" &&
									hoveredTarget.groupIndex === groupIdx;
								const heightClass = groupCapsuleHeightClass(
									group.items.length,
									maxGroupLen,
								);
								return (
									<button
										key={group.id}
										type="button"
										data-minimap-group={groupIdx}
										aria-label={t("turns.range", {
											start: group.startNumber,
											end: group.endNumber,
										})}
										onMouseEnter={(e) =>
											openPreviewTarget(
												{ kind: "group", groupIndex: groupIdx },
												e.currentTarget,
											)
										}
										onFocus={(e) =>
											openPreviewTarget(
												{ kind: "group", groupIndex: groupIdx },
												e.currentTarget,
											)
										}
										onClick={() => {
											setManuallyExpandedGroupId(group.id);
											setHoveredTarget(null);
											setPreviewAnchor(null);
										}}
										className="group flex w-5 shrink-0 items-center justify-center py-0.5 outline-none"
									>
										<span
											className={cn(
												"block w-1.5 rounded-full transition-all duration-150",
												heightClass,
												isHovered
													? "bg-foreground/75"
													: "bg-muted-foreground/45 group-hover:bg-muted-foreground/70",
											)}
										/>
									</button>
								);
							})
						: entries.map((entry, position) =>
								renderDotButton(entry, position),
							)}
				</div>

				{scrollState.canScrollDown ? (
					<button
						type="button"
						aria-label={t("inspector.nextStep")}
						onClick={() =>
							trackRef.current?.scrollBy({ top: 160, behavior: "smooth" })
						}
						className="mt-1 flex size-4 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:text-foreground"
					>
						<ChevronDown className="size-3" />
					</button>
				) : null}

				{inspectedGroup ? (
					<section
						ref={popoverRef}
						aria-label={t("turns.range", {
							start: inspectedGroup.startNumber,
							end: inspectedGroup.endNumber,
						})}
						onMouseEnter={cancelClose}
						onMouseLeave={scheduleClose}
						style={{ top: `${resolvedPreviewTop}px` }}
						className={cn(PREVIEW_POPOVER_BASE_CLASS, "w-[308px]")}
					>
						<span
							aria-hidden="true"
							data-minimap-bridge="true"
							className="absolute inset-y-0 -left-2.5 w-3"
						/>
						<div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-1.5 pb-2 text-[11px] text-muted-foreground">
							<span className="font-medium text-foreground tabular">
								{t("turns.range", {
									start: inspectedGroup.startNumber,
									end: inspectedGroup.endNumber,
								})}
							</span>
							{formatTimeSpan(
								inspectedGroup.startedAt,
								inspectedGroup.endedAt,
								localeCode,
							) ? (
								<span className="truncate">
									{formatTimeSpan(
										inspectedGroup.startedAt,
										inspectedGroup.endedAt,
										localeCode,
									)}
								</span>
							) : null}
							<span className="ml-auto font-medium text-foreground/80 tabular">
								{groupFocusIndex + 1} / {inspectedGroup.items.length}
							</span>
						</div>

						<div className="max-h-[260px] space-y-0.5 overflow-y-auto pr-0.5">
							{inspectedGroup.items.map(({ entry, position, turnNumber }) => {
								const selected =
									hoveredRowPos !== null
										? position === hoveredRowPos
										: position === activePosition;
								const timeLabel = formatTurnTime(entry.startedAt, localeCode);
								return (
									<button
										key={entry.id}
										type="button"
										data-minimap-pos={position}
										onMouseEnter={() => setHoveredRowPos(position)}
										onClick={() => {
											setManuallyExpandedGroupId(inspectedGroup.id);
											onSelectTurn(entry.index);
											setHoveredTarget(null);
											setHoveredRowPos(null);
											setPreviewAnchor(null);
										}}
										className={cn(
											"flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors",
											selected
												? "bg-active-surface font-medium text-foreground"
												: "text-foreground/80 hover:bg-hover/70 hover:text-foreground",
										)}
									>
										<span className="w-14 shrink-0 text-[10.5px] text-muted-foreground tabular">
											{timeLabel || `#${turnNumber}`}
										</span>
										<span className="min-w-0 flex-1 truncate">
											{entry.promptText}
										</span>
									</button>
								);
							})}
						</div>
					</section>
				) : null}

				{inspectedSingle ? (
					<section
						ref={popoverRef}
						aria-label={t("session.turnNumber", {
							index:
								inspectedSingle.index >= 0
									? inspectedSingle.index + 1
									: inspectedSinglePos + 1,
						})}
						onMouseEnter={cancelClose}
						onMouseLeave={scheduleClose}
						style={{ top: `${resolvedPreviewTop}px` }}
						className={cn(PREVIEW_POPOVER_BASE_CLASS, "w-[290px]")}
					>
						<span
							aria-hidden="true"
							data-minimap-bridge="true"
							className="absolute inset-y-0 -left-2.5 w-3"
						/>
						<button
							type="button"
							data-minimap-pos={inspectedSinglePos}
							onClick={() => {
								onSelectTurn(inspectedSingle.index);
								setHoveredTarget(null);
								setPreviewAnchor(null);
							}}
							className="block w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover/70"
						>
							<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular">
								<span className="font-medium text-foreground">
									{t("session.turnNumber", {
										index:
											inspectedSingle.index >= 0
												? inspectedSingle.index + 1
												: inspectedSinglePos + 1,
									})}
								</span>
								{formatTurnTime(inspectedSingle.startedAt, localeCode) ? (
									<span>
										{formatTurnTime(inspectedSingle.startedAt, localeCode)}
									</span>
								) : null}
							</div>
							<p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-foreground/90">
								{inspectedSingle.promptText}
							</p>
						</button>
					</section>
				) : null}
			</div>
		</nav>
	);
});
