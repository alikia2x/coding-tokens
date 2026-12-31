import {
	closeSync,
	existsSync,
	lstatSync,
	openSync,
	readSync,
	statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { isKnownHarness } from "@shared/colors";
import type {
	AppLocale,
	AppSettings,
	AutoUpdateMode,
	BatchExportOrganization,
	CustomModelPriceRule,
	DesktopPopoverAction,
	DesktopPopoverActionType,
	ExploreBucket,
	ExploreBucketSetting,
	FilePreviewPayload,
	HarnessName,
	QuotaProviderId,
	SessionContentWidth,
	SessionDetailLevel,
	SessionsPayload,
	StatusPayload,
	TrayDisplayMode,
	TrayIconStyle,
	TrayMergedSource,
	TrayResetTimeStyle,
	TrayTextMode,
} from "@shared/types";
import {
	HARNESS_NAMES,
	QUOTA_PROVIDER_IDS,
	SESSION_DETAIL_LEVELS,
} from "@shared/types";
import {
	clampPageZoom,
	DEFAULT_PAGE_ZOOM,
	MAX_PAGE_ZOOM,
	MIN_PAGE_ZOOM,
	type PageZoomAction,
} from "@shared/zoom";
import { createZipArchive } from "../src/exporter";
import { defaultPlatformPathService } from "../src/platform/paths";
import { defaultHarnessRegistry } from "../src/providers/registry";
import { explorePayload } from "./data/explore";
import { heatmapPayload } from "./data/heatmap";
import { openSessionLiveStream } from "./data/live-watcher";
import {
	harnessReportPayload,
	modelReportPayload,
	overviewPayload,
	projectReportPayload,
} from "./data/reports";
import {
	resolveSessionById,
	searchPayload,
	sessionSearchMatches,
} from "./data/search";
import { sessionDetailPayload } from "./data/session-detail";
import {
	buildSessionsBatchZip,
	exportSessionMarkdown,
	exportSessionsBatchMarkdown,
	renderSingleSessionExport,
} from "./data/session-export";
import { store } from "./data/store";
import type { RecordFilters } from "./data/totals";
import { handleQuotasRoute } from "./routes/quotas";
import type { StartServerOptions } from "./start";

export type ApiHandlerOptions = Pick<
	StartServerOptions,
	"toggleWindowMaximize" | "getPageZoom" | "setPageZoom" | "onPopoverAction"
>;

class ApiValidationError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = "ApiValidationError";
		this.status = status;
	}
}

const LOCALHOST_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

const pageZoomActionSet = new Set<PageZoomAction>([
	"in",
	"out",
	"reset",
	"set",
]);

function isLocalhostHostname(hostname: string): boolean {
	return LOCALHOST_HOSTS.has(hostname.toLowerCase());
}

function parseHostHeaderHostname(hostHeader: string): string | null {
	const trimmed = hostHeader.trim();
	if (!trimmed) return null;
	try {
		return new URL(`http://${trimmed}`).hostname;
	} catch {
		return null;
	}
}

function assertLocalhostRequest(request: Request): Response | null {
	const hostHeader = request.headers.get("host");
	if (hostHeader !== null) {
		const hostname = parseHostHeaderHostname(hostHeader);
		if (!hostname || !isLocalhostHostname(hostname)) {
			return json({ error: "Forbidden host" }, 403);
		}
	}
	const origin = request.headers.get("origin");
	if (origin !== null) {
		if (!origin || origin === "null") {
			return json({ error: "Forbidden origin" }, 403);
		}
		try {
			const parsed = new URL(origin);
			if (!isLocalhostHostname(parsed.hostname)) {
				return json({ error: "Forbidden origin" }, 403);
			}
		} catch {
			return json({ error: "Forbidden origin" }, 403);
		}
		return null;
	}
	const referer = request.headers.get("referer");
	if (referer !== null) {
		try {
			const parsed = new URL(referer);
			if (!isLocalhostHostname(parsed.hostname)) {
				return json({ error: "Forbidden referer" }, 403);
			}
		} catch {
			return json({ error: "Forbidden referer" }, 403);
		}
	}
	return null;
}

async function readJsonBody(
	request: Request,
): Promise<Record<string, unknown>> {
	const contentType = request.headers.get("content-type") ?? "";
	const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
	if (mediaType !== "application/json") {
		throw new ApiValidationError("Content-Type must be application/json", 415);
	}
	let parsed: unknown;
	try {
		parsed = await request.json();
	} catch {
		throw new ApiValidationError("Request body must be valid JSON");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new ApiValidationError("Request body must be a JSON object");
	}
	return parsed as Record<string, unknown>;
}

function isValidHarness(id: string): boolean {
	return (
		defaultHarnessRegistry.has(id) ||
		isKnownHarness(id) ||
		(HARNESS_NAMES as readonly string[]).includes(id)
	);
}

const levelSet = new Set<string>(
	SESSION_DETAIL_LEVELS.map((item) => item.value),
);
const themeSet = new Set(["light", "dark", "system"]);
const localeSet = new Set<AppLocale>([
	"en",
	"zh-CN",
	"zh-TW",
	"ja",
	"ko",
	"es",
	"fr",
	"de",
]);
const exploreModeSet = new Set(["time", "dimension"]);
const exploreMetricSet = new Set(["tokens", "cost", "requests", "sessions"]);
const exploreDimensionSet = new Set(["harness", "project", "model"]);
const exploreBucketSet = new Set(["hour", "day", "week", "month", "auto"]);
const exploreBreakdownSet = new Set(["harness", "project", "model", "none"]);
const exploreChartSet = new Set(["bar", "line", "area"]);
const overviewModelsMetricSet = new Set(["cost", "tokens"]);
const overviewShareDimensionSet = new Set(["project", "harness"]);
const inspectorModeSet = new Set(["side", "inline"]);
const autoUpdateModeSet = new Set<AutoUpdateMode>(["auto", "notify", "off"]);
const workBlockHeightSet = new Set(["compact", "standard", "tall"]);
const sessionContentWidthSet = new Set(["narrow", "standard", "wide", "full"]);
const trayDisplayModeSet = new Set<TrayDisplayMode>([
	"current_selection",
	"auto",
	"lowest_remaining",
	"primary_provider",
	"icon_only",
]);
const trayIconStyleSet = new Set<TrayIconStyle>([
	"brand_with_text",
	"meter",
	"meter_with_text",
]);
const trayTextModeSet = new Set<TrayTextMode>([
	"percent",
	"reset_time",
	"both",
	"pace",
	"icon_only",
]);
const trayMergedSourceSet = new Set<TrayMergedSource>([
	"current_selection",
	"auto",
	"lowest_remaining",
	"primary_provider",
]);
const trayResetTimeStyleSet = new Set<TrayResetTimeStyle>([
	"countdown",
	"clock",
]);
const popoverActionTypeSet = new Set<DesktopPopoverActionType>([
	"open-quotas",
	"open-tray-settings",
	"toggle-window",
	"select-provider",
	"resize",
	"hide",
	"quit",
]);
const quotaProviderSet = new Set<string>(QUOTA_PROVIDER_IDS);
const organizationSet = new Set<BatchExportOrganization>([
	"flat",
	"harness",
	"date",
	"project",
	"custom",
]);

function assertEnum<T extends string>(
	value: unknown,
	allowed: ReadonlySet<string>,
	field: string,
): T {
	if (typeof value !== "string" || !allowed.has(value)) {
		throw new ApiValidationError(`Invalid ${field}`);
	}
	return value as T;
}

function assertBoolean(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") {
		throw new ApiValidationError(`${field} must be a boolean`);
	}
	return value;
}

function validateSettingsPatch(
	body: Record<string, unknown>,
): Partial<AppSettings> {
	const patch: Partial<AppSettings> = {};
	for (const [key, value] of Object.entries(body)) {
		switch (key) {
			case "theme":
				patch.theme = assertEnum(value, themeSet, key);
				break;
			case "locale":
				patch.locale = assertEnum<AppLocale>(value, localeSet, key);
				break;
			case "defaultRange":
				if (typeof value !== "string" || !value.trim() || value.length > 64) {
					throw new ApiValidationError("Invalid defaultRange");
				}
				patch.defaultRange = value.trim();
				break;
			case "defaultDetailLevel":
				patch.defaultDetailLevel = assertEnum<SessionDetailLevel>(
					value,
					levelSet,
					key,
				);
				break;
			case "includeInternal":
				patch.includeInternal = assertBoolean(value, key);
				break;
			case "exploreMode":
				patch.exploreMode = assertEnum(value, exploreModeSet, key);
				break;
			case "exploreMetric":
				patch.exploreMetric = assertEnum(value, exploreMetricSet, key);
				break;
			case "exploreDimension":
				patch.exploreDimension = assertEnum(value, exploreDimensionSet, key);
				break;
			case "exploreBucket":
				patch.exploreBucket = assertEnum<ExploreBucketSetting>(
					value,
					exploreBucketSet,
					key,
				);
				break;
			case "exploreBreakdown":
				patch.exploreBreakdown = assertEnum(value, exploreBreakdownSet, key);
				break;
			case "exploreChart":
				patch.exploreChart = assertEnum(value, exploreChartSet, key);
				break;
			case "autoRefreshMinutes":
				if (
					typeof value !== "number" ||
					!Number.isFinite(value) ||
					value < 0 ||
					value > 1440
				) {
					throw new ApiValidationError(
						"autoRefreshMinutes must be between 0 and 1440",
					);
				}
				patch.autoRefreshMinutes = value;
				break;
			case "overviewModelsMetric":
				patch.overviewModelsMetric = assertEnum(
					value,
					overviewModelsMetricSet,
					key,
				);
				break;
			case "overviewShareDimension":
				patch.overviewShareDimension = assertEnum(
					value,
					overviewShareDimensionSet,
					key,
				);
				break;
			case "batchExportDetailLevel":
				if (value !== undefined) {
					patch.batchExportDetailLevel = assertEnum<SessionDetailLevel>(
						value,
						levelSet,
						key,
					);
				}
				break;
			case "batchExportOrganization":
				patch.batchExportOrganization = assertEnum<BatchExportOrganization>(
					value,
					organizationSet,
					key,
				);
				break;
			case "batchExportPathTemplate":
				if (typeof value !== "string" || value.length > 512) {
					throw new ApiValidationError("Invalid batchExportPathTemplate");
				}
				patch.batchExportPathTemplate = value;
				break;
			case "batchExportIncludeTimestamps":
				patch.batchExportIncludeTimestamps = assertBoolean(value, key);
				break;
			case "batchExportIncludeTokenStats":
				patch.batchExportIncludeTokenStats = assertBoolean(value, key);
				break;
			case "batchExportIncludeReasoning":
				patch.batchExportIncludeReasoning = assertBoolean(value, key);
				break;
			case "batchExportIncludeAgentMessages":
				patch.batchExportIncludeAgentMessages = assertBoolean(value, key);
				break;
			case "batchExportIncludeSubagents":
				patch.batchExportIncludeSubagents = assertBoolean(value, key);
				break;
			case "batchExportAsZip":
				patch.batchExportAsZip = assertBoolean(value, key);
				break;
			case "singleExportDetailLevel":
				if (value !== undefined) {
					patch.singleExportDetailLevel = assertEnum<SessionDetailLevel>(
						value,
						levelSet,
						key,
					);
				}
				break;
			case "singleExportIncludeTimestamps":
				patch.singleExportIncludeTimestamps = assertBoolean(value, key);
				break;
			case "singleExportIncludeTokenStats":
				patch.singleExportIncludeTokenStats = assertBoolean(value, key);
				break;
			case "singleExportIncludeReasoning":
				patch.singleExportIncludeReasoning = assertBoolean(value, key);
				break;
			case "singleExportIncludeAgentMessages":
				patch.singleExportIncludeAgentMessages = assertBoolean(value, key);
				break;
			case "singleExportIncludeSubagents":
				patch.singleExportIncludeSubagents = assertBoolean(value, key);
				break;
			case "singleExportScopeSubagentsToRange":
				patch.singleExportScopeSubagentsToRange = assertBoolean(value, key);
				break;
			case "liveTrackingEnabled":
				patch.liveTrackingEnabled = assertBoolean(value, key);
				break;
			case "autoUpdateMode":
				patch.autoUpdateMode = assertEnum<AutoUpdateMode>(
					value,
					autoUpdateModeSet,
					key,
				);
				break;
			case "syncConcurrency":
				if (value === "auto") {
					patch.syncConcurrency = "auto";
				} else if (
					typeof value === "number" &&
					Number.isInteger(value) &&
					value >= 1 &&
					value <= 16
				) {
					patch.syncConcurrency = value;
				} else {
					throw new ApiValidationError(
						"syncConcurrency must be 'auto' or an integer between 1 and 16",
					);
				}
				break;
			case "defaultSessionSidebarOpen":
				patch.defaultSessionSidebarOpen = assertBoolean(value, key);
				break;
			case "inspectorDefaultMode":
				patch.inspectorDefaultMode = assertEnum(value, inspectorModeSet, key);
				break;
			case "workBlockMaxHeight":
				patch.workBlockMaxHeight = assertEnum(value, workBlockHeightSet, key);
				break;
			case "sessionContentWidth":
				patch.sessionContentWidth = assertEnum<SessionContentWidth>(
					value,
					sessionContentWidthSet,
					key,
				);
				break;
			case "defaultShowTools":
				patch.defaultShowTools = assertBoolean(value, key);
				break;
			case "defaultShowReasoning":
				patch.defaultShowReasoning = assertBoolean(value, key);
				break;
			case "defaultShowIntermediate":
				patch.defaultShowIntermediate = assertBoolean(value, key);
				break;
			case "defaultShowSystem":
				patch.defaultShowSystem = assertBoolean(value, key);
				break;
			case "defaultShowOther":
				patch.defaultShowOther = assertBoolean(value, key);
				break;
			case "defaultShowRawIo":
				patch.defaultShowRawIo = assertBoolean(value, key);
				break;
			case "quotaAutoRefreshMinutes":
				if (
					typeof value !== "number" ||
					!Number.isFinite(value) ||
					value < 0 ||
					value > 1440
				) {
					throw new ApiValidationError(
						"quotaAutoRefreshMinutes must be between 0 and 1440",
					);
				}
				patch.quotaAutoRefreshMinutes = value;
				break;
			case "quotaHistoryRetentionDays":
				if (
					typeof value !== "number" ||
					!Number.isInteger(value) ||
					value < 7 ||
					value > 365
				) {
					throw new ApiValidationError(
						"quotaHistoryRetentionDays must be an integer between 7 and 365",
					);
				}
				patch.quotaHistoryRetentionDays = value;
				break;
			case "launchAtLogin":
				patch.launchAtLogin = assertBoolean(value, key);
				break;
			case "closeToTray":
				patch.closeToTray = assertBoolean(value, key);
				break;
			case "alwaysHideDockIcon":
				patch.alwaysHideDockIcon = assertBoolean(value, key);
				break;
			case "pageZoom":
				if (
					typeof value !== "number" ||
					!Number.isFinite(value) ||
					value < MIN_PAGE_ZOOM ||
					value > MAX_PAGE_ZOOM
				) {
					throw new ApiValidationError(
						`pageZoom must be between ${MIN_PAGE_ZOOM} and ${MAX_PAGE_ZOOM}`,
					);
				}
				patch.pageZoom = clampPageZoom(value);
				break;
			case "showTrayWindowTitle":
				patch.showTrayWindowTitle = assertBoolean(value, key);
				break;
			case "trayDisplayMode":
				patch.trayDisplayMode = assertEnum<TrayDisplayMode>(
					value,
					trayDisplayModeSet,
					key,
				);
				break;
			case "trayPrimaryProvider":
				if (value === null) {
					patch.trayPrimaryProvider = null;
				} else if (typeof value === "string" && quotaProviderSet.has(value)) {
					patch.trayPrimaryProvider = value as QuotaProviderId;
				} else {
					throw new ApiValidationError(
						"trayPrimaryProvider must be a valid provider ID or null",
					);
				}
				break;
			case "trayHiddenProviders":
				if (
					!Array.isArray(value) ||
					!value.every(
						(id) => typeof id === "string" && quotaProviderSet.has(id),
					)
				)
					throw new ApiValidationError("Invalid menu bar providers");
				patch.trayHiddenProviders = Array.from(new Set<QuotaProviderId>(value));
				break;
			case "trayMergeIcons":
				patch.trayMergeIcons = assertBoolean(value, key);
				break;
			case "trayIconStyle":
				patch.trayIconStyle = assertEnum<TrayIconStyle>(
					value,
					trayIconStyleSet,
					key,
				);
				break;
			case "trayTextMode":
				patch.trayTextMode = assertEnum<TrayTextMode>(
					value,
					trayTextModeSet,
					key,
				);
				break;
			case "trayMergedSource":
				patch.trayMergedSource = assertEnum<TrayMergedSource>(
					value,
					trayMergedSourceSet,
					key,
				);
				break;
			case "trayShowUsed":
				patch.trayShowUsed = assertBoolean(value, key);
				break;
			case "trayResetTimeStyle":
				patch.trayResetTimeStyle = assertEnum<TrayResetTimeStyle>(
					value,
					trayResetTimeStyleSet,
					key,
				);
				break;
			case "trayShowWindowLabel":
				patch.trayShowWindowLabel = assertBoolean(value, key);
				break;
			case "trayProviderWindows": {
				if (!value || typeof value !== "object" || Array.isArray(value)) {
					throw new ApiValidationError(
						"trayProviderWindows must be an object mapping provider IDs to window preferences",
					);
				}
				const cleaned: Partial<Record<QuotaProviderId, string>> = {};
				for (const [providerKey, winPref] of Object.entries(value)) {
					if (!quotaProviderSet.has(providerKey)) {
						throw new ApiValidationError(
							`Unknown quota provider in trayProviderWindows: ${providerKey}`,
						);
					}
					if (winPref === null || winPref === "") {
						continue;
					}
					if (
						typeof winPref !== "string" ||
						!winPref.trim() ||
						winPref.trim().length > 128
					) {
						throw new ApiValidationError(
							`Invalid window preference for ${providerKey}`,
						);
					}
					cleaned[providerKey as QuotaProviderId] = winPref.trim();
				}
				patch.trayProviderWindows = cleaned;
				break;
			}
			case "traySelectedProvider":
				if (value === null) {
					patch.traySelectedProvider = null;
				} else if (typeof value === "string" && quotaProviderSet.has(value)) {
					patch.traySelectedProvider = value as QuotaProviderId;
				} else {
					throw new ApiValidationError(
						"traySelectedProvider must be a valid provider ID or null",
					);
				}
				break;
			default:
				throw new ApiValidationError(`Unknown setting: ${key}`);
		}
	}
	return patch;
}

function validateExportDirectory(raw: unknown): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw !== "string") {
		throw new ApiValidationError("directory must be a string");
	}
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (
		trimmed.includes("\0") ||
		/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)
	) {
		throw new ApiValidationError(
			"directory must be a valid local directory path",
		);
	}
	const isWinAbsolute = /^[a-zA-Z]:[/\\]/u.test(trimmed);
	if (!path.isAbsolute(trimmed) && !isWinAbsolute) {
		throw new ApiValidationError("directory must be an absolute path");
	}
	const normalized = defaultPlatformPathService.normalize(trimmed);
	if (existsSync(normalized)) {
		try {
			if (!statSync(normalized).isDirectory()) {
				throw new ApiValidationError("directory path is not a directory");
			}
		} catch (error) {
			if (error instanceof ApiValidationError) throw error;
			throw new ApiValidationError("directory could not be accessed");
		}
	}
	return normalized;
}

function validateTurnBound(
	raw: unknown,
	field: "turnStart" | "turnEnd",
): number | undefined {
	if (raw === undefined) return undefined;
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
		throw new ApiValidationError(
			`${field} must be a positive integer greater than or equal to 1`,
		);
	}
	return raw;
}

function validateRevealPath(raw: unknown): string {
	if (typeof raw !== "string") {
		throw new ApiValidationError("path is required");
	}
	const trimmed = raw.trim();
	if (!trimmed || trimmed.includes("\0")) {
		throw new ApiValidationError("path is required");
	}
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
		throw new ApiValidationError("path must be a local filesystem path");
	}
	const isWinAbsolute = /^[a-zA-Z]:[/\\]/u.test(trimmed);
	if (!path.isAbsolute(trimmed) && !isWinAbsolute) {
		throw new ApiValidationError("path must be an absolute local path");
	}
	if (!existsSync(trimmed)) {
		throw new ApiValidationError("path does not exist");
	}
	return trimmed;
}

const FILE_PREVIEW_MAX_BYTES = 262_144;

function resolveHomePrefix(candidate: string): string {
	if (candidate === "~") return os.homedir();
	if (candidate.startsWith("~/") || candidate.startsWith("~\\")) {
		return path.join(os.homedir(), candidate.slice(2));
	}
	return candidate;
}

function resolvePreviewPath(
	rawPath: string | null,
	rawCwd: string | null,
): string {
	if (typeof rawPath !== "string") {
		throw new ApiValidationError("path is required");
	}
	if (rawPath.includes("\0") || !rawPath.trim()) {
		throw new ApiValidationError("path is required");
	}
	if (rawCwd?.includes("\0")) {
		throw new ApiValidationError("cwd is invalid");
	}

	let candidate = rawPath.trim().replace(/#L\d+(?:-L?\d+)?$/iu, "");
	const hadFileScheme = /^file:\/\//iu.test(candidate);
	if (hadFileScheme) {
		candidate = candidate.replace(/^file:\/\/(?:localhost)?/iu, "");
		if (!candidate.startsWith("/")) {
			throw new ApiValidationError("path must be a local filesystem path");
		}
		if (/^\/[a-zA-Z]:[/\\]/u.test(candidate)) {
			candidate = candidate.slice(1);
		}
		candidate = safeDecodeComponent(candidate, "path");
	} else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(candidate)) {
		throw new ApiValidationError("path must be a local filesystem path");
	} else {
		try {
			candidate = decodeURIComponent(candidate);
		} catch {}
	}

	candidate = candidate.replace(/#L\d+(?:-L?\d+)?$/iu, "").trim();
	if (!candidate || candidate.includes("\0")) {
		throw new ApiValidationError("path is required");
	}
	if (
		/^[a-zA-Z][a-zA-Z0-9+.-]*:(?![/\\])/u.test(candidate) &&
		!/^[a-zA-Z]:[/\\]/u.test(candidate)
	) {
		throw new ApiValidationError("path must be a local filesystem path");
	}

	candidate = resolveHomePrefix(candidate);

	const isWinAbsolute = /^[a-zA-Z]:[/\\]/u.test(candidate);
	if (!path.isAbsolute(candidate) && !isWinAbsolute) {
		const cwdTrimmed = rawCwd?.trim() ?? "";
		if (!cwdTrimmed) {
			throw new ApiValidationError("path must be an absolute local path");
		}
		let normalizedCwd = cwdTrimmed;
		if (/^file:\/\//iu.test(normalizedCwd)) {
			normalizedCwd = normalizedCwd.replace(/^file:\/\/(?:localhost)?/iu, "");
			if (/^\/[a-zA-Z]:[/\\]/u.test(normalizedCwd)) {
				normalizedCwd = normalizedCwd.slice(1);
			}
			normalizedCwd = safeDecodeComponent(normalizedCwd, "cwd");
		}
		if (!normalizedCwd || normalizedCwd.includes("\0")) {
			throw new ApiValidationError("cwd is invalid");
		}
		normalizedCwd = resolveHomePrefix(normalizedCwd);
		const cwdWinAbs = /^[a-zA-Z]:[/\\]/u.test(normalizedCwd);
		if (!path.isAbsolute(normalizedCwd) && !cwdWinAbs) {
			throw new ApiValidationError("cwd must be an absolute local path");
		}
		return path.resolve(normalizedCwd, candidate);
	}

	return path.resolve(candidate);
}

function readFilePreview(
	rawPath: string | null,
	rawCwd: string | null,
): FilePreviewPayload {
	const resolvedPath = resolvePreviewPath(rawPath, rawCwd);
	let stat: ReturnType<typeof statSync>;
	try {
		lstatSync(resolvedPath);
		stat = statSync(resolvedPath);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		if (code === "ENOENT" || code === "ENOTDIR") {
			throw new ApiValidationError("File not found", 404);
		}
		throw new ApiValidationError("File could not be accessed", 400);
	}
	if (!stat.isFile()) {
		throw new ApiValidationError("path must refer to a regular file", 400);
	}

	const sizeBytes = stat.size;
	const bytesToRead = Math.min(sizeBytes, FILE_PREVIEW_MAX_BYTES);
	const buffer = Buffer.allocUnsafe(bytesToRead);
	let bytesRead = 0;
	if (bytesToRead > 0) {
		let fd: number | null = null;
		try {
			fd = openSync(resolvedPath, "r");
			while (bytesRead < bytesToRead) {
				const chunk = readSync(
					fd,
					buffer,
					bytesRead,
					bytesToRead - bytesRead,
					bytesRead,
				);
				if (chunk <= 0) break;
				bytesRead += chunk;
			}
		} catch (error) {
			if (error instanceof ApiValidationError) throw error;
			throw new ApiValidationError("File could not be accessed", 400);
		} finally {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {}
			}
		}
	}

	const sample =
		bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
	const binary = sample.includes(0);
	const truncated = sizeBytes > FILE_PREVIEW_MAX_BYTES;
	const content = binary ? "" : sample.toString("utf8");
	const lineCount =
		binary || content.length === 0
			? 0
			: content.replace(/\r\n/gu, "\n").replace(/\n$/u, "").split("\n").length;

	return {
		path: rawPath ?? resolvedPath,
		resolvedPath,
		content,
		truncated,
		lineCount,
		sizeBytes,
		binary,
	};
}

function json(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
		},
	});
}

function numberParam(url: URL, name: string): number | null {
	const raw = url.searchParams.get(name);
	if (raw === null || raw.trim() === "") return null;
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		throw new ApiValidationError(`${name} must be a number`);
	}
	return value;
}

function limitParam(url: URL, defaultValue: number, maxValue: number): number {
	const raw = url.searchParams.get("limit");
	if (raw === null || raw.trim() === "") return defaultValue;
	const value = Number(raw);
	if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
		throw new ApiValidationError("limit must be a positive integer");
	}
	return Math.min(maxValue, value);
}

function boolFlagParam(url: URL, name: string): boolean {
	const raw = url.searchParams.get(name)?.trim().toLowerCase();
	return raw === "1" || raw === "true";
}

function safeDecodeComponent(raw: string, label: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		throw new ApiValidationError(`Invalid ${label} encoding`);
	}
}

function listParam(url: URL, name: string, splitCommas = false): string[] {
	const rawValues = url.searchParams.getAll(name);
	const values = (
		splitCommas ? rawValues.flatMap((value) => value.split(",")) : rawValues
	)
		.map((value) => value.trim())
		.filter(Boolean);
	return [...new Set(values)];
}

function rangeFrom(url: URL): { from: number | null; until: number | null } {
	const from = numberParam(url, "from");
	const until = numberParam(url, "until");
	if (from !== null && until !== null && from >= until) {
		throw new ApiValidationError("from must be earlier than until");
	}
	return { from, until };
}

function filtersFrom(url: URL): RecordFilters {
	const { from, until } = rangeFrom(url);
	const harnesses = listParam(url, "harness", true);
	for (const harness of harnesses) {
		if (!isValidHarness(harness)) {
			throw new ApiValidationError(`Unknown harness: ${harness}`);
		}
	}
	const projects = listParam(url, "project", false).map((value) =>
		defaultPlatformPathService.normalize(value),
	);
	const models = listParam(url, "model", false);
	return {
		from,
		until,
		harnesses: harnesses.length ? new Set(harnesses as HarnessName[]) : null,
		projects: projects.length ? new Set(projects) : null,
		models: models.length ? new Set(models) : null,
	};
}

export async function handleApi(
	request: Request,
	url: URL,
	options?: ApiHandlerOptions,
): Promise<Response> {
	const segments = url.pathname.split("/").filter(Boolean);
	const resource = segments[1] ?? "";
	const method = request.method.toUpperCase();
	if (MUTATING_METHODS.has(method)) {
		const forbidden = assertLocalhostRequest(request);
		if (forbidden) return forbidden;
	}
	try {
		if (
			resource === "window" &&
			segments.length === 3 &&
			segments[2] === "toggle-maximize" &&
			method === "POST"
		) {
			options?.toggleWindowMaximize?.();
			return json({
				ok: true,
				supported: Boolean(options?.toggleWindowMaximize),
			});
		}

		if (
			resource === "window" &&
			segments.length === 3 &&
			segments[2] === "zoom"
		) {
			if (method === "GET") {
				const supported = Boolean(options?.getPageZoom || options?.setPageZoom);
				const level = supported
					? clampPageZoom(options?.getPageZoom?.() ?? DEFAULT_PAGE_ZOOM)
					: DEFAULT_PAGE_ZOOM;
				return json({ supported, level });
			}
			if (method === "POST") {
				const body = await readJsonBody(request);
				const action = assertEnum<PageZoomAction>(
					body.action,
					pageZoomActionSet,
					"action",
				);
				let level: number | undefined;
				if (action === "set") {
					if (typeof body.level !== "number" || !Number.isFinite(body.level)) {
						throw new ApiValidationError("level must be a finite number");
					}
					level = clampPageZoom(body.level);
				}
				const supported = Boolean(options?.setPageZoom);
				const nextLevel = supported
					? clampPageZoom(
							options?.setPageZoom?.(action, level) ?? DEFAULT_PAGE_ZOOM,
						)
					: DEFAULT_PAGE_ZOOM;
				return json({
					ok: true,
					supported,
					level: nextLevel,
				});
			}
		}

		if (
			resource === "desktop" &&
			segments.length === 3 &&
			segments[2] === "popover-action" &&
			method === "POST"
		) {
			const body = await readJsonBody(request);
			const type = assertEnum<DesktopPopoverActionType>(
				body.type,
				popoverActionTypeSet,
				"type",
			);
			const action: DesktopPopoverAction = { type };
			if (body.providerId !== undefined) {
				if (
					typeof body.providerId !== "string" ||
					!quotaProviderSet.has(body.providerId)
				) {
					throw new ApiValidationError(
						"providerId must be a valid quota provider ID",
					);
				}
				action.providerId = body.providerId as QuotaProviderId;
			}
			if (body.height !== undefined) {
				if (
					typeof body.height !== "number" ||
					!Number.isFinite(body.height) ||
					body.height < 60 ||
					body.height > 2000
				) {
					throw new ApiValidationError(
						"height must be a finite number between 60 and 2000",
					);
				}
				action.height = Math.round(body.height);
			}
			options?.onPopoverAction?.(action);
			return json({
				ok: true,
				supported: Boolean(options?.onPopoverAction),
			});
		}

		if (resource === "settings" && method === "GET")
			return json(store.readSettings());

		if (resource === "settings" && method === "PUT") {
			const body = await readJsonBody(request);
			const patch = validateSettingsPatch(body);
			return json(store.writeSettings(patch));
		}

		if (resource === "status" && method === "GET") {
			if (!store.hasStarted()) {
				setTimeout(() => void store.start(), 0);
			}
			return json(store.status() satisfies StatusPayload);
		}

		if (resource === "quotas") {
			const quotaResponse = await handleQuotasRoute(url, request, segments, {
				json,
				readJsonBody,
				numberParam,
				validationError: (message, status = 400) =>
					new ApiValidationError(message, status),
			});
			if (quotaResponse) {
				return quotaResponse;
			}
		}

		if (resource === "update") {
			if (segments.length === 2 && method === "GET") {
				return json(store.getUpdateState());
			}
			if (
				segments.length === 3 &&
				segments[2] === "check" &&
				method === "POST"
			) {
				return json(await store.checkForUpdate());
			}
			if (
				segments.length === 3 &&
				segments[2] === "download" &&
				method === "POST"
			) {
				return json(await store.downloadUpdate());
			}
			if (
				segments.length === 3 &&
				segments[2] === "apply" &&
				method === "POST"
			) {
				if (!store.hasUpdateController()) {
					throw new ApiValidationError(
						"Updates are only supported in the desktop app",
						400,
					);
				}
				try {
					return json(await store.applyUpdate());
				} catch (error) {
					throw new ApiValidationError(
						error instanceof Error ? error.message : String(error),
						409,
					);
				}
			}
			if (
				segments.length === 3 &&
				segments[2] === "releases" &&
				method === "POST"
			) {
				return json(await store.openReleasePage());
			}
		}

		if (resource === "events" && method === "GET") {
			if (!store.hasStarted()) {
				setTimeout(() => void store.start(), 0);
			}
			const encoder = new TextEncoder();
			let unsubscribe: (() => void) | null = null;
			let keepalive: ReturnType<typeof setInterval> | null = null;
			let closed = false;

			const cleanup = () => {
				if (closed) return;
				closed = true;
				if (keepalive) {
					clearInterval(keepalive);
					keepalive = null;
				}
				unsubscribe?.();
				unsubscribe = null;
			};

			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const emit = (event: string, data: unknown) => {
						if (closed) return;
						try {
							controller.enqueue(
								encoder.encode(
									`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
								),
							);
						} catch {
							cleanup();
						}
					};
					const onAbort = () => {
						cleanup();
						try {
							controller.close();
						} catch {}
					};
					if (request.signal.aborted) {
						onAbort();
						return;
					}
					request.signal.addEventListener("abort", onAbort, { once: true });

					emit("sync:status", store.status());
					unsubscribe = store.subscribeEvents((ev) => {
						emit(ev.event, ev.data);
					});
					keepalive = setInterval(() => {
						if (closed) return;
						try {
							controller.enqueue(encoder.encode(": keepalive\n\n"));
						} catch {
							cleanup();
						}
					}, 25_000);
				},
				cancel() {
					cleanup();
				},
			});

			return new Response(stream, {
				headers: {
					"Content-Type": "text/event-stream; charset=utf-8",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				},
			});
		}

		if (
			resource === "refresh" &&
			segments[2] === "cancel" &&
			method === "POST"
		) {
			return json(store.cancelRefresh());
		}

		if (resource === "refresh" && method === "POST") {
			const refreshOptions: { harnesses?: HarnessName[]; force?: boolean } = {};
			const contentType = request.headers.get("content-type") ?? "";
			if (contentType.toLowerCase().includes("application/json")) {
				try {
					const rawText = await request.text();
					if (rawText.trim()) {
						const parsed = JSON.parse(rawText) as {
							harnesses?: unknown;
							force?: unknown;
						};
						if (Array.isArray(parsed.harnesses)) {
							const valid = parsed.harnesses.filter(
								(h): h is HarnessName =>
									typeof h === "string" && isValidHarness(h),
							);
							if (valid.length > 0) refreshOptions.harnesses = valid;
						}
						if (typeof parsed.force === "boolean") {
							refreshOptions.force = parsed.force;
						}
					}
				} catch {
					throw new ApiValidationError("Request body must be valid JSON");
				}
			}
			void store.refresh(refreshOptions);
			return json({ started: true, status: store.status() }, 202);
		}

		if (resource === "pricing" && segments.length === 2 && method === "GET") {
			return json(store.pricingPayload());
		}

		if (
			resource === "pricing" &&
			segments[2] === "catalog" &&
			method === "GET"
		) {
			const query = url.searchParams.get("q") ?? "";
			const limit = limitParam(url, 25, 100);
			return json({ items: store.searchPricingCatalog(query, limit) });
		}

		if (
			resource === "pricing" &&
			segments[2] === "settings" &&
			method === "PUT"
		) {
			const body = await readJsonBody(request);
			if (
				body.cacheTtlHours !== undefined &&
				(typeof body.cacheTtlHours !== "number" ||
					!Number.isFinite(body.cacheTtlHours) ||
					body.cacheTtlHours <= 0)
			) {
				throw new ApiValidationError("cacheTtlHours must be a positive number");
			}
			try {
				return json(
					store.updatePricingSettings({
						...(typeof body.autoFetch === "boolean"
							? { autoFetch: body.autoFetch }
							: {}),
						...(typeof body.endpoint === "string"
							? { endpoint: body.endpoint }
							: {}),
						...(typeof body.cacheTtlHours === "number"
							? { cacheTtlHours: body.cacheTtlHours }
							: {}),
					}),
				);
			} catch (err) {
				throw new ApiValidationError(
					err instanceof Error ? err.message : String(err),
				);
			}
		}

		if (
			resource === "pricing" &&
			segments[2] === "refresh" &&
			method === "POST"
		) {
			const result = await store.refreshPricingCatalog("manual");
			return json({
				attempt: result.attempt,
				...result.payload,
			});
		}

		if (resource === "search" && method === "GET") {
			await store.ensureHydrated();
			const query = url.searchParams.get("q") ?? "";
			const limit = limitParam(url, 8, 50);
			const includeInternal = boolFlagParam(url, "includeInternal");
			return json(searchPayload(query, limit, undefined, { includeInternal }));
		}

		await store.ensureHydrated();

		if (
			resource === "pricing" &&
			segments[2] === "rules" &&
			segments.length === 3 &&
			method === "PUT"
		) {
			const body = (await readJsonBody(request)) as {
				rule?: Omit<CustomModelPriceRule, "updatedAt">;
				rules?: Record<string, unknown>;
				replace?: boolean;
			};
			try {
				if (
					body.rule &&
					typeof body.rule === "object" &&
					!Array.isArray(body.rule)
				) {
					return json(store.upsertCustomPriceRule(body.rule));
				}
				if (
					body.rules &&
					typeof body.rules === "object" &&
					!Array.isArray(body.rules)
				) {
					return json(
						store.importCustomPriceRules(body.rules, body.replace === true),
					);
				}
			} catch (err) {
				throw new ApiValidationError(
					err instanceof Error ? err.message : String(err),
				);
			}
			return json({ error: "rule or rules is required" }, 400);
		}

		if (
			resource === "pricing" &&
			segments[2] === "rules" &&
			segments.length >= 4 &&
			method === "DELETE"
		) {
			const modelKey = safeDecodeComponent(
				segments.slice(3).join("/"),
				"model key",
			);
			if (!modelKey.trim()) {
				throw new ApiValidationError("model key is required");
			}
			return json(store.deleteCustomPriceRule(modelKey));
		}

		if (resource === "overview" && method === "GET") {
			const bucketParam = url.searchParams.get("bucket");
			const bucket = (
				["hour", "day", "week", "month"].includes(bucketParam ?? "")
					? bucketParam
					: undefined
			) as "hour" | "day" | "week" | "month" | undefined;
			return json(overviewPayload(filtersFrom(url), bucket));
		}

		if (resource === "explore" && method === "GET") {
			const filters = filtersFrom(url);
			const mode =
				url.searchParams.get("mode") === "dimension" ? "dimension" : "time";
			const metric = (
				["tokens", "cost", "requests", "sessions"].includes(
					url.searchParams.get("metric") ?? "",
				)
					? url.searchParams.get("metric")
					: "cost"
			) as "tokens" | "cost" | "requests" | "sessions";
			const dimension = (
				["harness", "project", "model"].includes(
					url.searchParams.get("dimension") ?? "",
				)
					? url.searchParams.get("dimension")
					: "model"
			) as "harness" | "project" | "model";
			const bucketParam = url.searchParams.get("bucket");
			const bucket = (
				["hour", "day", "week", "month"].includes(bucketParam ?? "")
					? bucketParam
					: undefined
			) as ExploreBucket | undefined;
			const breakdownValue = url.searchParams.get("breakdown") ?? "none";
			const breakdown = (
				["none", "harness", "project", "model"].includes(breakdownValue)
					? breakdownValue
					: "none"
			) as "none" | "harness" | "project" | "model";
			return json(
				explorePayload({
					filters,
					mode,
					metric,
					dimension,
					bucket,
					breakdown,
					limit: 8,
				}),
			);
		}

		if (resource === "heatmap" && method === "GET") {
			const weeksParam = numberParam(url, "weeks");
			if (
				weeksParam !== null &&
				(!Number.isInteger(weeksParam) || weeksParam < 1 || weeksParam > 260)
			) {
				throw new ApiValidationError(
					"weeks must be an integer between 1 and 260",
				);
			}
			return json(heatmapPayload(weeksParam ?? 53));
		}

		if (
			resource === "dialog" &&
			segments[2] === "directory" &&
			method === "POST"
		) {
			if (!store.canPickDirectory()) {
				return json({ supported: false, path: null, cancelled: false });
			}
			const chosen = await store.chooseDirectory();
			return json({
				supported: true,
				path: chosen,
				cancelled: chosen === null,
			});
		}

		if (
			resource === "dialog" &&
			segments[2] === "reveal" &&
			method === "POST"
		) {
			const body = await readJsonBody(request);
			const targetPath = validateRevealPath(body.path);
			await store.revealInFileManager(targetPath);
			return json({ ok: true });
		}

		if (
			resource === "files" &&
			segments.length === 3 &&
			segments[2] === "preview" &&
			method === "GET"
		) {
			const rawPath = url.searchParams.get("path");
			const rawCwd = url.searchParams.get("cwd");
			return json(readFilePreview(rawPath, rawCwd));
		}

		if (
			resource === "sessions" &&
			method === "POST" &&
			segments.length === 3 &&
			segments[2] === "export"
		) {
			const body = await readJsonBody(request);
			const keys = Array.isArray(body.keys)
				? body.keys.filter(
						(item): item is string =>
							typeof item === "string" && item.trim().length > 0,
					)
				: [];
			if (keys.length === 0) {
				return json({ error: "At least one session key is required" }, 400);
			}
			const level =
				typeof body.level === "string" && levelSet.has(body.level)
					? (body.level as SessionDetailLevel)
					: "chat";
			const includeTimestamps =
				typeof body.includeTimestamps === "boolean"
					? body.includeTimestamps
					: true;
			const includeTokenStats =
				typeof body.includeTokenStats === "boolean"
					? body.includeTokenStats
					: false;
			const includeReasoning =
				body.includeReasoning === undefined
					? undefined
					: assertBoolean(body.includeReasoning, "includeReasoning");
			const includeAgentMessages =
				body.includeAgentMessages === undefined
					? undefined
					: assertBoolean(body.includeAgentMessages, "includeAgentMessages");
			const includeSubagents = body.includeSubagents === true;
			const directory = validateExportDirectory(body.directory);
			const asZip = body.asZip === true;
			const organization = (
				typeof body.organization === "string" &&
				organizationSet.has(body.organization as BatchExportOrganization)
					? body.organization
					: "flat"
			) as BatchExportOrganization;
			const pathTemplate =
				typeof body.pathTemplate === "string" ? body.pathTemplate : undefined;

			if (body.stream === true) {
				const encoder = new TextEncoder();
				const downloadMode = body.download === true;
				const exportAbort = new AbortController();
				const onRequestAbort = () => exportAbort.abort();
				request.signal.addEventListener("abort", onRequestAbort, {
					once: true,
				});
				const stream = new ReadableStream({
					async start(controller) {
						const emit = (payload: unknown) => {
							try {
								controller.enqueue(
									encoder.encode(`${JSON.stringify(payload)}\n`),
								);
							} catch {}
						};
						try {
							if (downloadMode) {
								const built = await buildSessionsBatchZip({
									keys,
									detail: level,
									includeTimestamps,
									includeTokenStats,
									includeReasoning,
									includeAgentMessages,
									includeSubagents,
									organization,
									pathTemplate,
									signal: exportAbort.signal,
									onProgress: (progress) =>
										emit({ type: "progress", ...progress }),
								});
								emit({
									type: "done",
									result: {
										directory: "",
										outputPath: "",
										zipPath: "",
										filename: built.filename,
										bytes: built.zipBytes.byteLength,
										filesWritten: built.filesWritten,
										skippedCount: built.skippedCount,
										warnings: built.warnings,
									},
									zipBase64: Buffer.from(built.zipBytes).toString("base64"),
								});
							} else {
								const result = await exportSessionsBatchMarkdown({
									keys,
									detail: level,
									includeTimestamps,
									includeTokenStats,
									includeReasoning,
									includeAgentMessages,
									includeSubagents,
									directory,
									asZip,
									organization,
									pathTemplate,
									signal: exportAbort.signal,
									onProgress: (progress) =>
										emit({ type: "progress", ...progress }),
								});
								emit({ type: "done", result });
							}
						} catch (err) {
							if (!(err instanceof DOMException && err.name === "AbortError")) {
								emit({
									type: "error",
									error: err instanceof Error ? err.message : String(err),
								});
							}
						} finally {
							request.signal.removeEventListener("abort", onRequestAbort);
							try {
								controller.close();
							} catch {}
						}
					},
					cancel() {
						exportAbort.abort();
					},
				});
				return new Response(stream, {
					headers: {
						"Content-Type": "application/x-ndjson; charset=utf-8",
						"Cache-Control": "no-cache",
					},
				});
			}

			const result = await exportSessionsBatchMarkdown({
				keys,
				detail: level,
				includeTimestamps,
				includeTokenStats,
				includeReasoning,
				includeAgentMessages,
				includeSubagents,
				directory,
				asZip,
				organization,
				pathTemplate,
				signal: request.signal,
			});
			return json(result);
		}

		if (
			resource === "sessions" &&
			method === "POST" &&
			segments.length >= 5 &&
			segments.at(-1) === "export"
		) {
			const harness = segments[2] ?? "";
			if (!isValidHarness(harness))
				return json({ error: `Unknown harness: ${harness}` }, 400);
			const sessionId = safeDecodeComponent(
				segments.slice(3, -1).join("/"),
				"sessionId",
			);
			if (!sessionId.trim()) {
				throw new ApiValidationError("sessionId is required");
			}
			const body = await readJsonBody(request);
			const level =
				typeof body.level === "string" && levelSet.has(body.level)
					? (body.level as SessionDetailLevel)
					: "chat";
			const includeTimestamps =
				typeof body.includeTimestamps === "boolean"
					? body.includeTimestamps
					: true;
			const includeTokenStats =
				typeof body.includeTokenStats === "boolean"
					? body.includeTokenStats
					: false;
			const includeReasoning =
				body.includeReasoning === undefined
					? undefined
					: assertBoolean(body.includeReasoning, "includeReasoning");
			const includeAgentMessages =
				body.includeAgentMessages === undefined
					? undefined
					: assertBoolean(body.includeAgentMessages, "includeAgentMessages");
			const includeSubagents = body.includeSubagents === true;
			const scopeSubagentsToRange =
				body.scopeSubagentsToRange === undefined
					? true
					: assertBoolean(body.scopeSubagentsToRange, "scopeSubagentsToRange");
			const turnStart = validateTurnBound(body.turnStart, "turnStart");
			const turnEnd = validateTurnBound(body.turnEnd, "turnEnd");
			if (
				turnStart !== undefined &&
				turnEnd !== undefined &&
				turnEnd < turnStart
			) {
				throw new ApiValidationError(
					"turnEnd must be greater than or equal to turnStart",
				);
			}
			const directory = validateExportDirectory(body.directory);
			const singleExportOptions = {
				includeTimestamps,
				includeTokenStats,
				includeReasoning,
				includeAgentMessages,
				includeSubagents,
				scopeSubagentsToRange,
				turnStart,
				turnEnd,
			};

			if (body.stream === true) {
				const encoder = new TextEncoder();
				const downloadMode = body.download === true;
				const exportAbort = new AbortController();
				const onRequestAbort = () => exportAbort.abort();
				if (request.signal.aborted) {
					exportAbort.abort();
				} else {
					request.signal.addEventListener("abort", onRequestAbort, {
						once: true,
					});
				}
				const stream = new ReadableStream({
					async start(controller) {
						const emit = (payload: unknown) => {
							try {
								controller.enqueue(
									encoder.encode(`${JSON.stringify(payload)}\n`),
								);
							} catch {}
						};
						try {
							if (downloadMode) {
								const rendered = await renderSingleSessionExport(
									`${harness}:${sessionId}`,
									level,
									{
										...singleExportOptions,
										buildZip: true,
										signal: exportAbort.signal,
										onProgress: (progress) =>
											emit({ type: "progress", ...progress }),
									},
								);
								if (rendered.subagents.length > 0) {
									const zipFilename = rendered.filename.replace(
										/\.md$/iu,
										".zip",
									);
									const zipBase64 =
										rendered.zipBase64 ??
										Buffer.from(
											createZipArchive([
												{ name: rendered.filename, content: rendered.markdown },
												...rendered.subagents.map((sub) => ({
													name: `subagents/${sub.filename}`,
													content: sub.markdown,
												})),
											]),
										).toString("base64");
									const bytes =
										rendered.zipBytesLength ??
										Buffer.from(zipBase64, "base64").byteLength;
									emit({
										type: "done",
										result: {
											path: zipFilename,
											filename: zipFilename,
											bytes,
											filesWritten: 1 + rendered.subagents.length,
											subagentCount: rendered.subagents.length,
										},
										fileBase64: zipBase64,
										filename: zipFilename,
										contentType: "application/zip",
									});
								} else {
									const mdBytes = Buffer.from(rendered.markdown, "utf8");
									emit({
										type: "done",
										result: {
											path: rendered.filename,
											filename: rendered.filename,
											bytes: mdBytes.byteLength,
											filesWritten: 1,
											subagentCount: 0,
										},
										fileBase64: mdBytes.toString("base64"),
										filename: rendered.filename,
										contentType: "text/markdown; charset=utf-8",
									});
								}
							} else {
								const result = await exportSessionMarkdown(
									`${harness}:${sessionId}`,
									level,
									directory,
									{
										...singleExportOptions,
										signal: exportAbort.signal,
										onProgress: (progress) =>
											emit({ type: "progress", ...progress }),
									},
								);
								emit({ type: "done", result });
							}
						} catch (err) {
							if (!(err instanceof DOMException && err.name === "AbortError")) {
								emit({
									type: "error",
									error: err instanceof Error ? err.message : String(err),
								});
							}
						} finally {
							request.signal.removeEventListener("abort", onRequestAbort);
							try {
								controller.close();
							} catch {}
						}
					},
					cancel() {
						exportAbort.abort();
					},
				});
				return new Response(stream, {
					headers: {
						"Content-Type": "application/x-ndjson; charset=utf-8",
						"Cache-Control": "no-cache",
					},
				});
			}

			if (body.download === true) {
				const rendered = await renderSingleSessionExport(
					`${harness}:${sessionId}`,
					level,
					{
						...singleExportOptions,
						buildZip: true,
						signal: request.signal,
					},
				);
				if (rendered.subagents.length > 0) {
					const zipBuffer = rendered.zipBase64
						? Buffer.from(rendered.zipBase64, "base64")
						: Buffer.from(
								createZipArchive([
									{ name: rendered.filename, content: rendered.markdown },
									...rendered.subagents.map((sub) => ({
										name: `subagents/${sub.filename}`,
										content: sub.markdown,
									})),
								]),
							);
					const zipFilename = rendered.filename.replace(/\.md$/iu, ".zip");
					return new Response(zipBuffer, {
						headers: {
							"Content-Type": "application/zip",
							"Content-Disposition": `attachment; filename="${zipFilename}"`,
						},
					});
				}
				return new Response(rendered.markdown, {
					headers: {
						"Content-Type": "text/markdown; charset=utf-8",
						"Content-Disposition": `attachment; filename="${rendered.filename}"`,
					},
				});
			}
			const result = await exportSessionMarkdown(
				`${harness}:${sessionId}`,
				level,
				directory,
				{
					...singleExportOptions,
					signal: request.signal,
				},
			);
			return json(result);
		}

		if (
			resource === "sessions" &&
			segments.length === 3 &&
			segments[2] === "resolve" &&
			method === "GET"
		) {
			const id = url.searchParams.get("id") ?? "";
			return json(resolveSessionById(id));
		}

		if (
			resource === "sessions" &&
			segments.length === 3 &&
			segments[2] === "search" &&
			method === "GET"
		) {
			const query = url.searchParams.get("q") ?? "";
			const includeInternal = boolFlagParam(url, "includeInternal");
			return json(
				sessionSearchMatches(query, rangeFrom(url), undefined, {
					includeInternal,
				}),
			);
		}

		if (
			resource === "sessions" &&
			method === "GET" &&
			segments.length >= 5 &&
			segments.at(-1) === "stream"
		) {
			const harness = segments[2] ?? "";
			if (!isValidHarness(harness))
				return json({ error: `Unknown harness: ${harness}` }, 400);
			const sessionId = safeDecodeComponent(
				segments.slice(3, -1).join("/"),
				"sessionId",
			);
			if (!sessionId.trim()) {
				throw new ApiValidationError("sessionId is required");
			}
			const rawLevel = url.searchParams.get("level") ?? "agent_full";
			if (!levelSet.has(rawLevel))
				return json({ error: `Unknown detail level: ${rawLevel}` }, 400);
			const key = `${harness}:${sessionId}`;
			if (!store.sessionEntry(key)) {
				return json({ error: "Session not found" }, 404);
			}
			return new Response(
				openSessionLiveStream({
					harness: harness as HarnessName,
					sessionId,
					level: rawLevel as SessionDetailLevel,
					signal: request.signal,
				}),
				{
					headers: {
						"Content-Type": "text/event-stream; charset=utf-8",
						"Cache-Control": "no-cache",
						Connection: "keep-alive",
					},
				},
			);
		}

		if (resource === "sessions" && segments.length >= 3 && method === "GET") {
			const harness = segments[2] ?? "";
			if (!isValidHarness(harness))
				return json({ error: `Unknown harness: ${harness}` }, 400);
			const sessionId = safeDecodeComponent(
				segments.slice(3).join("/"),
				"sessionId",
			);
			if (!sessionId.trim()) {
				throw new ApiValidationError("sessionId is required");
			}
			const rawLevel = url.searchParams.get("level") ?? "agent_full";
			if (!levelSet.has(rawLevel))
				return json({ error: `Unknown detail level: ${rawLevel}` }, 400);
			const key = `${harness}:${sessionId}`;
			if (!store.sessionEntry(key)) {
				return json({ error: "Session not found" }, 404);
			}
			return json(
				await sessionDetailPayload(key, rawLevel as SessionDetailLevel),
			);
		}

		if (resource === "sessions" && method === "GET") {
			const range = rangeFrom(url);
			const payload: SessionsPayload = {
				sessions: store.sessionSummaries(range),
				indexedAt: store.lastIndexedAt(),
				warnings: store.warningList(),
			};
			return json(payload);
		}

		if (resource === "projects" && method === "GET")
			return json(projectReportPayload(filtersFrom(url)));

		if (resource === "models" && method === "GET")
			return json(modelReportPayload(filtersFrom(url)));

		if (resource === "harnesses" && method === "GET")
			return json(harnessReportPayload(filtersFrom(url), store.sourcePaths()));

		return json({ error: "Not found" }, 404);
	} catch (error) {
		if (error instanceof ApiValidationError) {
			return json({ error: error.message }, error.status);
		}
		if (error instanceof SyntaxError) {
			return json({ error: "Request body must be valid JSON" }, 400);
		}
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[api] ${url.pathname}: ${message}`);
		return json({ error: message }, store.isReady ? 500 : 503);
	}
}
