import { parseArgs } from "node:util";
import {
	QUOTA_PROVIDER_IDS,
	type QuotaProviderConfig,
	type QuotaProviderId,
	type QuotaProviderSettingEntry,
	type QuotaProviderSnapshot,
	type QuotaProviderValueReport,
	type QuotaWindow,
} from "@shared/types";
import {
	CodexBarImportError,
	CodexBarNotFoundError,
} from "../../../server/data/codexbar";
import { resolveDatabasePath } from "../../../server/data/database";
import { store } from "../../../server/data/store";
import { defaultPlatformPathService } from "../../platform/paths";
import { defaultQuotaRegistry } from "../../quotas/registry";
import { combinePoolCapacities } from "../../quotas/value";
import {
	CLI_NAME,
	CliUsageError,
	parseList,
	parsePositiveInt,
	parseQuotasArgs,
	suggestClosest,
} from "../args";
import { printWarnings } from "../data";
import {
	createSpinner,
	createStyle,
	formatNumber,
	formatRelativeTime,
	renderTable,
	type Style,
} from "../terminal";

const QUOTA_SUBACTIONS = ["value", "config", "import-codexbar"] as const;

const usdSmallFormat = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

const usdMediumFormat = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 0,
	maximumFractionDigits: 1,
});

const usdLargeFormat = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 0,
	maximumFractionDigits: 0,
});

function formatUsdOrDash(value: number | null): string {
	if (value === null || !Number.isFinite(value)) return "-";
	const abs = Math.abs(value);
	if (abs === 0) return "$0";
	if (abs < 1) return usdSmallFormat.format(value);
	if (abs < 10) return usdMediumFormat.format(value);
	return usdLargeFormat.format(value);
}

function formatPriceOrDash(value: number | null): string {
	if (value === null || !Number.isFinite(value)) return "-";
	if (value === 0) return "$0";
	return usdSmallFormat.format(value).replace(/\.00$/u, "");
}

function formatMultiplierOrDash(value: number | null): string {
	if (value === null || !Number.isFinite(value)) return "-";
	if (Math.abs(value) >= 10) {
		const rounded = Math.round(value);
		return `${rounded === 0 ? 0 : rounded}x`;
	}
	const formatted = value.toFixed(1).replace(/\.0$/u, "");
	return `${formatted === "-0" ? "0" : formatted}x`;
}

function formatWholePercentOrDash(percent: number | null | undefined): string {
	if (percent === null || percent === undefined || !Number.isFinite(percent)) {
		return "-";
	}
	const rounded = Math.round(percent);
	return `${rounded === 0 ? 0 : rounded}%`;
}

function formatPercentOrDash(ratio: number | null | undefined): string {
	if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) {
		return "-";
	}
	return formatWholePercentOrDash(ratio * 100);
}

function formatCompactUnit(scaled: number, suffix: string): string {
	if (Math.abs(scaled) >= 10) {
		const rounded = Math.round(scaled);
		return `${rounded === 0 ? 0 : rounded}${suffix}`;
	}
	const formatted = scaled.toFixed(1).replace(/\.0$/u, "");
	return `${formatted === "-0" ? "0" : formatted}${suffix}`;
}

function formatCompactCount(value: number): string {
	if (!Number.isFinite(value)) return "-";
	const abs = Math.abs(value);
	if (abs >= 1_000_000_000) {
		return formatCompactUnit(value / 1_000_000_000, "B");
	}
	if (abs >= 1_000_000) {
		return formatCompactUnit(value / 1_000_000, "M");
	}
	if (abs >= 1_000) {
		return formatCompactUnit(value / 1_000, "k");
	}
	if (abs >= 10) {
		const rounded = Math.round(value);
		return formatNumber(rounded === 0 ? 0 : rounded);
	}
	const formatted = value.toFixed(1).replace(/\.0$/u, "");
	return formatted === "-0" ? "0" : formatted;
}

function resolveDbPath(dbPath: string | undefined): string {
	return dbPath
		? defaultPlatformPathService.normalize(
				defaultPlatformPathService.expandPath(dbPath),
			)
		: resolveDatabasePath({});
}

export function printQuotasHelp(): void {
	console.log(`Usage: ${CLI_NAME} quotas [options]
       ${CLI_NAME} quotas value [options]
       ${CLI_NAME} quotas config [provider] [options]
       ${CLI_NAME} quotas import-codexbar [options]

Inspect subscription quotas, multiplier analytics, and provider configs.

Subactions:
  quotas [options]             Show current quota windows across providers
  quotas value [options]       Estimate window capacities and subscription multipliers
  quotas config [provider]     View or update monthly price and enabled status
  quotas import-codexbar       Import local macOS CodexBar quota history offline

Options:
  --provider <ids>             Comma-separated quota provider IDs
  --refresh                    Force live quota probe instead of cached records
  --all                        Include unconfigured and disabled providers
  -f, --format <fmt>           Output format: table or json (default: table)
  --db <path>                  Override local SQLite database path
  --no-color                   Disable colored terminal output
  -q, --quiet                  Suppress warnings and progress spinners
  -h, --help                   Show this help message

Examples:
  ${CLI_NAME} quotas
  ${CLI_NAME} quotas --refresh --provider claude,codex
  ${CLI_NAME} quotas value --days 30
  ${CLI_NAME} quotas config claude --monthly-price 20
  ${CLI_NAME} quotas import-codexbar`);
}

function printQuotasValueHelp(): void {
	console.log(`Usage: ${CLI_NAME} quotas value [options]

Correlate quota percentage deltas with local API-priced usage to estimate
per-pool and per-model window capacity, plan multiplier, and realized multiplier.

Options:
  --provider <ids>       Comma-separated quota provider IDs
  --days <n>             Lookback days for actual usage totals (default: 30)
  --history-days <n>     Lookback days for capacity observations (default: 90)
  --cycles               Inspect individual correlated quota cycles
  --pool <key>           Filter cycles by pool key (with --cycles)
  --window <type>        Filter cycles by window cadence or ID (with --cycles)
  --model <name>         Filter cycles by model name (with --cycles)
  --limit <n>            Max cycles to display with --cycles (default: 50)
  -f, --format <fmt>     Output format: table or json (default: table)
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  -q, --quiet            Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} quotas value
  ${CLI_NAME} quotas value --provider claude,codex --days 30
  ${CLI_NAME} quotas value --cycles --provider codex --window weekly --limit 20
  ${CLI_NAME} quotas value --format json`);
}

function printQuotasConfigHelp(): void {
	console.log(`Usage: ${CLI_NAME} quotas config [provider] [options]

View or update quota provider settings, including monthly subscription price.

Options:
  --monthly-price <val>  Monthly subscription price in USD, or "reset" to clear
  --enable               Enable quota tracking for the specified provider
  --disable              Disable quota tracking for the specified provider
  -f, --format <fmt>     Output format: table or json (default: table)
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  -q, --quiet            Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} quotas config
  ${CLI_NAME} quotas config claude --monthly-price 20
  ${CLI_NAME} quotas config claude --monthly-price reset
  ${CLI_NAME} quotas config cursor --enable --format json`);
}

function printQuotasImportHelp(): void {
	console.log(`Usage: ${CLI_NAME} quotas import-codexbar [options]

Import, inspect, or clear local macOS CodexBar quota history offline.

Options:
  --status               Show imported CodexBar history status without modifying data
  --clear                Remove imported CodexBar history and derived capacity observations
  -f, --format <fmt>     Output format: table or json (default: table)
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  -q, --quiet            Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} quotas import-codexbar
  ${CLI_NAME} quotas import-codexbar --status --format json
  ${CLI_NAME} quotas import-codexbar --clear`);
}

function formatWindowCell(win: QuotaWindow | undefined): string {
	if (!win) {
		return "-";
	}
	if (win.unit === "unlimited") {
		return "Unlimited";
	}
	if (win.remainingPercent !== null) {
		return `${formatWholePercentOrDash(win.remainingPercent)} left (${win.label})`;
	}
	if (win.usedPercent !== null) {
		return `${formatWholePercentOrDash(win.usedPercent)} used (${win.label})`;
	}
	if (win.usedAmount !== null && win.limitAmount !== null) {
		const unit = win.unit?.trim() ?? "";
		if (unit.toUpperCase() === "USD") {
			return `${formatUsdOrDash(win.usedAmount)}/${formatUsdOrDash(win.limitAmount)}`;
		}
		return `${formatCompactCount(win.usedAmount)}/${formatCompactCount(win.limitAmount)} ${unit}`.trim();
	}
	return win.label;
}

function formatStatusCell(snap: QuotaProviderSnapshot, style: Style): string {
	if (snap.fetchStatus === "ok" && snap.credentialStatus === "valid") {
		return snap.stale ? style.yellow("Stale") : style.green("OK");
	}
	if (snap.credentialStatus === "discontinued") {
		return style.yellow("Discontinued");
	}
	if (snap.credentialStatus === "expired") {
		return style.red("Expired");
	}
	if (snap.credentialStatus === "refresh_pending") {
		return style.yellow("Refresh pending");
	}
	if (snap.fetchStatus === "rate_limited") {
		return style.yellow("Rate limited");
	}
	if (snap.fetchStatus === "not_configured") {
		return style.dim("Not configured");
	}
	if (snap.fetchStatus === "unavailable") {
		return style.yellow("Unavailable");
	}
	return style.red("Error");
}

function buildPlaceholderSnapshot(
	providerId: QuotaProviderSnapshot["providerId"],
	nowMs: number,
): QuotaProviderSnapshot {
	const adapter = defaultQuotaRegistry.get(providerId);
	return {
		providerId,
		accountKey: "default",
		displayName: adapter?.displayName ?? providerId,
		harnessId: adapter?.harnessId ?? null,
		credentialStatus: "missing",
		fetchStatus: "not_configured",
		authSource: "none",
		planName: null,
		accountLabel: null,
		windows: [],
		extraUsage: null,
		resetCreditsCount: null,
		errorCode: "credentials_missing",
		errorMessage: null,
		fetchedAt: nowMs,
		lastValidAt: null,
		stale: false,
	};
}

function pickCadenceCapacity(
	report: QuotaProviderValueReport,
	cadence: "five_hour" | "weekly",
): string {
	const matches = report.windows.filter(
		(w) =>
			w.cadence === cadence &&
			!w.isSubWindow &&
			(w.hasUsageData || w.hasExplicitLimit) &&
			w.estimatedCapacityUsd > 0,
	);
	if (matches.length === 0) return "-";
	const combined = combinePoolCapacities(
		report.providerId,
		matches.map((w) => ({
			poolKey: w.poolKey,
			capacityUsd: w.estimatedCapacityUsd,
			cadence: w.cadence,
		})),
	);
	return formatUsdOrDash(combined.capacityUsd);
}

function formatShortIsoDate(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "-";
	return new Date(ms).toISOString().slice(5, 16).replace("T", " ");
}

function formatPureRange(
	p25: number | null,
	p75: number | null,
	count: number,
): string {
	if (count < 2 || p25 === null || p75 === null) return "-";
	return `${formatUsdOrDash(p25)} - ${formatUsdOrDash(p75)}`;
}

async function runQuotasValueCommand(args: string[]): Promise<void> {
	let values: ReturnType<typeof parseArgs>["values"];
	try {
		({ values } = parseArgs({
			args,
			allowPositionals: false,
			options: {
				provider: { type: "string", multiple: true },
				days: { type: "string" },
				"history-days": { type: "string" },
				cycles: { type: "boolean" },
				pool: { type: "string" },
				window: { type: "string" },
				model: { type: "string" },
				limit: { type: "string" },
				format: { type: "string", short: "f" },
				db: { type: "string" },
				"no-color": { type: "boolean" },
				quiet: { type: "boolean", short: "q" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		throw new CliUsageError(
			error instanceof Error ? error.message : String(error),
			{ hint: `Run "${CLI_NAME} quotas value --help" for valid options` },
		);
	}

	if (values.help) {
		printQuotasValueHelp();
		return;
	}

	const format = (values.format as string | undefined) ?? "table";
	if (format !== "table" && format !== "json") {
		throw new CliUsageError("--format accepts table or json");
	}

	const rawProviders = values.provider as string[] | undefined;
	const selectedProviders = parseList(
		rawProviders && rawProviders.length > 0
			? rawProviders.join(",")
			: undefined,
		QUOTA_PROVIDER_IDS,
		"--provider",
	);
	const periodDays =
		parsePositiveInt(values.days as string | undefined, "--days") ?? 30;
	const historyDays =
		parsePositiveInt(
			values["history-days"] as string | undefined,
			"--history-days",
		) ?? 90;
	const showCycles = Boolean(values.cycles);
	const poolFilter = (values.pool as string | undefined)?.trim() || undefined;
	const windowFilter =
		(values.window as string | undefined)?.trim() || undefined;
	const modelFilter = (values.model as string | undefined)?.trim() || undefined;
	const limit =
		parsePositiveInt(values.limit as string | undefined, "--limit") ?? 50;
	const noColor = Boolean(values["no-color"]);
	const quiet = Boolean(values.quiet);
	const style = createStyle({ noColor });
	const resolvedDbPath = resolveDbPath(values.db as string | undefined);

	try {
		store.configure({
			dbPath: resolvedDbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
			skipLiveProbes: true,
		});
		const s = store;
		if (showCycles) {
			const cyclesPayload = s.quotaValueCycles({
				providerIds: selectedProviders,
				pool: poolFilter,
				windowType: windowFilter,
				model: modelFilter,
				historyDays,
				limit,
			});
			const cycles = cyclesPayload.cycles;
			const total = cyclesPayload.total;

			if (format === "json") {
				console.log(
					JSON.stringify(
						{
							total,
							limit,
							offset: cyclesPayload.offset,
							cycles,
						},
						null,
						2,
					),
				);
				printWarnings(s.warningList(), style, quiet);
				return;
			}

			if (cycles.length === 0) {
				console.log(style.yellow("No correlated quota cycles matched."));
				printWarnings(s.warningList(), style, quiet);
				return;
			}

			const cycleRows = cycles.map((c) => ({
				provider: c.displayName,
				pool: c.poolLabel || c.poolKey,
				window: c.windowLabel || c.windowId,
				start: formatShortIsoDate(c.cycleStartMs),
				end: formatShortIsoDate(c.cycleEndMs),
				delta: formatWholePercentOrDash(c.deltaPercent),
				endPct: formatWholePercentOrDash(c.endPercent),
				usd: formatUsdOrDash(c.usageUsd),
				cap: formatUsdOrDash(c.impliedCapacityUsd),
				model: c.dominantModel ?? "-",
				clean: c.isClean
					? style.green("Clean")
					: c.endPercent >= 99
						? style.yellow("Saturated")
						: style.dim("Filtered"),
			}));

			console.log(
				renderTable({
					columns: [
						{ key: "provider", header: "Provider", minWidth: 11 },
						{ key: "pool", header: "Pool", minWidth: 8, maxWidth: 14 },
						{ key: "window", header: "Window", minWidth: 10, maxWidth: 18 },
						{ key: "start", header: "Start", minWidth: 11 },
						{ key: "end", header: "End", minWidth: 11 },
						{ key: "delta", header: "Delta", align: "right" },
						{ key: "endPct", header: "End%", align: "right" },
						{ key: "usd", header: "API USD", align: "right" },
						{ key: "cap", header: "Cap USD", align: "right" },
						{
							key: "model",
							header: "Dominant Model",
							minWidth: 12,
							maxWidth: 24,
						},
						{ key: "clean", header: "Status", minWidth: 9 },
					],
					rows: cycleRows,
					style,
				}),
			);
			console.log("");
			console.log(
				style.dim(
					`Showing ${formatNumber(cycles.length)} of ${formatNumber(total)} cycles`,
				),
			);
			printWarnings(s.warningList(), style, quiet);
			return;
		}

		const payload = s.quotaValue({ periodDays, historyDays });
		let providers = payload.providers;
		if (selectedProviders?.length) {
			const wanted = new Set(selectedProviders);
			providers = providers.filter((p) => wanted.has(p.providerId));
		}

		if (format === "json") {
			console.log(
				JSON.stringify(
					{
						...payload,
						providers,
					},
					null,
					2,
				),
			);
			printWarnings(s.warningList(), style, quiet);
			return;
		}

		if (providers.length === 0) {
			console.log(style.yellow("No quota value analytics are available yet."));
			console.log(
				style.dim(
					`Run "${CLI_NAME} quotas --refresh" after running AI sessions to capture quota deltas.`,
				),
			);
			printWarnings(s.warningList(), style, quiet);
			return;
		}

		const rows = providers.map((report) => ({
			provider: report.displayName,
			plan: report.planName ?? "-",
			price: formatPriceOrDash(report.monthlyPriceUsd),
			planMult: formatMultiplierOrDash(report.planMultiplier),
			realized: formatMultiplierOrDash(report.realizedMultiplier),
			util: formatPercentOrDash(report.utilizationRatio),
			fiveHour: pickCadenceCapacity(report, "five_hour"),
			weekly: pickCadenceCapacity(report, "weekly"),
			samples: formatNumber(report.totalObservations),
		}));

		console.log(
			renderTable({
				columns: [
					{ key: "provider", header: "Provider", minWidth: 12 },
					{ key: "plan", header: "Plan", minWidth: 6, maxWidth: 16 },
					{ key: "price", header: "Price/mo", align: "right" },
					{ key: "planMult", header: "Plan Mult", align: "right" },
					{ key: "realized", header: "Realized", align: "right" },
					{ key: "util", header: "Util", align: "right" },
					{ key: "fiveHour", header: "5h Cap", align: "right" },
					{ key: "weekly", header: "Weekly Cap", align: "right" },
					{ key: "samples", header: "Samples", align: "right" },
				],
				rows,
				style,
			}),
		);

		// Render per-pool and per-model breakdown rows cleanly.
		const detailRows: Array<Record<string, string>> = [];
		for (const report of providers) {
			for (const win of report.windows) {
				const poolName = win.poolLabel || win.poolKey;
				const winName = win.windowLabel || win.windowId;
				if (!win.hasUsageData && !win.hasExplicitLimit) {
					detailRows.push({
						provider: report.displayName,
						pool: poolName,
						window: winName,
						model: "No delta data",
						estCap: "-",
						pureMed: "-",
						pureIqr: "-",
						mixShare: "-",
						samples: "0",
						fit: "-",
					});
					continue;
				}
				const fitParts: string[] = [];
				if (win.diagnostics?.r2 !== null && win.diagnostics?.r2 !== undefined) {
					fitParts.push(`R2 ${win.diagnostics.r2.toFixed(2)}`);
				}
				if (
					win.diagnostics?.cvRmsePercent !== null &&
					win.diagnostics?.cvRmsePercent !== undefined
				) {
					fitParts.push(
						`RMSE ${formatWholePercentOrDash(win.diagnostics.cvRmsePercent)}`,
					);
				}
				const fitLabel = fitParts.length > 0 ? fitParts.join(", ") : "-";

				if (!win.models || win.models.length === 0) {
					detailRows.push({
						provider: report.displayName,
						pool: poolName,
						window: winName,
						model: win.hasExplicitLimit ? "Explicit USD limit" : "Pool mix",
						estCap: formatUsdOrDash(win.estimatedCapacityUsd),
						pureMed: "-",
						pureIqr: "-",
						mixShare: "100%",
						samples: formatNumber(win.sampleCount),
						fit: fitLabel,
					});
					continue;
				}

				for (const m of win.models) {
					detailRows.push({
						provider: report.displayName,
						pool: poolName,
						window: winName,
						model: m.isOther ? "Other models" : m.model,
						estCap: formatUsdOrDash(m.estimatedCapacityUsd),
						pureMed: formatUsdOrDash(m.pureMedianUsd),
						pureIqr: formatPureRange(
							m.pureP25Usd,
							m.pureP75Usd,
							m.pureSampleCount,
						),
						mixShare: formatPercentOrDash(m.periodMixShare),
						samples:
							m.pureSampleCount > 0
								? `${formatNumber(m.sampleCount)} (${formatNumber(m.pureSampleCount)} pure)`
								: formatNumber(m.sampleCount),
						fit: fitLabel,
					});
				}
			}
		}

		if (detailRows.length > 0) {
			console.log("");
			console.log(
				renderTable({
					columns: [
						{ key: "provider", header: "Provider", minWidth: 11 },
						{ key: "pool", header: "Pool", minWidth: 8, maxWidth: 14 },
						{ key: "window", header: "Window", minWidth: 10, maxWidth: 18 },
						{ key: "model", header: "Model", minWidth: 12, maxWidth: 26 },
						{ key: "estCap", header: "Model Cap", align: "right" },
						{ key: "pureMed", header: "Pure Med", align: "right" },
						{ key: "pureIqr", header: "Pure P25-P75", align: "right" },
						{ key: "mixShare", header: "30d Mix", align: "right" },
						{ key: "samples", header: "Samples", align: "right" },
						{ key: "fit", header: "Diagnostics", minWidth: 12 },
					],
					rows: detailRows,
					style,
				}),
			);
		}

		const missingPrice = providers.some((p) => p.monthlyPriceUsd === null);
		if (missingPrice) {
			console.log("");
			console.log(
				style.dim(
					`Set a subscription price with "${CLI_NAME} quotas config <provider> --monthly-price <usd>".`,
				),
			);
		}
		printWarnings(s.warningList(), style, quiet);
	} finally {
		store.close();
	}
}

function resolveQuotaProviderArg(input: string): QuotaProviderId {
	const normalized = input.trim().toLowerCase();
	if ((QUOTA_PROVIDER_IDS as readonly string[]).includes(normalized)) {
		return normalized as QuotaProviderId;
	}
	const closest = suggestClosest(normalized, QUOTA_PROVIDER_IDS);
	throw new CliUsageError(`Unknown quota provider: ${input}`, {
		code: "unknown_quota_provider",
		suggestion: closest ? `Did you mean "${closest}"?` : undefined,
		hint: `Supported providers: ${QUOTA_PROVIDER_IDS.join(", ")}`,
	});
}

function parseMonthlyPriceArg(
	value: string | undefined,
): number | null | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim().toLowerCase();
	if (trimmed === "reset" || trimmed === "auto" || trimmed === "null") {
		return null;
	}
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new CliUsageError(
			`--monthly-price must be a non-negative number or "reset" (got "${value}")`,
			{
				hint: `Example: --monthly-price 20 or --monthly-price reset`,
			},
		);
	}
	return parsed;
}

function renderQuotaConfigsTable(
	configs: QuotaProviderConfig[],
	style: Style,
): void {
	const rows = configs.map((cfg) => ({
		provider: cfg.providerId,
		enabled: cfg.enabled ? style.green("Yes") : style.dim("No"),
		price: formatPriceOrDash(cfg.monthlyPriceUsd ?? null),
		region: cfg.region ?? "-",
		key: cfg.hasManualKey ? (cfg.maskedKey ?? "Configured") : "-",
	}));
	console.log(
		renderTable({
			columns: [
				{ key: "provider", header: "Provider", minWidth: 14 },
				{ key: "enabled", header: "Enabled", minWidth: 7 },
				{ key: "price", header: "Price/mo", align: "right", minWidth: 8 },
				{ key: "region", header: "Region", minWidth: 8 },
				{ key: "key", header: "Auth Key", minWidth: 10 },
			],
			rows,
			style,
		}),
	);
}

async function runQuotasConfigCommand(args: string[]): Promise<void> {
	let values: ReturnType<typeof parseArgs>["values"];
	let positionals: string[];
	try {
		({ values, positionals } = parseArgs({
			args,
			allowPositionals: true,
			options: {
				"monthly-price": { type: "string" },
				enable: { type: "boolean" },
				disable: { type: "boolean" },
				format: { type: "string", short: "f" },
				db: { type: "string" },
				"no-color": { type: "boolean" },
				quiet: { type: "boolean", short: "q" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		throw new CliUsageError(
			error instanceof Error ? error.message : String(error),
			{ hint: `Run "${CLI_NAME} quotas config --help" for valid options` },
		);
	}

	if (values.help) {
		printQuotasConfigHelp();
		return;
	}

	const format = (values.format as string | undefined) ?? "table";
	if (format !== "table" && format !== "json") {
		throw new CliUsageError("--format accepts table or json");
	}

	const enable = Boolean(values.enable);
	const disable = Boolean(values.disable);
	if (enable && disable) {
		throw new CliUsageError("--enable cannot be combined with --disable");
	}

	const monthlyPricePatch = parseMonthlyPriceArg(
		values["monthly-price"] as string | undefined,
	);
	const hasMutation = enable || disable || monthlyPricePatch !== undefined;

	const targetProvider = positionals[0]
		? resolveQuotaProviderArg(positionals[0])
		: undefined;
	if (hasMutation && !targetProvider) {
		throw new CliUsageError(
			"Provider ID is required when updating quota config",
			{
				hint: `Example: ${CLI_NAME} quotas config claude --monthly-price 20`,
			},
		);
	}

	const noColor = Boolean(values["no-color"]);
	const style = createStyle({ noColor });
	const resolvedDbPath = resolveDbPath(values.db as string | undefined);

	try {
		store.configure({
			dbPath: resolvedDbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
		});

		if (hasMutation && targetProvider) {
			const patch: QuotaProviderSettingEntry = {};
			if (enable) patch.enabled = true;
			if (disable) patch.enabled = false;
			if (monthlyPricePatch !== undefined) {
				patch.monthlyPriceUsd = monthlyPricePatch;
			}
			const updated = store.updateQuotaConfig(targetProvider, patch);
			if (format === "json") {
				console.log(JSON.stringify({ config: updated }, null, 2));
				return;
			}
			renderQuotaConfigsTable([updated], style);
			return;
		}

		let configs = store.quotasConfigs();
		if (targetProvider) {
			configs = configs.filter((c) => c.providerId === targetProvider);
		}
		if (format === "json") {
			console.log(JSON.stringify({ configs }, null, 2));
			return;
		}
		renderQuotaConfigsTable(configs, style);
	} finally {
		store.close();
	}
}

async function runQuotasImportCodexBarCommand(args: string[]): Promise<void> {
	let values: ReturnType<typeof parseArgs>["values"];
	try {
		({ values } = parseArgs({
			args,
			allowPositionals: false,
			options: {
				status: { type: "boolean" },
				clear: { type: "boolean" },
				format: { type: "string", short: "f" },
				db: { type: "string" },
				"no-color": { type: "boolean" },
				quiet: { type: "boolean", short: "q" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		throw new CliUsageError(
			error instanceof Error ? error.message : String(error),
			{
				hint: `Run "${CLI_NAME} quotas import-codexbar --help" for valid options`,
			},
		);
	}

	if (values.help) {
		printQuotasImportHelp();
		return;
	}

	if (values.status && values.clear) {
		throw new CliUsageError("--status cannot be combined with --clear", {
			hint: `Run "${CLI_NAME} quotas import-codexbar --help" for valid options`,
		});
	}

	const format = (values.format as string | undefined) ?? "table";
	if (format !== "table" && format !== "json") {
		throw new CliUsageError("--format accepts table or json");
	}

	const noColor = Boolean(values["no-color"]);
	const style = createStyle({ noColor });
	const resolvedDbPath = resolveDbPath(values.db as string | undefined);

	try {
		store.configure({
			dbPath: resolvedDbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
		});

		if (values.status) {
			const status = store.codexBarImportStatus();
			if (format === "json") {
				console.log(JSON.stringify(status, null, 2));
				return;
			}
			const providersCell =
				status.providers.length > 0
					? `${formatNumber(status.providerCount)} (${status.providers.join(", ")})`
					: "0";
			console.log(
				renderTable({
					columns: [
						{ key: "metric", header: "CodexBar History", minWidth: 18 },
						{ key: "value", header: "Value", align: "right", minWidth: 12 },
					],
					rows: [
						{
							metric: "Imported points",
							value: formatNumber(status.totalPoints),
						},
						{ metric: "Providers", value: providersCell },
						{
							metric: "Earliest point",
							value:
								status.earliestAt !== null
									? new Date(status.earliestAt).toISOString()
									: "-",
						},
						{
							metric: "Latest point",
							value:
								status.latestAt !== null
									? new Date(status.latestAt).toISOString()
									: "-",
						},
						{
							metric: "Last imported",
							value:
								status.importedAt !== null
									? formatRelativeTime(status.importedAt)
									: "-",
						},
						{ metric: "Logic version", value: String(status.logicVersion) },
					],
					style,
				}),
			);
			return;
		}

		if (values.clear) {
			const cleared = store.clearCodexBarHistory();
			if (format === "json") {
				console.log(JSON.stringify(cleared, null, 2));
				return;
			}
			console.log(
				renderTable({
					columns: [
						{ key: "metric", header: "CodexBar Clear", minWidth: 18 },
						{ key: "value", header: "Count", align: "right", minWidth: 8 },
					],
					rows: [
						{
							metric: "Deleted points",
							value: formatNumber(cleared.deletedPoints),
						},
						{
							metric: "Cleared providers",
							value: formatNumber(cleared.clearedProviders),
						},
					],
					style,
				}),
			);
			return;
		}

		const counts = store.importCodexBarHistory();
		if (format === "json") {
			console.log(JSON.stringify(counts, null, 2));
			return;
		}
		console.log(
			renderTable({
				columns: [
					{ key: "metric", header: "CodexBar Import", minWidth: 16 },
					{ key: "value", header: "Count", align: "right", minWidth: 8 },
				],
				rows: [
					{ metric: "Imported points", value: formatNumber(counts.inserted) },
					{ metric: "Already present", value: formatNumber(counts.duplicates) },
					{ metric: "Skipped invalid", value: formatNumber(counts.skipped) },
				],
				style,
			}),
		);
	} catch (error) {
		if (error instanceof CodexBarNotFoundError) {
			throw new CliUsageError(error.message, {
				code: "codexbar_not_found",
				hint: "Verify CodexBar quota history exists under ~/Library/Application Support",
			});
		}
		if (error instanceof CodexBarImportError) {
			throw new CliUsageError(error.message, {
				code: "codexbar_corrupt",
				hint: "Check CodexBar history file permissions and JSON formatting under ~/Library/Application Support",
			});
		}
		throw error;
	} finally {
		store.close();
	}
}

export async function runQuotasCommand(args: string[]): Promise<void> {
	const first = args[0];
	if (first && !first.startsWith("-")) {
		const rest = args.slice(1);
		switch (first) {
			case "value":
				await runQuotasValueCommand(rest);
				return;
			case "config":
				await runQuotasConfigCommand(rest);
				return;
			case "import-codexbar":
				await runQuotasImportCodexBarCommand(rest);
				return;
			default: {
				const closest = suggestClosest(first, QUOTA_SUBACTIONS);
				throw new CliUsageError(`Unknown quotas subaction: ${first}`, {
					code: "unknown_subcommand",
					suggestion: closest ? `Did you mean "${closest}"?` : undefined,
					hint: `Run "${CLI_NAME} quotas --help" to see valid subactions`,
				});
			}
		}
	}

	const parsed = parseQuotasArgs(args);
	if (parsed.help) {
		printQuotasHelp();
		return;
	}

	const style = createStyle({ noColor: parsed.noColor });
	const resolvedDbPath = resolveDbPath(parsed.dbPath);

	const spinner = createSpinner({
		quiet: parsed.quiet,
		json: parsed.format === "json",
		noColor: parsed.noColor,
	});

	try {
		store.configure({
			dbPath: resolvedDbPath,
			useIndexWorker: false,
			skipAutoPricingRefresh: true,
			skipAutoQuotaRefresh: true,
		});

		let payload = store.quotasStatus();
		const needsInitialProbe = payload.providers.length === 0;
		const missingRequested =
			parsed.providers?.some(
				(id) => !payload.providers.some((p) => p.providerId === id),
			) ?? false;

		if (parsed.refresh || needsInitialProbe || missingRequested) {
			spinner.start("Checking provider quotas...");
			payload = await store.refreshQuotas(parsed.providers);
			spinner.stop();
		}

		const nowMs = Date.now();
		let providers = payload.providers;

		if (parsed.providers?.length) {
			const wanted = new Set(parsed.providers);
			providers = providers.filter((p) => wanted.has(p.providerId));
			if (parsed.all) {
				for (const id of parsed.providers) {
					if (!providers.some((p) => p.providerId === id)) {
						providers.push(buildPlaceholderSnapshot(id, nowMs));
					}
				}
			}
		} else if (parsed.all) {
			const existing = new Set(providers.map((p) => p.providerId));
			const allMerged = [...providers];
			for (const adapter of defaultQuotaRegistry.list()) {
				if (!existing.has(adapter.id)) {
					allMerged.push(buildPlaceholderSnapshot(adapter.id, nowMs));
				}
			}
			providers = allMerged;
		} else {
			providers = providers.filter(
				(p) =>
					p.fetchStatus !== "not_configured" ||
					p.credentialStatus !== "missing" ||
					p.windows.length > 0,
			);
		}

		if (parsed.format === "json") {
			console.log(
				JSON.stringify(
					{
						...payload,
						providers,
					},
					null,
					2,
				),
			);
			return;
		}

		if (providers.length === 0) {
			console.log(style.yellow("No configured quota providers were detected."));
			console.log(
				style.dim(
					`Run "${CLI_NAME} quotas --all" to inspect all supported quota providers.`,
				),
			);
			return;
		}

		const tableRows = providers.map((snap) => {
			const primary = snap.windows.find((w) => w.isPrimary) ?? snap.windows[0];
			const secondary = snap.windows.find((w) => w !== primary);
			const resetText = primary?.resetDescription ?? "-";
			return {
				provider: snap.displayName,
				status: formatStatusCell(snap, style),
				plan: snap.planName ?? "-",
				primary: formatWindowCell(primary),
				secondary: formatWindowCell(secondary),
				reset: resetText,
				checked: snap.fetchedAt > 0 ? formatRelativeTime(snap.fetchedAt) : "-",
			};
		});

		console.log(
			renderTable({
				columns: [
					{ key: "provider", header: "Provider", minWidth: 12 },
					{ key: "status", header: "Status", minWidth: 10 },
					{ key: "plan", header: "Plan", minWidth: 8, maxWidth: 20 },
					{ key: "primary", header: "Primary", minWidth: 16 },
					{ key: "secondary", header: "Secondary", minWidth: 16 },
					{ key: "reset", header: "Reset", minWidth: 12 },
					{ key: "checked", header: "Checked", align: "right", minWidth: 8 },
				],
				rows: tableRows,
				style,
			}),
		);
	} finally {
		spinner.stop();
		store.close();
	}
}
