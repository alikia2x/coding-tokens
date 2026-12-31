import type { SessionDetailLevel } from "@shared/types";
import { cn } from "cn";
import { Check, ChevronDown, Download, Loader2, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DetailLevelSlider } from "~/components/detail-level-control";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Slider } from "~/components/ui/slider";
import { Switch } from "~/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { type DateLocaleCode, useDateLocale } from "~/lib/date-locale";
import { formatNumber } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";
import {
	type SessionExportRangeState,
	type TurnRangeMode,
	useAppStore,
} from "~/lib/store";

export type { TurnRangeMode };

export interface ExportTurnOption {
	turnNumber: number;
	startedAt: number | null;
	startMs?: number | null;
	endMs?: number | null;
	promptText: string;
}

export interface ExportSubagentWindow {
	startedAt: number | null;
	endedAt: number | null;
}

export interface SingleExportProgress {
	completed: number;
	total: number;
	currentTitle?: string;
}

export interface SingleExportOptions {
	level: SessionDetailLevel;
	includeTimestamps: boolean;
	includeTokenStats: boolean;
	includeReasoning: boolean;
	includeAgentMessages: boolean;
	includeSubagents: boolean;
	scopeSubagentsToRange?: boolean;
	turnStart?: number;
	turnEnd?: number;
}

export type TurnRangePresetId = "upToCurrent" | "fromCurrent" | "last10";

export interface TurnRangePreset {
	id: TurnRangePresetId;
	start: number;
	end: number;
}

export function clampTurnRange(
	start: number,
	end: number,
	totalTurns: number,
): [number, number] {
	const maxTurn = Math.max(1, Math.trunc(totalTurns));
	const safeStart = Number.isFinite(start)
		? Math.min(maxTurn, Math.max(1, Math.trunc(start)))
		: 1;
	const safeEnd = Number.isFinite(end)
		? Math.min(maxTurn, Math.max(1, Math.trunc(end)))
		: maxTurn;
	return safeStart <= safeEnd ? [safeStart, safeEnd] : [safeEnd, safeStart];
}

export function computeTurnRangePresets(
	totalTurns: number,
	currentTurn?: number,
): TurnRangePreset[] {
	if (totalTurns <= 1) return [];
	const presets: TurnRangePreset[] = [];
	const effectiveCurrent =
		currentTurn !== undefined && Number.isFinite(currentTurn)
			? Math.min(totalTurns, Math.max(1, Math.trunc(currentTurn)))
			: undefined;

	if (effectiveCurrent !== undefined && effectiveCurrent > 1) {
		presets.push({
			id: "upToCurrent",
			start: 1,
			end: effectiveCurrent,
		});
	}
	if (effectiveCurrent !== undefined && effectiveCurrent < totalTurns) {
		presets.push({
			id: "fromCurrent",
			start: effectiveCurrent,
			end: totalTurns,
		});
	}
	if (totalTurns > 10) {
		presets.push({
			id: "last10",
			start: Math.max(1, totalTurns - 9),
			end: totalTurns,
		});
	}
	return presets;
}

export function filterExportTurnOptions(
	options: ExportTurnOption[],
	query: string,
	formatTurnLabel?: (turnNumber: number) => string,
): ExportTurnOption[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return options;
	const strippedNumber = normalized.replace(/^#/u, "");
	const isPureNumber = /^\d+$/u.test(strippedNumber);
	const exactTurnNumber = isPureNumber ? Number(strippedNumber) : null;

	const matches = options.filter((option) => {
		const numStr = String(option.turnNumber);
		if (numStr.includes(strippedNumber)) return true;
		if (
			formatTurnLabel?.(option.turnNumber).toLowerCase().includes(normalized)
		) {
			return true;
		}
		return option.promptText.toLowerCase().includes(normalized);
	});

	if (exactTurnNumber === null) return matches;
	return [...matches].sort((a, b) => {
		const aExact = a.turnNumber === exactTurnNumber ? 0 : 1;
		const bExact = b.turnNumber === exactTurnNumber ? 0 : 1;
		return aExact - bExact;
	});
}

export function resolveExportTurnBounds(
	rangeMode: TurnRangeMode,
	turnStart: number,
	turnEnd: number,
	totalTurns: number,
): { turnStart?: number; turnEnd?: number } {
	if (rangeMode !== "custom" || totalTurns <= 1) return {};
	const [clampedStart, clampedEnd] = clampTurnRange(
		turnStart,
		turnEnd,
		totalTurns,
	);
	if (clampedStart === 1 && clampedEnd === totalTurns) return {};
	return { turnStart: clampedStart, turnEnd: clampedEnd };
}

export function countSubagentsInTurnRange(
	turns: ExportTurnOption[],
	turnStart: number,
	turnEnd: number,
	subagents: ExportSubagentWindow[],
): number {
	if (subagents.length === 0) return 0;
	let rangeMin = Infinity;
	let rangeMax = -Infinity;
	for (const turn of turns) {
		if (turn.turnNumber < turnStart || turn.turnNumber > turnEnd) continue;
		const start = turn.startMs ?? turn.startedAt;
		const end = turn.endMs ?? turn.startedAt;
		if (start !== null && start !== undefined && Number.isFinite(start)) {
			if (start < rangeMin) rangeMin = start;
			if (start > rangeMax) rangeMax = start;
		}
		if (end !== null && end !== undefined && Number.isFinite(end)) {
			if (end < rangeMin) rangeMin = end;
			if (end > rangeMax) rangeMax = end;
		}
	}
	if (rangeMin > rangeMax) return subagents.length;

	let count = 0;
	for (const sub of subagents) {
		let subMin = Infinity;
		let subMax = -Infinity;
		if (sub.startedAt !== null && Number.isFinite(sub.startedAt)) {
			subMin = Math.min(subMin, sub.startedAt);
			subMax = Math.max(subMax, sub.startedAt);
		}
		if (sub.endedAt !== null && Number.isFinite(sub.endedAt)) {
			subMin = Math.min(subMin, sub.endedAt);
			subMax = Math.max(subMax, sub.endedAt);
		}
		if (subMin > subMax || (rangeMax >= subMin && rangeMin <= subMax)) {
			count += 1;
		}
	}
	return count;
}

function formatTurnTimestamp(
	timestamp: number | null,
	localeCode: DateLocaleCode,
	includeDate: boolean,
): string | null {
	if (timestamp === null || !Number.isFinite(timestamp)) return null;
	return new Intl.DateTimeFormat(localeCode, {
		...(includeDate ? { month: "short", day: "numeric" } : {}),
		hour: "numeric",
		minute: "2-digit",
	}).format(new Date(timestamp));
}

function TurnRangeBoundaryCard({
	roleLabel,
	turnLabel,
	timestampLabel,
	promptText,
	expanded,
	testId,
	onClick,
}: {
	roleLabel: string;
	turnLabel: string;
	timestampLabel: string | null;
	promptText: string;
	expanded: boolean;
	testId: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			data-testid={testId}
			aria-expanded={expanded}
			onClick={onClick}
			className={cn(
				"w-full rounded-lg px-2.5 py-2 text-left transition-colors",
				expanded
					? "bg-surface ring-1 ring-border"
					: "bg-surface/65 hover:bg-hover/75",
			)}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<span className="shrink-0 text-[10.5px] font-medium text-muted-foreground">
						{roleLabel}
					</span>
					<span className="truncate text-[11.5px] font-medium text-foreground tabular">
						{turnLabel}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-muted-foreground tabular">
					{timestampLabel ? <span>{timestampLabel}</span> : null}
					<ChevronDown
						className={cn(
							"size-3.5 transition-transform",
							expanded && "rotate-180 text-foreground",
						)}
					/>
				</div>
			</div>
			<p
				className="mt-0.5 truncate text-[11px] text-muted-foreground"
				title={promptText}
			>
				{promptText}
			</p>
		</button>
	);
}

function TurnRangeInlinePicker({
	options,
	selectedTurn,
	searchQuery,
	spansMultipleDays,
	localeCode,
	onSearchChange,
	onSelectTurn,
	onClose,
}: {
	options: ExportTurnOption[];
	selectedTurn: number;
	searchQuery: string;
	spansMultipleDays: boolean;
	localeCode: DateLocaleCode;
	onSearchChange: (value: string) => void;
	onSelectTurn: (turnNumber: number) => void;
	onClose: () => void;
}) {
	const t = useT();
	const inputRef = useRef<HTMLInputElement>(null);
	const selectedItemRef = useRef<HTMLButtonElement>(null);

	const filtered = useMemo(
		() =>
			filterExportTurnOptions(options, searchQuery, (num) =>
				t("session.turnNumber", { index: num }),
			),
		[options, searchQuery, t],
	);

	useEffect(() => {
		inputRef.current?.focus();
		if (typeof selectedItemRef.current?.scrollIntoView === "function") {
			selectedItemRef.current.scrollIntoView({ block: "nearest" });
		}
	}, []);

	return (
		<div
			data-testid="export-turn-picker"
			className="space-y-1.5 rounded-lg bg-surface/85 p-2 ring-1 ring-border-subtle"
		>
			<div className="relative flex items-center">
				<Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
				<Input
					ref={inputRef}
					type="text"
					value={searchQuery}
					onChange={(event) => onSearchChange(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							event.preventDefault();
							event.stopPropagation();
							onClose();
						} else if (event.key === "Enter" && filtered[0]) {
							event.preventDefault();
							onSelectTurn(filtered[0].turnNumber);
						}
					}}
					placeholder={t("sessions.exportSearchTurns")}
					aria-label={t("sessions.exportSearchTurns")}
					className="h-7.5 bg-background/80 pl-8 pr-7 text-[12px]"
				/>
				{searchQuery ? (
					<button
						type="button"
						aria-label={t("common.clear")}
						onClick={() => {
							onSearchChange("");
							inputRef.current?.focus();
						}}
						className="absolute right-2 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
					>
						<X className="size-3" />
					</button>
				) : null}
			</div>

			{filtered.length === 0 ? (
				<p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
					{t("empty.matches")}
				</p>
			) : (
				<ScrollArea className="max-h-44" overflow="y">
					<div className="space-y-0.5 pr-1">
						{filtered.map((option) => {
							const isSelected = option.turnNumber === selectedTurn;
							const timeLabel = formatTurnTimestamp(
								option.startedAt,
								localeCode,
								spansMultipleDays,
							);
							return (
								<button
									key={option.turnNumber}
									ref={isSelected ? selectedItemRef : undefined}
									type="button"
									data-turn-option={option.turnNumber}
									onClick={() => onSelectTurn(option.turnNumber)}
									className={cn(
										"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] transition-colors",
										isSelected
											? "bg-active-surface font-medium text-foreground"
											: "text-foreground/90 hover:bg-hover/75",
									)}
								>
									<span className="shrink-0 text-[11px] font-medium text-muted-foreground tabular">
										{t("session.turnNumber", { index: option.turnNumber })}
									</span>
									<span
										className="min-w-0 flex-1 truncate text-foreground/85"
										title={option.promptText}
									>
										{option.promptText}
									</span>
									{timeLabel ? (
										<span className="shrink-0 text-[10px] text-muted-foreground/80 tabular">
											{timeLabel}
										</span>
									) : null}
									{isSelected ? (
										<Check className="size-3 shrink-0 text-primary" />
									) : null}
								</button>
							);
						})}
					</div>
				</ScrollArea>
			)}
		</div>
	);
}

const PRESET_LABEL_KEYS: Record<
	TurnRangePresetId,
	| "sessions.exportPresetUpToCurrent"
	| "sessions.exportPresetFromCurrent"
	| "sessions.exportPresetLast10"
> = {
	upToCurrent: "sessions.exportPresetUpToCurrent",
	fromCurrent: "sessions.exportPresetFromCurrent",
	last10: "sessions.exportPresetLast10",
};

export function SessionExportPopover({
	sessionKey,
	defaultDetailLevel,
	exporting,
	exportProgress,
	iconOnly = false,
	subagentCount = 0,
	subagents,
	turnOptions,
	currentTurn,
	onExport,
	onCancelExport,
}: {
	sessionKey?: string;
	defaultDetailLevel: SessionDetailLevel;
	exporting: boolean;
	exportProgress?: SingleExportProgress | null;
	iconOnly?: boolean;
	subagentCount?: number;
	subagents?: ExportSubagentWindow[];
	turnOptions?: ExportTurnOption[];
	currentTurn?: number;
	onExport: (options: SingleExportOptions) => void | Promise<void>;
	onCancelExport?: () => void;
}) {
	const t = useT();
	const { code: localeCode } = useDateLocale();
	const { settings, update: updateSettings } = useSettings();
	const [open, setOpen] = useState(false);
	const [level, setLevel] = useState<SessionDetailLevel>(
		settings.singleExportDetailLevel ?? defaultDetailLevel,
	);
	const [includeTimestamps, setIncludeTimestamps] = useState(
		settings.singleExportIncludeTimestamps,
	);
	const [includeTokenStats, setIncludeTokenStats] = useState(
		settings.singleExportIncludeTokenStats,
	);
	const [includeReasoning, setIncludeReasoning] = useState(
		settings.singleExportIncludeReasoning ?? false,
	);
	const [includeAgentMessages, setIncludeAgentMessages] = useState(
		settings.singleExportIncludeAgentMessages ?? false,
	);
	const [includeSubagents, setIncludeSubagents] = useState(
		settings.singleExportIncludeSubagents ?? false,
	);
	const [scopeSubagentsToRange, setScopeSubagentsToRange] = useState(
		settings.singleExportScopeSubagentsToRange ?? true,
	);

	const turns = turnOptions ?? [];
	const totalTurns = turns.length;
	const hasMultipleTurns = totalTurns > 1;

	const storedRange = useAppStore((state) =>
		sessionKey ? state.sessionDetail.exportRanges[sessionKey] : undefined,
	);
	const setSessionExportRange = useAppStore(
		(state) => state.setSessionExportRange,
	);
	const [localRange, setLocalRange] = useState<SessionExportRangeState>({
		mode: "all",
		bounds: null,
	});
	const rangeState = sessionKey
		? (storedRange ?? { mode: "all" as const, bounds: null })
		: localRange;
	const rangeMode = rangeState.mode;
	const rawBounds = rangeState.bounds;

	const updateRangeState = (patch: Partial<SessionExportRangeState>) => {
		if (sessionKey) {
			setSessionExportRange(sessionKey, patch);
		} else {
			setLocalRange((prev) => ({ ...prev, ...patch }));
		}
	};

	const [activePicker, setActivePicker] = useState<"start" | "end" | null>(
		null,
	);
	const [searchQuery, setSearchQuery] = useState("");

	useEffect(() => {
		if (!open) return;
		setLevel(settings.singleExportDetailLevel ?? defaultDetailLevel);
		setIncludeTimestamps(settings.singleExportIncludeTimestamps);
		setIncludeTokenStats(settings.singleExportIncludeTokenStats);
		setIncludeReasoning(settings.singleExportIncludeReasoning ?? false);
		setIncludeAgentMessages(settings.singleExportIncludeAgentMessages ?? false);
		setIncludeSubagents(settings.singleExportIncludeSubagents ?? false);
		setScopeSubagentsToRange(
			settings.singleExportScopeSubagentsToRange ?? true,
		);
	}, [
		open,
		defaultDetailLevel,
		settings.singleExportDetailLevel,
		settings.singleExportIncludeTimestamps,
		settings.singleExportIncludeTokenStats,
		settings.singleExportIncludeReasoning,
		settings.singleExportIncludeAgentMessages,
		settings.singleExportIncludeSubagents,
		settings.singleExportScopeSubagentsToRange,
	]);

	const handleOpenChange = (nextOpen: boolean) => {
		setOpen(nextOpen);
		setActivePicker(null);
		setSearchQuery("");
	};

	const [clampedStart, clampedEnd] =
		totalTurns > 0
			? rawBounds
				? clampTurnRange(rawBounds[0], rawBounds[1], totalTurns)
				: [1, totalTurns]
			: [1, 1];
	const selectedCount = hasMultipleTurns ? clampedEnd - clampedStart + 1 : 0;
	const activeBounds = resolveExportTurnBounds(
		rangeMode,
		clampedStart,
		clampedEnd,
		totalTurns,
	);
	const hasCustomRange =
		activeBounds.turnStart !== undefined || activeBounds.turnEnd !== undefined;
	const totalSubagents = subagents ? subagents.length : subagentCount;
	const matchedSubagentCount = useMemo(() => {
		if (!hasCustomRange) return totalSubagents;
		if (!subagents) return subagentCount;
		return countSubagentsInTurnRange(
			turns,
			clampedStart,
			clampedEnd,
			subagents,
		);
	}, [
		hasCustomRange,
		totalSubagents,
		subagents,
		subagentCount,
		turns,
		clampedStart,
		clampedEnd,
	]);

	const turnByNumber = useMemo(() => {
		const map = new Map<number, ExportTurnOption>();
		for (const option of turns) {
			map.set(option.turnNumber, option);
		}
		return map;
	}, [turns]);

	const spansMultipleDays = useMemo(() => {
		let dayKey: string | null = null;
		for (const option of turns) {
			if (option.startedAt === null || !Number.isFinite(option.startedAt)) {
				continue;
			}
			const date = new Date(option.startedAt);
			const nextKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
			if (dayKey === null) {
				dayKey = nextKey;
			} else if (dayKey !== nextKey) {
				return true;
			}
		}
		return false;
	}, [turns]);

	const presets = useMemo(
		() => computeTurnRangePresets(totalTurns, currentTurn),
		[totalTurns, currentTurn],
	);

	const startOption = turnByNumber.get(clampedStart) ?? turns[clampedStart - 1];
	const endOption = turnByNumber.get(clampedEnd) ?? turns[clampedEnd - 1];

	const applyStartTurn = (nextStart: number) => {
		const safeStart = Math.min(totalTurns, Math.max(1, nextStart));
		updateRangeState({
			bounds: [safeStart, Math.max(safeStart, clampedEnd)],
		});
		setActivePicker(null);
		setSearchQuery("");
	};

	const applyEndTurn = (nextEnd: number) => {
		const safeEnd = Math.min(totalTurns, Math.max(1, nextEnd));
		updateRangeState({
			bounds: [Math.min(clampedStart, safeEnd), safeEnd],
		});
		setActivePicker(null);
		setSearchQuery("");
	};

	const hasMultiStepProgress = Boolean(
		exportProgress && exportProgress.total > 1,
	);
	const progressPercent =
		exportProgress && exportProgress.total > 0
			? Math.min(
					100,
					Math.round((exportProgress.completed / exportProgress.total) * 100),
				)
			: 0;

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			{iconOnly ? (
				<Tooltip>
					<TooltipTrigger asChild>
						<PopoverTrigger asChild>
							<Button
								variant={open || exporting ? "subtle" : "ghost"}
								size="icon-sm"
								aria-label={
									exporting ? t("common.exporting") : t("common.export")
								}
								data-exporting={exporting ? "true" : undefined}
								className={cn(
									"no-drag electrobun-webkit-app-region-no-drag select-none",
									!open &&
										!exporting &&
										"text-muted-foreground hover:text-foreground",
								)}
							>
								{exporting ? (
									<Loader2 className="size-4 animate-spin" />
								) : (
									<Download className="size-4" />
								)}
							</Button>
						</PopoverTrigger>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{exporting ? t("common.exporting") : t("common.export")}
					</TooltipContent>
				</Tooltip>
			) : (
				<PopoverTrigger asChild>
					<Button
						variant="outline"
						size="sm"
						data-exporting={exporting ? "true" : undefined}
					>
						{exporting ? (
							<Loader2 className="size-3.5 animate-spin" />
						) : (
							<Download />
						)}
						{exporting ? t("common.exporting") : t("common.export")}
					</Button>
				</PopoverTrigger>
			)}
			<PopoverContent
				align="end"
				sideOffset={8}
				onEscapeKeyDown={(event) => {
					if (activePicker !== null) {
						event.preventDefault();
						setActivePicker(null);
						setSearchQuery("");
					}
				}}
				className="w-96 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0"
			>
				<ScrollArea
					className="max-h-[min(85vh,38rem)] [scrollbar-gutter:stable]"
					overflow="y"
					contentClassName="space-y-3.5 p-4"
				>
					<div className="text-[12px] font-medium">
						{t("common.exportMarkdown")}
					</div>

					<DetailLevelSlider
						label={t("sessions.exportDetailLevel")}
						level={level}
						onChange={(next) => {
							setLevel(next);
							updateSettings({ singleExportDetailLevel: next });
						}}
					/>

					{hasMultipleTurns ? (
						<div className="space-y-2.5">
							<div className="flex items-center justify-between gap-2">
								<div className="flex min-w-0 items-baseline gap-2">
									<span className="shrink-0 text-[12px] font-normal text-muted-foreground">
										{t("sessions.exportRange")}
									</span>
									<span
										data-testid="export-range-summary"
										className="truncate text-[11px] text-muted-foreground/75 tabular"
									>
										{rangeMode === "custom"
											? t("sessions.exportSelectedTurns", {
													count: selectedCount,
													formatted: formatNumber(selectedCount),
												})
											: t("count.turns", {
													count: totalTurns,
													formatted: formatNumber(totalTurns),
												})}
									</span>
								</div>
								<ToggleGroup
									type="single"
									size="sm"
									value={rangeMode}
									className="shrink-0"
									aria-label={t("sessions.exportRange")}
									onValueChange={(value) => {
										if (value !== "all" && value !== "custom") return;
										updateRangeState({ mode: value });
										setActivePicker(null);
										setSearchQuery("");
									}}
								>
									<ToggleGroupItem value="all" className="px-2 text-[11px]">
										{t("common.all")}
									</ToggleGroupItem>
									<ToggleGroupItem value="custom" className="px-2 text-[11px]">
										{t("sessions.exportRangeCustom")}
									</ToggleGroupItem>
								</ToggleGroup>
							</div>

							{rangeMode === "custom" ? (
								<div className="space-y-2.5">
									{presets.length > 0 ? (
										<div className="flex flex-wrap items-center gap-1.5">
											{presets.map((preset) => {
												const isActive =
													clampedStart === preset.start &&
													clampedEnd === preset.end;
												return (
													<Button
														key={preset.id}
														type="button"
														variant={isActive ? "subtle" : "ghost"}
														size="xs"
														aria-pressed={isActive}
														onClick={() => {
															updateRangeState({
																bounds: [preset.start, preset.end],
															});
															setActivePicker(null);
														}}
														className={cn(
															"h-6 rounded-md px-2 text-[11px]",
															!isActive &&
																"bg-surface/65 text-muted-foreground hover:text-foreground",
														)}
													>
														{t(PRESET_LABEL_KEYS[preset.id])}
													</Button>
												);
											})}
										</div>
									) : null}

									<div className="space-y-1.5 pt-0.5">
										<Slider
											min={1}
											max={totalTurns}
											step={1}
											minStepsBetweenThumbs={0}
											value={[clampedStart, clampedEnd]}
											aria-label={t("sessions.exportRange")}
											onValueChange={(values) => {
												if (values.length < 2) return;
												const [nextStart, nextEnd] = clampTurnRange(
													values[0] ?? 1,
													values[1] ?? totalTurns,
													totalTurns,
												);
												updateRangeState({ bounds: [nextStart, nextEnd] });
											}}
										/>
										<div className="flex justify-between text-[10px] text-muted-foreground/80 tabular">
											<span>1</span>
											<span>{totalTurns}</span>
										</div>
									</div>

									<div className="space-y-1.5">
										{startOption ? (
											<TurnRangeBoundaryCard
												testId="export-range-start-card"
												roleLabel={t("sessions.exportRangeStart")}
												turnLabel={t("session.turnNumber", {
													index: clampedStart,
												})}
												timestampLabel={formatTurnTimestamp(
													startOption.startedAt,
													localeCode,
													spansMultipleDays,
												)}
												promptText={startOption.promptText}
												expanded={activePicker === "start"}
												onClick={() => {
													setSearchQuery("");
													setActivePicker((prev) =>
														prev === "start" ? null : "start",
													);
												}}
											/>
										) : null}

										{activePicker === "start" ? (
											<TurnRangeInlinePicker
												options={turns}
												selectedTurn={clampedStart}
												searchQuery={searchQuery}
												spansMultipleDays={spansMultipleDays}
												localeCode={localeCode}
												onSearchChange={setSearchQuery}
												onSelectTurn={applyStartTurn}
												onClose={() => setActivePicker(null)}
											/>
										) : null}

										{endOption ? (
											<TurnRangeBoundaryCard
												testId="export-range-end-card"
												roleLabel={t("sessions.exportRangeEnd")}
												turnLabel={t("session.turnNumber", {
													index: clampedEnd,
												})}
												timestampLabel={formatTurnTimestamp(
													endOption.startedAt,
													localeCode,
													spansMultipleDays,
												)}
												promptText={endOption.promptText}
												expanded={activePicker === "end"}
												onClick={() => {
													setSearchQuery("");
													setActivePicker((prev) =>
														prev === "end" ? null : "end",
													);
												}}
											/>
										) : null}

										{activePicker === "end" ? (
											<TurnRangeInlinePicker
												options={turns}
												selectedTurn={clampedEnd}
												searchQuery={searchQuery}
												spansMultipleDays={spansMultipleDays}
												localeCode={localeCode}
												onSearchChange={setSearchQuery}
												onSelectTurn={applyEndTurn}
												onClose={() => setActivePicker(null)}
											/>
										) : null}
									</div>
								</div>
							) : null}
						</div>
					) : null}

					<div className="flex items-center justify-between gap-3">
						<Label
							htmlFor="single-export-timestamps"
							className="text-[12px] font-normal text-muted-foreground"
						>
							{t("sessions.exportIncludeTimestamps")}
						</Label>
						<Switch
							id="single-export-timestamps"
							checked={includeTimestamps}
							onCheckedChange={(checked) => {
								setIncludeTimestamps(checked);
								updateSettings({ singleExportIncludeTimestamps: checked });
							}}
							aria-label={t("sessions.exportIncludeTimestamps")}
						/>
					</div>

					<div className="flex items-center justify-between gap-3">
						<Label
							htmlFor="single-export-token-stats"
							className="text-[12px] font-normal text-muted-foreground"
						>
							{t("sessions.exportIncludeTokenStats")}
						</Label>
						<Switch
							id="single-export-token-stats"
							checked={includeTokenStats}
							onCheckedChange={(checked) => {
								setIncludeTokenStats(checked);
								updateSettings({ singleExportIncludeTokenStats: checked });
							}}
							aria-label={t("sessions.exportIncludeTokenStats")}
						/>
					</div>

					<div className="flex items-center justify-between gap-3">
						<Label
							htmlFor="single-export-reasoning"
							className="text-[12px] font-normal text-muted-foreground"
						>
							{t("sessions.exportIncludeReasoning")}
						</Label>
						<Switch
							id="single-export-reasoning"
							checked={includeReasoning}
							onCheckedChange={(checked) => {
								setIncludeReasoning(checked);
								updateSettings({ singleExportIncludeReasoning: checked });
							}}
							aria-label={t("sessions.exportIncludeReasoning")}
						/>
					</div>

					<div className="flex items-center justify-between gap-3">
						<Label
							htmlFor="single-export-agent-messages"
							className="text-[12px] font-normal text-muted-foreground"
						>
							{t("sessions.exportIncludeAgentMessages")}
						</Label>
						<Switch
							id="single-export-agent-messages"
							checked={includeAgentMessages}
							onCheckedChange={(checked) => {
								setIncludeAgentMessages(checked);
								updateSettings({ singleExportIncludeAgentMessages: checked });
							}}
							aria-label={t("sessions.exportIncludeAgentMessages")}
						/>
					</div>

					<div className="space-y-2.5">
						<div className="flex items-center justify-between gap-3">
							<Label
								htmlFor="single-export-subagents"
								className="flex min-w-0 flex-col items-start gap-1 text-[12px] font-normal text-muted-foreground"
							>
								<span>{t("sessions.exportIncludeSubagents")}</span>
								{totalSubagents > 0 ? (
									<span className="text-[11px] text-muted-foreground/75 tabular">
										{t("count.subagents", {
											count: totalSubagents,
											formatted: formatNumber(totalSubagents),
										})}
									</span>
								) : null}
							</Label>
							<Switch
								id="single-export-subagents"
								checked={includeSubagents}
								onCheckedChange={(checked) => {
									setIncludeSubagents(checked);
									updateSettings({ singleExportIncludeSubagents: checked });
								}}
								aria-label={t("sessions.exportIncludeSubagents")}
							/>
						</div>

						{includeSubagents && hasCustomRange ? (
							<div className="ml-3 flex items-center justify-between gap-3 border-l border-border-subtle pl-3">
								<Label
									htmlFor="single-export-scope-subagents"
									className="flex min-w-0 flex-col items-start gap-1 text-[11.5px] font-normal text-muted-foreground"
								>
									<span>{t("sessions.exportScopeSubagentsToRange")}</span>
									{totalSubagents > 0 ? (
										<Badge
											variant="subtle"
											data-testid="export-subagents-in-range-count"
											className="text-[10.5px] font-normal tabular"
										>
											{t("sessions.exportSubagentsInRange", {
												matched: formatNumber(matchedSubagentCount),
												total: formatNumber(totalSubagents),
											})}
										</Badge>
									) : null}
								</Label>
								<Switch
									id="single-export-scope-subagents"
									checked={scopeSubagentsToRange}
									onCheckedChange={(checked) => {
										setScopeSubagentsToRange(checked);
										updateSettings({
											singleExportScopeSubagentsToRange: checked,
										});
									}}
									aria-label={t("sessions.exportScopeSubagentsToRange")}
								/>
							</div>
						) : null}
					</div>

					{exporting ? (
						<div
							data-testid="single-export-progress"
							className="min-w-0 space-y-1.5 rounded-lg bg-surface/65 p-2.5"
						>
							<div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-muted-foreground">
								<div className="flex min-w-0 flex-1 items-center gap-1.5">
									<Loader2 className="size-3.5 shrink-0 animate-spin" />
									<span className="min-w-0 truncate text-foreground/90">
										{exportProgress?.currentTitle || t("common.exporting")}
									</span>
								</div>
								{hasMultiStepProgress && exportProgress ? (
									<span className="shrink-0 tabular">
										{formatNumber(exportProgress.completed)} /{" "}
										{formatNumber(exportProgress.total)} ({progressPercent}%)
									</span>
								) : null}
							</div>
							<div className="h-1.5 overflow-hidden rounded-full bg-muted">
								{hasMultiStepProgress ? (
									<div
										className="h-full bg-foreground transition-[width] duration-150"
										style={{ width: `${Math.max(6, progressPercent)}%` }}
									/>
								) : (
									<div className="h-full w-2/5 animate-pulse rounded-full bg-foreground/75" />
								)}
							</div>
						</div>
					) : null}

					<div className="flex items-center gap-2 pt-1">
						{exporting && onCancelExport ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="export-cancel-button"
								className="flex-1"
								onClick={onCancelExport}
							>
								{t("common.cancel")}
							</Button>
						) : null}
						<Button
							size="sm"
							data-testid="export-submit-button"
							className={exporting && onCancelExport ? "flex-1" : "w-full"}
							disabled={exporting}
							onClick={() => {
								setOpen(false);
								void onExport({
									level,
									includeTimestamps,
									includeTokenStats,
									includeReasoning,
									includeAgentMessages,
									includeSubagents,
									...(includeSubagents && hasCustomRange
										? { scopeSubagentsToRange }
										: {}),
									...activeBounds,
								});
							}}
						>
							{exporting ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<Download />
							)}
							{exporting ? t("common.exporting") : t("common.export")}
						</Button>
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
}
