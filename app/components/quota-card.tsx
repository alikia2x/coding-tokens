import {
	filterVisibleAntigravityWindows,
	resolveWindowRemainingPercent,
} from "@shared/quota-display";
import type {
	QuotaProviderId,
	QuotaProviderSnapshot,
	TrayResetTimeStyle,
} from "@shared/types";
import { cn } from "cn";
import { AlertTriangle, RotateCw, Settings2 } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatRelativeTime } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { QuotaBrandMark } from "./quota-brand-mark";
import {
	formatCommandCodeSpendSummary,
	formatExtraUsageValueLocalized,
	formatQuotaPlanName,
	formatWindowAmountLocalized,
	getQuotaAuthSourceLabelKey,
	getQuotaSnapshotState,
	getQuotaStateMeta,
	localizeExtraUsageLabel,
	QUOTA_PROVIDER_META,
	sanitizeDiagnosticDetail,
	sortQuotaWindows,
} from "./quota-format";
import { QuotaMeterRow, ResetCreditsSection } from "./quota-meter-bar";

export function QuotaCard({
	snapshot,
	onRefreshProvider,
	onConfigureProvider,
	refreshing = false,
	pageRefreshedAt,
	nowMs,
	showUsed = false,
	resetTimeStyle = "countdown",
}: {
	snapshot: QuotaProviderSnapshot;
	onRefreshProvider?: (providerId: QuotaProviderId) => void;
	onConfigureProvider?: (providerId: QuotaProviderId) => void;
	refreshing?: boolean;
	pageRefreshedAt?: number | null;
	nowMs?: number;
	showUsed?: boolean;
	resetTimeStyle?: TrayResetTimeStyle;
}) {
	const t = useT();
	const meta = QUOTA_PROVIDER_META[snapshot.providerId];
	const planLabel = formatQuotaPlanName(snapshot.planName);
	const spendSummary = formatCommandCodeSpendSummary(t, snapshot);
	const canConfigure = Boolean(meta?.supportsManualKey || meta?.supportsRegion);

	const filteredAntigravity = filterVisibleAntigravityWindows(snapshot);
	const sortedWindows = sortQuotaWindows(filteredAntigravity);
	const meaningfulWindows = sortedWindows.filter((window) => {
		const remainingPercent = resolveWindowRemainingPercent(window);
		if (remainingPercent !== null) return true;
		if (window.unit?.trim().toLowerCase() === "unlimited") return true;
		return formatWindowAmountLocalized(t, window) !== null;
	});
	const visibleWindows =
		meaningfulWindows.length > 0 ? meaningfulWindows : sortedWindows;

	const diagnosticDetail = sanitizeDiagnosticDetail(
		snapshot.errorCode,
		snapshot.errorMessage,
	);
	const staleText =
		snapshot.errorCode || snapshot.errorMessage
			? t("quotas.hint.stale")
			: snapshot.lastValidAt
				? t("quotas.hint.staleAged", {
						time: formatRelativeTime(snapshot.lastValidAt, nowMs),
					})
				: t("quotas.hint.stale");
	const hasExtraUsage = Boolean(snapshot.extraUsage?.enabled);
	const hasResetCredits =
		(snapshot.resetCredits && snapshot.resetCredits.length > 0) ||
		(snapshot.resetCreditsCount !== null && snapshot.resetCreditsCount > 0);
	const updatedLabel = t("quotas.lastRefreshed", {
		time: formatRelativeTime(snapshot.fetchedAt, nowMs),
	});
	const authSourceTooltip =
		snapshot.authSource !== "none"
			? t("quotas.sourceLabel", {
					source: t(getQuotaAuthSourceLabelKey(snapshot.authSource)),
				})
			: null;
	const showFooterTimestamp =
		snapshot.stale ||
		pageRefreshedAt === undefined ||
		pageRefreshedAt === null ||
		Math.abs(snapshot.fetchedAt - pageRefreshedAt) > 60_000;

	return (
		<article className="flex flex-col gap-3.5 rounded-xl border border-border-subtle/80 bg-card/35 p-4 transition-colors hover:bg-surface/45">
			<div className="space-y-4">
				<div className="flex items-start justify-between gap-3">
					<div className="flex min-w-0 flex-1 items-start gap-2.5">
						<QuotaBrandMark
							providerId={snapshot.providerId}
							harnessId={snapshot.harnessId}
							className="mt-0.5"
						/>
						<div className="min-w-0 flex-1">
							<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
								<h3 className="truncate text-[13.5px] font-semibold text-foreground">
									{snapshot.displayName}
								</h3>
								{planLabel ? (
									<span className="shrink-0 text-[11px] font-medium text-muted-foreground">
										{planLabel}
									</span>
								) : null}
								{spendSummary ? (
									<span className="shrink-0 select-text text-[11px] text-muted-foreground tabular">
										{spendSummary}
									</span>
								) : null}
							</div>
							{snapshot.accountLabel ? (
								<p className="mt-0.5 select-text truncate text-[11px] text-muted-foreground">
									{snapshot.accountLabel}
								</p>
							) : null}
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-0.5">
						{canConfigure && onConfigureProvider ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										onClick={() => onConfigureProvider(snapshot.providerId)}
										aria-label={t("quotas.configureProvider")}
									>
										<Settings2 className="size-3.5" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("quotas.configureProvider")}</TooltipContent>
							</Tooltip>
						) : null}
						{onRefreshProvider ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={refreshing}
										onClick={() => onRefreshProvider(snapshot.providerId)}
										aria-label={t("quotas.refreshProvider")}
									>
										<RotateCw
											className={cn("size-3.5", refreshing && "animate-spin")}
										/>
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("quotas.refreshProvider")}</TooltipContent>
							</Tooltip>
						) : null}
					</div>
				</div>

				<div className="space-y-3.5">
					{visibleWindows.map((window) => (
						<QuotaMeterRow
							key={window.id}
							window={window}
							providerId={snapshot.providerId}
							sessionEquivalent={snapshot.sessionEquivalent}
							showUsed={showUsed}
							resetTimeStyle={resetTimeStyle}
							nowMs={nowMs}
						/>
					))}

					{hasExtraUsage && snapshot.extraUsage ? (
						<div className="flex items-center justify-between gap-3 border-t border-border-subtle/60 pt-2.5 text-[11.5px]">
							<span className="min-w-0 truncate text-muted-foreground">
								{localizeExtraUsageLabel(t, snapshot.extraUsage)}
							</span>
							<span className="shrink-0 select-text font-medium text-foreground tabular">
								{formatExtraUsageValueLocalized(t, snapshot.extraUsage)}
							</span>
						</div>
					) : null}

					{hasResetCredits ? (
						<ResetCreditsSection
							resetCredits={snapshot.resetCredits}
							resetCreditsCount={snapshot.resetCreditsCount}
							nowMs={nowMs}
							bordered={!hasExtraUsage}
						/>
					) : null}

					{snapshot.stale ? (
						<div className="flex items-start gap-1.5 text-[11px] text-warning">
							<AlertTriangle className="mt-0.5 size-3 shrink-0" />
							{diagnosticDetail ? (
								<Tooltip>
									<TooltipTrigger asChild>
										<span className="min-w-0 cursor-help leading-snug">
											{staleText}
										</span>
									</TooltipTrigger>
									<TooltipContent className="max-w-72 select-text">
										{diagnosticDetail}
									</TooltipContent>
								</Tooltip>
							) : (
								<span className="min-w-0 leading-snug">{staleText}</span>
							)}
						</div>
					) : null}
				</div>
			</div>

			{showFooterTimestamp ? (
				<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
					{authSourceTooltip ? (
						<Tooltip>
							<TooltipTrigger asChild>
								<span className="tabular">{updatedLabel}</span>
							</TooltipTrigger>
							<TooltipContent>{authSourceTooltip}</TooltipContent>
						</Tooltip>
					) : (
						<span className="tabular">{updatedLabel}</span>
					)}
				</div>
			) : null}
		</article>
	);
}

function statusToneClasses(
	tone: "success" | "warning" | "destructive" | "subtle",
): { text: string; dot: string } {
	switch (tone) {
		case "destructive":
			return { text: "text-destructive", dot: "bg-destructive" };
		case "warning":
			return { text: "text-warning", dot: "bg-warning" };
		case "success":
			return { text: "text-success", dot: "bg-success" };
		default:
			return {
				text: "text-muted-foreground",
				dot: "bg-muted-foreground/65",
			};
	}
}

export function QuotaAttentionRow({
	snapshot,
	onRefreshProvider,
	onConfigureProvider,
	refreshing = false,
}: {
	snapshot: QuotaProviderSnapshot;
	onRefreshProvider?: (providerId: QuotaProviderId) => void;
	onConfigureProvider?: (providerId: QuotaProviderId) => void;
	refreshing?: boolean;
}) {
	const t = useT();
	const state = getQuotaSnapshotState(snapshot);
	const stateMeta = getQuotaStateMeta(state);
	const tone = statusToneClasses(stateMeta.tone);
	const meta = QUOTA_PROVIDER_META[snapshot.providerId];
	const canConfigure = Boolean(meta?.supportsManualKey || meta?.supportsRegion);
	const diagnosticDetail = sanitizeDiagnosticDetail(
		snapshot.errorCode,
		snapshot.errorMessage,
	);

	const statusIndicator = (
		<span
			className={cn(
				"inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium",
				tone.text,
				diagnosticDetail && "cursor-help",
			)}
		>
			<span className={cn("size-1.5 rounded-full", tone.dot)} />
			<span>{t(stateMeta.labelKey)}</span>
		</span>
	);

	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-hover/50">
			<div className="flex min-w-0 flex-1 items-center gap-2.5">
				<QuotaBrandMark
					providerId={snapshot.providerId}
					harnessId={snapshot.harnessId}
				/>
				<div className="min-w-0 flex-1">
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
						<span className="truncate text-[12.5px] font-medium text-foreground">
							{snapshot.displayName}
						</span>
						{snapshot.accountLabel ? (
							<span className="min-w-0 select-text truncate text-[11px] text-muted-foreground">
								{snapshot.accountLabel}
							</span>
						) : null}
						{diagnosticDetail ? (
							<Tooltip>
								<TooltipTrigger asChild>{statusIndicator}</TooltipTrigger>
								<TooltipContent className="max-w-72 select-text">
									{diagnosticDetail}
								</TooltipContent>
							</Tooltip>
						) : (
							statusIndicator
						)}
					</div>
					<p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
						{t(stateMeta.hintKey)}
					</p>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				{canConfigure && onConfigureProvider ? (
					<Button
						type="button"
						variant="subtle"
						size="xs"
						onClick={() => onConfigureProvider(snapshot.providerId)}
					>
						{t("quotas.configureAction")}
					</Button>
				) : null}
				{onRefreshProvider ? (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								disabled={refreshing}
								onClick={() => onRefreshProvider(snapshot.providerId)}
								aria-label={t("quotas.refreshProvider")}
							>
								<RotateCw
									className={cn("size-3.5", refreshing && "animate-spin")}
								/>
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("quotas.refreshProvider")}</TooltipContent>
					</Tooltip>
				) : null}
			</div>
		</div>
	);
}
