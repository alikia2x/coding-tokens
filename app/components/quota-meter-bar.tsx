import {
	computeDailyTarget,
	computeWindowPace,
	PROVIDER_ACCENT_COLORS,
	resolveWindowRemainingPercent,
	resolveWindowUsedPercent,
} from "@shared/quota-display";
import type {
	QuotaProviderId,
	QuotaResetCredit,
	QuotaSessionEquivalent,
	QuotaWindow,
	TrayResetTimeStyle,
} from "@shared/types";
import { cn } from "cn";
import { Clock } from "lucide-react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { useT } from "~/lib/i18n";
import {
	formatClockResetTime,
	formatDurationSecondsLocalized,
	formatResetCountdownLocalized,
	formatUsdValue,
	formatWindowAmountLocalized,
	localizeQuotaUnit,
	localizeQuotaWindowLabel,
} from "./quota-format";

function clampBarPercent(value: number): number {
	if (!Number.isFinite(value) || value < 0.5) return 0;
	if (value >= 99.5) return 100;
	return value;
}

function isMonthlyQuotaWindow(window: QuotaWindow): boolean {
	if (
		window.windowMinutes !== null &&
		Number.isFinite(window.windowMinutes) &&
		window.windowMinutes >= 28 * 1440 &&
		window.windowMinutes <= 31 * 1440
	) {
		return true;
	}
	return window.id === "monthly" || window.id === "monthly_credits";
}

function formatSessionEquivalentCount(value: number): string {
	if (!Number.isFinite(value)) return "0";
	if (Math.abs(value - Math.round(value)) < 0.05) {
		return String(Math.round(value));
	}
	return value.toFixed(1).replace(/\.0$/u, "");
}

export interface QuotaMeterRowProps {
	window: QuotaWindow;
	providerId: QuotaProviderId;
	sessionEquivalent?: QuotaSessionEquivalent | null;
	showUsed?: boolean;
	resetTimeStyle?: TrayResetTimeStyle;
	compact?: boolean;
	nowMs?: number;
}

export function QuotaMeterRow({
	window,
	providerId,
	sessionEquivalent = null,
	showUsed = false,
	resetTimeStyle = "countdown",
	compact = false,
	nowMs,
}: QuotaMeterRowProps) {
	const t = useT();
	const effectiveNow = nowMs ?? Date.now();
	const usedPercent = resolveWindowUsedPercent(window);
	const remainingPercent = resolveWindowRemainingPercent(window);
	const displayPercent = showUsed ? usedPercent : remainingPercent;
	const label = localizeQuotaWindowLabel(t, window);
	const amountText = formatWindowAmountLocalized(t, window);
	const isUnlimited = window.unit?.trim().toLowerCase() === "unlimited";
	const accentColor = PROVIDER_ACCENT_COLORS[providerId] ?? "#49A3B0";

	const resetLabel = (() => {
		if (resetTimeStyle === "clock") {
			return formatClockResetTime(window.resetsAt) ?? window.resetDescription;
		}
		const countdown = formatResetCountdownLocalized(
			t,
			window.resetsAt,
			effectiveNow,
		);
		if (countdown) return t("quotas.resetsIn", { time: countdown });
		return window.resetDescription;
	})();

	const pace = computeWindowPace(window, providerId, effectiveNow);
	const dailyTarget = compact
		? null
		: computeDailyTarget(window, providerId, effectiveNow);
	const showSessionEquivalent =
		!compact &&
		window.windowMinutes === 10_080 &&
		sessionEquivalent !== null &&
		sessionEquivalent !== undefined;

	const isCommandCodeUsd =
		providerId === "commandcode" && window.unit?.trim().toUpperCase() === "USD";
	const showAmountLine =
		!compact &&
		displayPercent !== null &&
		Boolean(amountText) &&
		!isCommandCodeUsd;

	const percentDisplay = (() => {
		if (displayPercent !== null) {
			const rounded = Math.round(displayPercent);
			return showUsed
				? t("quotas.percentUsed", { percent: rounded })
				: t("quotas.percentLeft", { percent: rounded });
		}
		if (isUnlimited) return t("quotas.unlimited");
		if (amountText) return amountText;
		return t("quotas.noData");
	})();

	const showPaceTick = pace !== null && pace.stage !== "on_track";
	const tickPercent = pace
		? Math.max(
				0,
				Math.min(
					100,
					showUsed ? pace.expectedUsedPercent : 100 - pace.expectedUsedPercent,
				),
			)
		: 0;
	const tickColor = pace && pace.deltaPercent <= 0 ? "#22c55e" : "#ef4444";

	const progressBar =
		displayPercent !== null ? (
			<div className="relative h-1.5 w-full rounded-full bg-foreground/12">
				<div className="h-full w-full overflow-hidden rounded-full">
					<div
						className="h-full rounded-full transition-[width] duration-300"
						style={{
							width: `${clampBarPercent(displayPercent)}%`,
							backgroundColor: accentColor,
						}}
					/>
				</div>
				{showPaceTick ? (
					<span
						aria-hidden="true"
						className="pointer-events-none absolute -top-[1px] -bottom-[1px] w-[2px] -translate-x-1/2 rounded-full"
						style={{
							left: `${tickPercent}%`,
							backgroundColor: tickColor,
							boxShadow:
								"0 0 0 1.5px color-mix(in oklab, var(--popover) 90%, transparent)",
						}}
					/>
				) : null}
			</div>
		) : null;

	const paceLeftText = (() => {
		if (!pace) return null;
		if (pace.stage === "on_track") return t("quotas.pace.onTrack");
		const absPercent = Math.round(Math.abs(pace.deltaPercent));
		if (pace.deltaPercent < 0) {
			return t("quotas.pace.inReserve", { percent: absPercent });
		}
		return t("quotas.pace.inDeficit", { percent: absPercent });
	})();

	const paceEtaText = (() => {
		if (!pace || pace.willLastToReset || pace.etaSeconds === null) return null;
		const monthly = isMonthlyQuotaWindow(window);
		if (pace.etaSeconds <= 0) {
			return monthly
				? t("quotas.pace.projectedEmptyNow")
				: t("quotas.pace.runsOutNow");
		}
		const formatted = formatDurationSecondsLocalized(t, pace.etaSeconds);
		if (!formatted) {
			return monthly
				? t("quotas.pace.projectedEmptyNow")
				: t("quotas.pace.runsOutNow");
		}
		return monthly
			? t("quotas.pace.projectedEmptyIn", { time: formatted })
			: t("quotas.pace.runsOutIn", { time: formatted });
	})();

	const dailyTargetText = (() => {
		if (!dailyTarget) return null;
		let formattedAmount: string;
		if (dailyTarget.unit === "%") {
			formattedAmount = `${dailyTarget.amount.toFixed(2)}%`;
		} else if (dailyTarget.unit.toUpperCase() === "USD") {
			formattedAmount = formatUsdValue(dailyTarget.amount);
		} else {
			const localizedUnit =
				localizeQuotaUnit(t, dailyTarget.unit) ?? dailyTarget.unit;
			const numeric = dailyTarget.amount.toFixed(2).replace(/\.?0+$/u, "");
			formattedAmount = `${numeric} ${localizedUnit}`;
		}
		return t("quotas.pace.dailyTarget", { amount: formattedAmount });
	})();

	const formattedSessionsLeft =
		showSessionEquivalent && sessionEquivalent
			? formatSessionEquivalentCount(sessionEquivalent.estimatedSessionsLeft)
			: null;

	return (
		<div className="space-y-1.5">
			<div className="flex items-baseline justify-between gap-2.5">
				<div className="flex min-w-0 items-baseline gap-2">
					<span className="truncate text-[12px] font-medium text-foreground">
						{label}
					</span>
					<span className="shrink-0 select-text text-[12px] font-medium text-foreground tabular">
						{percentDisplay}
					</span>
				</div>
				{resetLabel ? (
					<span className="shrink-0 text-[11px] text-muted-foreground tabular">
						{resetLabel}
					</span>
				) : null}
			</div>

			{progressBar ? (
				pace ? (
					<Tooltip>
						<TooltipTrigger asChild>{progressBar}</TooltipTrigger>
						<TooltipContent>
							{t("quotas.pace.expectedTooltip", {
								expected: Math.round(100 - pace.expectedUsedPercent),
							})}
						</TooltipContent>
					</Tooltip>
				) : (
					progressBar
				)
			) : null}

			{!compact &&
			(pace || showSessionEquivalent || dailyTargetText || showAmountLine) ? (
				<div className="space-y-0.5 text-[11px] text-muted-foreground">
					{pace && paceLeftText ? (
						<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 tabular">
							<span
								className={cn(
									pace.deltaPercent > 2 && "text-destructive",
									pace.deltaPercent < -2 && "text-success",
								)}
							>
								{paceLeftText}
							</span>
							{pace.willLastToReset ? (
								<span className="flex flex-wrap items-baseline gap-x-2">
									<span>{t("quotas.pace.lastsUntilReset")}</span>
									{pace.showsHeadroomHint ? (
										<span className="text-muted-foreground/85">
											{t("quotas.pace.headroomHint")}
										</span>
									) : null}
								</span>
							) : paceEtaText ? (
								<span>{paceEtaText}</span>
							) : null}
						</div>
					) : null}

					{showSessionEquivalent &&
					sessionEquivalent &&
					formattedSessionsLeft ? (
						<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 tabular">
							<span>
								{Math.abs(sessionEquivalent.estimatedSessionsLeft - 1) < 0.05
									? t("quotas.pace.sessionEquivalentLeftSingle", {
											count: formattedSessionsLeft,
										})
									: t("quotas.pace.sessionEquivalentsLeft", {
											count: formattedSessionsLeft,
										})}
							</span>
							<span>
								{t("quotas.pace.windowsUntilReset", {
									count: sessionEquivalent.windowsUntilReset,
								})}
							</span>
						</div>
					) : null}

					{dailyTargetText ? (
						<div className="tabular">{dailyTargetText}</div>
					) : null}

					{showAmountLine && amountText ? (
						<div className="select-text truncate tabular">{amountText}</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

export interface ResetCreditsSectionProps {
	resetCredits?: readonly QuotaResetCredit[];
	resetCreditsCount?: number | null;
	nowMs?: number;
	bordered?: boolean;
	className?: string;
}

export function ResetCreditsSection({
	resetCredits,
	resetCreditsCount,
	nowMs,
	bordered = true,
	className,
}: ResetCreditsSectionProps) {
	const t = useT();
	const effectiveNow = nowMs ?? Date.now();
	const credits = resetCredits ?? [];
	const totalCount =
		credits.length > 0 ? credits.length : (resetCreditsCount ?? 0);

	if (totalCount <= 0) return null;

	const sortedCredits = [...credits].sort((left, right) => {
		if (left.expiresAt === null && right.expiresAt === null) return 0;
		if (left.expiresAt === null) return 1;
		if (right.expiresAt === null) return -1;
		return left.expiresAt - right.expiresAt;
	});

	const creditEntries = sortedCredits.map((credit) => {
		const countdown =
			credit.expiresAt !== null
				? formatResetCountdownLocalized(t, credit.expiresAt, effectiveNow)
				: null;
		const chipText = countdown ?? t("quotas.resetCreditsNoExpiry");
		const detailText = countdown
			? t("quotas.resetCreditsExpiresIn", { time: countdown })
			: t("quotas.resetCreditsNoExpiry");
		return {
			id: credit.id,
			chipText,
			detailText,
		};
	});

	const visibleChips = creditEntries.slice(0, 2);
	const hiddenCount = Math.max(0, creditEntries.length - visibleChips.length);

	const chipsContent =
		visibleChips.length > 0 ? (
			<div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground tabular">
				<Clock className="size-3 shrink-0 opacity-70" />
				{visibleChips.map((entry) => (
					<span
						key={entry.id}
						className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[10.5px] font-medium text-foreground/85"
					>
						{entry.chipText}
					</span>
				))}
				{hiddenCount > 0 ? (
					<span className="text-[10.5px] text-muted-foreground">
						+{hiddenCount}
					</span>
				) : null}
			</div>
		) : null;

	return (
		<div
			className={cn(
				"flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11.5px]",
				bordered && "border-t border-border-subtle/60 pt-2.5",
				className,
			)}
		>
			<div className="flex min-w-0 items-baseline gap-2">
				<span className="truncate font-medium text-foreground">
					{t("quotas.resetCredits")}
				</span>
				<span className="shrink-0 text-[11px] text-muted-foreground tabular">
					{t("quotas.resetCreditsAvailable", { count: totalCount })}
				</span>
			</div>

			{chipsContent ? (
				<Tooltip>
					<TooltipTrigger asChild>{chipsContent}</TooltipTrigger>
					<TooltipContent>
						<div className="flex flex-col gap-1 tabular">
							{creditEntries.map((entry) => (
								<span key={entry.id}>{entry.detailText}</span>
							))}
						</div>
					</TooltipContent>
				</Tooltip>
			) : null}
		</div>
	);
}
