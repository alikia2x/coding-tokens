import type { QuotaProviderSnapshot, QuotaWindow } from "@shared/types";
import { importCodexBar } from "../../../server/data/codexbar";
import {
	openStoreDatabase,
	resolveDatabasePath,
} from "../../../server/data/database";
import { store } from "../../../server/data/store";
import { defaultPlatformPathService } from "../../platform/paths";
import { defaultQuotaRegistry } from "../../quotas/registry";
import { CLI_NAME, parseQuotasArgs } from "../args";
import {
	createSpinner,
	createStyle,
	formatRelativeTime,
	renderTable,
	type Style,
} from "../terminal";

export function printQuotasHelp(): void {
	console.log(`Usage: ${CLI_NAME} quotas [options]

Inspect subscription and coding-plan quota windows across supported AI providers.

Options:
  --provider <ids>       Comma-separated quota provider IDs
  --import-codexbar      Import local macOS quota history offline and retain it separately
  --refresh              Force live quota probe instead of cached quota records
  --all                  Include unconfigured and disabled providers
  -f, --format <fmt>     Output format: table or json (default: table)
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  -q, --quiet            Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} quotas
  ${CLI_NAME} quotas --refresh --provider claude,codex
  ${CLI_NAME} quotas --all --format json`);
}

function formatWindowCell(win: QuotaWindow | undefined): string {
	if (!win) {
		return "-";
	}
	if (win.unit === "unlimited") {
		return "Unlimited";
	}
	if (win.remainingPercent !== null) {
		return `${Math.round(win.remainingPercent)}% left (${win.label})`;
	}
	if (win.usedPercent !== null) {
		return `${Math.round(win.usedPercent)}% used (${win.label})`;
	}
	if (win.usedAmount !== null && win.limitAmount !== null) {
		return `${win.usedAmount}/${win.limitAmount} ${win.unit ?? ""}`.trim();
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

export async function runQuotasCommand(args: string[]): Promise<void> {
	const parsed = parseQuotasArgs(args);
	if (parsed.help) {
		printQuotasHelp();
		return;
	}

	const style = createStyle({ noColor: parsed.noColor });
	const resolvedDbPath = parsed.dbPath
		? defaultPlatformPathService.normalize(
				defaultPlatformPathService.expandPath(parsed.dbPath),
			)
		: resolveDatabasePath({});

	if (parsed.importCodexBar) {
		const db = openStoreDatabase(resolvedDbPath);
		try {
			const result = importCodexBar(db, parsed.providers);
			console.log(
				parsed.format === "json"
					? JSON.stringify(result)
					: `Imported ${result.inserted} quota points, ${result.duplicates} duplicates, ${result.skipped} skipped`,
			);
		} finally {
			db.close();
		}
		return;
	}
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
