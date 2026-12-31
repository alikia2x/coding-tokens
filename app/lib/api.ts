import type {
	AppSettings,
	AppUpdateState,
	BatchExportOrganization,
	BatchSessionExportResult,
	CodexBarClearResult,
	CodexBarImportStatus,
	CustomModelPriceRule,
	DesktopPopoverAction,
	ExploreBucket,
	ExploreDimension,
	ExploreMetric,
	ExploreMode,
	ExplorePayload,
	FilePreviewPayload,
	HarnessReportPayload,
	HeatmapPayload,
	ModelReportPayload,
	OverviewPayload,
	PricingCatalogSearchItem,
	PricingFetchAttempt,
	PricingPayload,
	ProjectReportPayload,
	QuotaHistoryPayload,
	QuotaProviderConfig,
	QuotaProviderId,
	QuotaStatusPayload,
	QuotaValueCycleSessionsPayload,
	QuotaValueCyclesPayload,
	QuotaValuePayload,
	SearchPayload,
	SessionDetailLevel,
	SessionDetailPayload,
	SessionExportResult,
	SessionSummary,
	SessionsPayload,
	SessionsSearchPayload,
	StatusPayload,
} from "@shared/types";
import type { ResolvedRange } from "./time-range";

export class ApiError extends Error {
	status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

function queryString(
	values: Record<string, string | number | null | undefined>,
): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(values)) {
		if (value === null || value === undefined || value === "") continue;
		params.set(key, String(value));
	}
	const text = params.toString();
	return text ? `?${text}` : "";
}

export interface RequestOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

function withTimeoutSignal(
	signal?: AbortSignal,
	timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): { signal: AbortSignal; cleanup: () => void } {
	const controller = new AbortController();
	const onAbort = () => controller.abort(signal?.reason);
	if (signal) {
		if (signal.aborted) {
			controller.abort(signal.reason);
		} else {
			signal.addEventListener("abort", onAbort, { once: true });
		}
	}
	const timer =
		timeoutMs > 0 && Number.isFinite(timeoutMs)
			? globalThis.setTimeout(() => {
					controller.abort(
						new DOMException("Request timed out", "TimeoutError"),
					);
				}, timeoutMs)
			: null;
	return {
		signal: controller.signal,
		cleanup: () => {
			if (timer !== null) globalThis.clearTimeout(timer);
			if (signal) signal.removeEventListener("abort", onAbort);
		},
	};
}

async function getJson<T>(path: string, options?: RequestOptions): Promise<T> {
	const timeout = withTimeoutSignal(options?.signal, options?.timeoutMs);
	try {
		const response = await fetch(path, {
			headers: { Accept: "application/json" },
			signal: timeout.signal,
		});
		return await readJsonResponse<T>(response);
	} finally {
		timeout.cleanup();
	}
}

async function sendJson<T>(
	path: string,
	method: "POST" | "PUT",
	body: unknown,
	fallbackMessage?: string,
	options?: RequestOptions,
): Promise<T> {
	const timeout = withTimeoutSignal(options?.signal, options?.timeoutMs);
	try {
		const response = await fetch(path, {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal: timeout.signal,
		});
		return await readJsonResponse<T>(response, fallbackMessage);
	} finally {
		timeout.cleanup();
	}
}

async function deleteJson<T>(
	path: string,
	fallbackMessage?: string,
	options?: RequestOptions,
): Promise<T> {
	const timeout = withTimeoutSignal(options?.signal, options?.timeoutMs);
	try {
		const response = await fetch(path, {
			method: "DELETE",
			headers: { Accept: "application/json" },
			signal: timeout.signal,
		});
		return await readJsonResponse<T>(response, fallbackMessage);
	} finally {
		timeout.cleanup();
	}
}

async function readErrorMessage(
	response: Response,
	fallbackMessage: string,
): Promise<string> {
	const text = await response.text().catch(() => "");
	if (!text) return fallbackMessage;
	try {
		const body = JSON.parse(text) as { error?: string };
		if (body.error) return body.error;
	} catch {}
	return text;
}

async function readJsonResponse<T>(
	response: Response,
	fallbackMessage?: string,
): Promise<T> {
	if (!response.ok) {
		const message = await readErrorMessage(
			response,
			fallbackMessage ?? response.statusText,
		);
		throw new ApiError(message, response.status);
	}
	return (await response.json()) as T;
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = filename;
	anchor.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function rangeQuery(range: { from: number | null; until: number | null }) {
	return {
		from: range.from,
		until: range.until,
	};
}

export interface SingleSessionExportRequestOptions {
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	includeSubagents?: boolean;
	scopeSubagentsToRange?: boolean;
	turnStart?: number;
	turnEnd?: number;
}

export interface SingleSessionExportProgress {
	completed: number;
	total: number;
	currentTitle?: string;
}

export interface SingleSessionExportStreamOptions
	extends SingleSessionExportRequestOptions {
	directory?: string;
	download?: boolean;
	signal?: AbortSignal;
	onProgress?: (progress: SingleSessionExportProgress) => void;
}

function buildSingleSessionExportBody(
	level: SessionDetailLevel,
	options?: SingleSessionExportRequestOptions,
	extra?: { directory?: string; download?: boolean; stream?: boolean },
) {
	return {
		level,
		...(extra?.directory ? { directory: extra.directory } : {}),
		...(extra?.download ? { download: true } : {}),
		...(extra?.stream ? { stream: true } : {}),
		...(options?.includeTimestamps !== undefined
			? { includeTimestamps: options.includeTimestamps }
			: {}),
		...(options?.includeTokenStats !== undefined
			? { includeTokenStats: options.includeTokenStats }
			: {}),
		...(options?.includeReasoning !== undefined
			? { includeReasoning: options.includeReasoning }
			: {}),
		...(options?.includeAgentMessages !== undefined
			? { includeAgentMessages: options.includeAgentMessages }
			: {}),
		...(options?.includeSubagents !== undefined
			? { includeSubagents: options.includeSubagents }
			: {}),
		...(options?.scopeSubagentsToRange !== undefined
			? { scopeSubagentsToRange: options.scopeSubagentsToRange }
			: {}),
		...(options?.turnStart !== undefined
			? { turnStart: options.turnStart }
			: {}),
		...(options?.turnEnd !== undefined ? { turnEnd: options.turnEnd } : {}),
	};
}

export const api = {
	resolveSession: (id: string, requestOptions?: RequestOptions) =>
		getJson<{
			query: string;
			exact: SessionSummary | null;
			matches: SessionSummary[];
		}>(`/api/sessions/resolve${queryString({ id })}`, requestOptions),
	status: (requestOptions?: RequestOptions) =>
		getJson<StatusPayload>("/api/status", requestOptions),
	settings: (requestOptions?: RequestOptions) =>
		getJson<AppSettings>("/api/settings", requestOptions),
	updateSettings: async (partial: Partial<AppSettings>): Promise<AppSettings> =>
		sendJson<AppSettings>(
			"/api/settings",
			"PUT",
			partial,
			"Could not save settings",
		),
	refresh: async (requestOptions?: RequestOptions): Promise<void> => {
		const timeout = withTimeoutSignal(
			requestOptions?.signal,
			requestOptions?.timeoutMs,
		);
		try {
			const response = await fetch("/api/refresh", {
				method: "POST",
				signal: timeout.signal,
			});
			if (!response.ok) {
				throw new ApiError(
					await readErrorMessage(response, "Refresh failed"),
					response.status,
				);
			}
		} finally {
			timeout.cleanup();
		}
	},
	cancelRefresh: async (): Promise<{
		cancelled: boolean;
		status: StatusPayload;
	}> =>
		sendJson<{ cancelled: boolean; status: StatusPayload }>(
			"/api/refresh/cancel",
			"POST",
			{},
			"Could not cancel refresh",
		),
	pricing: (requestOptions?: RequestOptions) =>
		getJson<PricingPayload>("/api/pricing", requestOptions),
	searchPricingCatalog: (
		q: string,
		limit = 25,
		requestOptions?: RequestOptions,
	) =>
		getJson<{ items: PricingCatalogSearchItem[] }>(
			`/api/pricing/catalog${queryString({ q, limit })}`,
			requestOptions,
		),
	updatePricingSettings: (partial: {
		autoFetch?: boolean;
		endpoint?: string;
		cacheTtlHours?: number;
	}): Promise<PricingPayload> =>
		sendJson<PricingPayload>(
			"/api/pricing/settings",
			"PUT",
			partial,
			"Could not save pricing settings",
		),
	refreshPricing: (): Promise<
		PricingPayload & { attempt: PricingFetchAttempt }
	> =>
		sendJson<PricingPayload & { attempt: PricingFetchAttempt }>(
			"/api/pricing/refresh",
			"POST",
			{},
			"Could not refresh pricing catalog",
		),
	upsertPricingRule: (
		rule: Omit<CustomModelPriceRule, "updatedAt">,
	): Promise<PricingPayload> =>
		sendJson<PricingPayload>(
			"/api/pricing/rules",
			"PUT",
			{ rule },
			"Could not save model price rule",
		),
	importPricingRules: (
		rules: Record<string, CustomModelPriceRule>,
		replace = false,
	): Promise<PricingPayload> =>
		sendJson<PricingPayload>(
			"/api/pricing/rules",
			"PUT",
			{ rules, replace },
			"Could not import model price rules",
		),
	deletePricingRule: async (modelKey: string): Promise<PricingPayload> => {
		const response = await fetch(
			`/api/pricing/rules/${encodeURIComponent(modelKey)}`,
			{ method: "DELETE" },
		);
		return readJsonResponse<PricingPayload>(
			response,
			"Could not delete model price rule",
		);
	},
	overview: (
		range: ResolvedRange,
		bucket?: "hour" | "day" | "week" | "month",
		requestOptions?: RequestOptions,
	) =>
		getJson<OverviewPayload>(
			`/api/overview${queryString({ ...rangeQuery(range), bucket })}`,
			requestOptions,
		),
	sessions: (range: ResolvedRange, requestOptions?: RequestOptions) =>
		getJson<SessionsPayload>(
			`/api/sessions${queryString(rangeQuery(range))}`,
			requestOptions,
		),
	projects: (range: ResolvedRange, requestOptions?: RequestOptions) =>
		getJson<ProjectReportPayload>(
			`/api/projects${queryString(rangeQuery(range))}`,
			requestOptions,
		),
	models: (range: ResolvedRange, requestOptions?: RequestOptions) =>
		getJson<ModelReportPayload>(
			`/api/models${queryString(rangeQuery(range))}`,
			requestOptions,
		),
	heatmap: (weeks = 53, requestOptions?: RequestOptions) =>
		getJson<HeatmapPayload>(
			`/api/heatmap${queryString({ weeks })}`,
			requestOptions,
		),
	explore: (
		options: {
			from: number | null;
			until: number | null;
			mode: ExploreMode;
			metric: ExploreMetric;
			dimension: ExploreDimension;
			bucket?: ExploreBucket;
			breakdown: ExploreDimension | "none";
			harnesses?: string[];
			projects?: string[];
			models?: string[];
		},
		requestOptions?: RequestOptions,
	) => {
		const params = new URLSearchParams();
		params.set("mode", options.mode);
		params.set("metric", options.metric);
		params.set("dimension", options.dimension);
		if (options.bucket && (options.bucket as string) !== "auto") {
			params.set("bucket", options.bucket);
		}
		params.set("breakdown", options.breakdown);
		if (options.from !== null) params.set("from", String(options.from));
		if (options.until !== null) params.set("until", String(options.until));
		for (const harness of options.harnesses ?? [])
			params.append("harness", harness);
		for (const project of options.projects ?? [])
			params.append("project", project);
		for (const model of options.models ?? []) params.append("model", model);
		return getJson<ExplorePayload>(
			`/api/explore?${params.toString()}`,
			requestOptions,
		);
	},
	harnesses: (range: ResolvedRange, requestOptions?: RequestOptions) =>
		getJson<HarnessReportPayload>(
			`/api/harnesses${queryString(rangeQuery(range))}`,
			requestOptions,
		),
	sessionDetail: (
		harness: string,
		sessionId: string,
		level: SessionDetailLevel = "agent_full",
		requestOptions?: RequestOptions,
	) =>
		getJson<SessionDetailPayload>(
			`/api/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(
				sessionId,
			)}${queryString({ level })}`,
			requestOptions,
		),
	chooseExportDirectory: (): Promise<{
		supported: boolean;
		path: string | null;
		cancelled: boolean;
	}> => sendJson("/api/dialog/directory", "POST", {}),
	revealPath: (targetPath: string): Promise<{ ok: boolean }> =>
		sendJson("/api/dialog/reveal", "POST", { path: targetPath }),
	filePreview: (
		path: string,
		cwd?: string | null,
		requestOptions?: RequestOptions,
	) =>
		getJson<FilePreviewPayload>(
			`/api/files/preview${queryString({ path, cwd })}`,
			requestOptions,
		),
	toggleWindowMaximize: (): Promise<{ ok: boolean; supported: boolean }> =>
		sendJson("/api/window/toggle-maximize", "POST", {}),
	getWindowZoom: (
		requestOptions?: RequestOptions,
	): Promise<{ supported: boolean; level: number }> =>
		getJson("/api/window/zoom", requestOptions),
	setWindowZoom: (
		action: "in" | "out" | "reset" | "set",
		level?: number,
	): Promise<{ ok: boolean; supported: boolean; level: number }> =>
		sendJson(
			"/api/window/zoom",
			"POST",
			level !== undefined ? { action, level } : { action },
		),
	updateStatus: (requestOptions?: RequestOptions) =>
		getJson<AppUpdateState>("/api/update", requestOptions),
	checkForUpdate: (): Promise<AppUpdateState> =>
		sendJson("/api/update/check", "POST", {}),
	downloadUpdate: (): Promise<AppUpdateState> =>
		sendJson("/api/update/download", "POST", {}),
	applyUpdate: (): Promise<AppUpdateState> =>
		sendJson("/api/update/apply", "POST", {}),
	openReleasePage: (): Promise<{ ok: boolean; supported: boolean }> =>
		sendJson("/api/update/releases", "POST", {}),
	exportSession: (
		harness: string,
		sessionId: string,
		level: SessionDetailLevel,
		directory?: string,
		options?: SingleSessionExportRequestOptions,
	): Promise<SessionExportResult> =>
		sendJson(
			`/api/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(
				sessionId,
			)}/export`,
			"POST",
			buildSingleSessionExportBody(level, options, { directory }),
		),
	downloadSessionMarkdown: async (
		harness: string,
		sessionId: string,
		level: SessionDetailLevel,
		options?: SingleSessionExportRequestOptions,
	): Promise<string> => {
		const response = await fetch(
			`/api/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(
				sessionId,
			)}/export`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(
					buildSingleSessionExportBody(level, options, { download: true }),
				),
			},
		);
		if (!response.ok) {
			throw new ApiError(
				await readErrorMessage(response, `HTTP ${response.status}`),
				response.status,
			);
		}
		const disposition = response.headers.get("Content-Disposition") ?? "";
		const match = disposition.match(/filename="([^"]+)"/u);
		const filename = match?.[1] ?? "session.md";
		const blob = await response.blob();
		triggerBlobDownload(blob, filename);
		return filename;
	},
	exportSessionStream: async (
		harness: string,
		sessionId: string,
		level: SessionDetailLevel,
		options?: SingleSessionExportStreamOptions,
	): Promise<SessionExportResult> => {
		const url = `/api/sessions/${encodeURIComponent(harness)}/${encodeURIComponent(
			sessionId,
		)}/export`;
		const response = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			signal: options?.signal,
			body: JSON.stringify(
				buildSingleSessionExportBody(level, options, {
					directory: options?.directory,
					download: options?.download,
					stream: true,
				}),
			),
		});
		if (!response.ok) {
			throw new ApiError(
				await readErrorMessage(response, `HTTP ${response.status}`),
				response.status,
			);
		}
		if (response.headers.get("Content-Type")?.includes("application/json")) {
			return (await response.json()) as SessionExportResult;
		}
		const reader = response.body?.getReader();
		if (!reader) {
			if (options?.download) {
				const disposition = response.headers.get("Content-Disposition") ?? "";
				const match = disposition.match(/filename="([^"]+)"/u);
				const filename = match?.[1] ?? "session.md";
				const blob = await response.blob();
				if (!options.signal?.aborted) {
					triggerBlobDownload(blob, filename);
				}
				return { path: filename, filename, bytes: blob.size };
			}
			return sendJson(
				url,
				"POST",
				buildSingleSessionExportBody(level, options, {
					directory: options?.directory,
				}),
				undefined,
				{ signal: options?.signal },
			);
		}

		const decoder = new TextDecoder();
		let buffer = "";
		let finalResult: SessionExportResult | null = null;
		const processLine = (line: string): void => {
			const trimmed = line.trim();
			if (!trimmed) return;
			const event = JSON.parse(trimmed) as
				| {
						type: "progress";
						completed: number;
						total: number;
						currentTitle?: string;
				  }
				| {
						type: "done";
						result: SessionExportResult;
						fileBase64?: string;
						filename?: string;
						contentType?: string;
				  }
				| { type: "error"; error: string };
			if (event.type === "progress") {
				options?.onProgress?.({
					completed: event.completed,
					total: event.total,
					currentTitle: event.currentTitle,
				});
			} else if (event.type === "error") {
				throw new Error(event.error);
			} else if (event.type === "done") {
				if (event.fileBase64 && !options?.signal?.aborted) {
					const bytes = base64ToBytes(event.fileBase64);
					const blob = new Blob([bytes], {
						type: event.contentType || "text/markdown; charset=utf-8",
					});
					triggerBlobDownload(blob, event.filename || event.result.filename);
				}
				finalResult = event.result;
			}
		};

		const onAbort = () => {
			void reader.cancel().catch(() => {});
		};
		if (options?.signal) {
			if (options.signal.aborted) {
				onAbort();
				throw new DOMException("Export cancelled", "AbortError");
			}
			options.signal.addEventListener("abort", onAbort, { once: true });
		}

		try {
			while (true) {
				const { done, value } = await reader.read();
				if (options?.signal?.aborted) {
					throw new DOMException("Export cancelled", "AbortError");
				}
				if (value) {
					buffer += decoder.decode(value, { stream: !done });
				}
				if (done) {
					buffer += decoder.decode();
					for (const line of buffer.split("\n")) {
						processLine(line);
					}
					break;
				}
				const lines = buffer.split("\n");
				buffer = lines.pop() ?? "";
				for (const line of lines) {
					processLine(line);
				}
			}
		} finally {
			options?.signal?.removeEventListener("abort", onAbort);
			reader.releaseLock();
		}

		if (!finalResult) {
			throw new Error("Export stream ended unexpectedly");
		}
		return finalResult;
	},
	exportSessionsBatch: (options: {
		keys: string[];
		level: SessionDetailLevel;
		includeTimestamps?: boolean;
		includeTokenStats?: boolean;
		includeReasoning?: boolean;
		includeAgentMessages?: boolean;
		includeSubagents?: boolean;
		directory?: string;
	}): Promise<BatchSessionExportResult> =>
		sendJson("/api/sessions/export", "POST", options),
	exportSessionsBatchStream: async (options: {
		keys: string[];
		level: SessionDetailLevel;
		includeTimestamps?: boolean;
		includeTokenStats?: boolean;
		includeReasoning?: boolean;
		includeAgentMessages?: boolean;
		includeSubagents?: boolean;
		directory?: string;
		asZip?: boolean;
		organization?: BatchExportOrganization;
		pathTemplate?: string;
		download?: boolean;
		signal?: AbortSignal;
		onProgress?: (progress: {
			completed: number;
			total: number;
			currentTitle?: string;
		}) => void;
	}): Promise<BatchSessionExportResult> => {
		const response = await fetch("/api/sessions/export", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			signal: options.signal,
			body: JSON.stringify({
				keys: options.keys,
				level: options.level,
				includeTimestamps: options.includeTimestamps,
				includeTokenStats: options.includeTokenStats,
				includeReasoning: options.includeReasoning,
				includeAgentMessages: options.includeAgentMessages,
				includeSubagents: options.includeSubagents,
				directory: options.directory,
				asZip: options.asZip,
				organization: options.organization,
				pathTemplate: options.pathTemplate,
				download: options.download,
				stream: true,
			}),
		});
		if (!response.ok) {
			throw new ApiError(
				await readErrorMessage(response, `HTTP ${response.status}`),
				response.status,
			);
		}
		if (response.headers.get("Content-Type")?.includes("application/json")) {
			return (await response.json()) as BatchSessionExportResult;
		}
		const reader = response.body?.getReader();
		if (!reader) {
			return sendJson("/api/sessions/export", "POST", {
				keys: options.keys,
				level: options.level,
				includeTimestamps: options.includeTimestamps,
				includeTokenStats: options.includeTokenStats,
				includeReasoning: options.includeReasoning,
				includeAgentMessages: options.includeAgentMessages,
				includeSubagents: options.includeSubagents,
				directory: options.directory,
			});
		}
		const decoder = new TextDecoder();
		let buffer = "";
		let finalResult: BatchSessionExportResult | null = null;
		const processLine = (line: string): void => {
			const trimmed = line.trim();
			if (!trimmed) return;
			const event = JSON.parse(trimmed) as
				| {
						type: "progress";
						completed: number;
						total: number;
						currentTitle?: string;
				  }
				| {
						type: "done";
						result: BatchSessionExportResult;
						zipBase64?: string;
				  }
				| { type: "error"; error: string };
			if (event.type === "progress") {
				options.onProgress?.({
					completed: event.completed,
					total: event.total,
					currentTitle: event.currentTitle,
				});
			} else if (event.type === "error") {
				throw new Error(event.error);
			} else if (event.type === "done") {
				if (event.zipBase64 && !options.signal?.aborted) {
					const bytes = base64ToBytes(event.zipBase64);
					const blob = new Blob([bytes], { type: "application/zip" });
					triggerBlobDownload(blob, event.result.filename);
				}
				finalResult = event.result;
			}
		};
		while (true) {
			const { done, value } = await reader.read();
			if (value) {
				buffer += decoder.decode(value, { stream: !done });
			}
			if (done) {
				buffer += decoder.decode();
				for (const line of buffer.split("\n")) {
					processLine(line);
				}
				break;
			}
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				processLine(line);
			}
		}
		if (!finalResult) {
			throw new Error("Export stream ended unexpectedly");
		}
		return finalResult;
	},
	search: (
		query: string,
		limit = 15,
		requestOptions?: RequestOptions & { includeInternal?: boolean },
	) =>
		getJson<SearchPayload>(
			`/api/search${queryString({
				q: query,
				limit,
				includeInternal: requestOptions?.includeInternal ? 1 : undefined,
			})}`,
			requestOptions,
		),
	sessionsSearch: (
		range: ResolvedRange,
		query: string,
		requestOptions?: RequestOptions & { includeInternal?: boolean },
	) =>
		getJson<SessionsSearchPayload>(
			`/api/sessions/search${queryString({
				...rangeQuery(range),
				q: query,
				includeInternal: requestOptions?.includeInternal ? 1 : undefined,
			})}`,
			requestOptions,
		),
	quotas: (requestOptions?: RequestOptions) =>
		getJson<QuotaStatusPayload>("/api/quotas", requestOptions),
	getCodexBarImportStatus: (requestOptions?: RequestOptions) =>
		getJson<CodexBarImportStatus>(
			"/api/quotas/import-codexbar",
			requestOptions,
		),
	importCodexBarHistory: () =>
		sendJson<{ inserted: number; duplicates: number; skipped: number }>(
			"/api/quotas/import-codexbar",
			"POST",
			{
				confirm: true,
			},
		),
	clearCodexBarHistory: (requestOptions?: RequestOptions) =>
		deleteJson<CodexBarClearResult>(
			"/api/quotas/import-codexbar",
			"Could not clear imported CodexBar history",
			requestOptions,
		),
	refreshQuotas: (
		providerIds?: QuotaProviderId[],
		requestOptions?: RequestOptions,
	) =>
		sendJson<QuotaStatusPayload>(
			"/api/quotas/refresh",
			"POST",
			providerIds && providerIds.length > 0 ? { providerIds } : {},
			"Could not refresh quotas",
			requestOptions,
		),
	quotaHistory: (
		params: {
			providerId?: QuotaProviderId;
			accountKey?: string;
			windowId?: string;
			from?: number;
			until?: number;
		},
		requestOptions?: RequestOptions,
	) =>
		getJson<QuotaHistoryPayload>(
			`/api/quotas/history${queryString({
				providerId: params.providerId,
				accountKey: params.accountKey,
				windowId: params.windowId,
				from: params.from,
				until: params.until,
			})}`,
			requestOptions,
		),
	quotaValue: (
		params: {
			providerId?: QuotaProviderId;
			periodDays?: number;
			historyDays?: number;
		} = {},
		requestOptions?: RequestOptions,
	) =>
		getJson<QuotaValuePayload>(
			`/api/quotas/value${queryString({
				providerId: params.providerId,
				periodDays: params.periodDays,
				historyDays: params.historyDays,
			})}`,
			requestOptions,
		),
	quotaValueCycles: (
		params: {
			providerId?: QuotaProviderId;
			accountKey?: string;
			pool?: string;
			windowType?: string;
			model?: string;
			cleanOnly?: boolean;
			historyDays?: number;
			limit?: number;
			offset?: number;
		} = {},
		requestOptions?: RequestOptions,
	) =>
		getJson<QuotaValueCyclesPayload>(
			`/api/quotas/value/cycles${queryString({
				providerId: params.providerId,
				accountKey: params.accountKey,
				pool: params.pool,
				windowType: params.windowType,
				model: params.model,
				cleanOnly: params.cleanOnly ? "true" : undefined,
				historyDays: params.historyDays,
				limit: params.limit,
				offset: params.offset,
			})}`,
			requestOptions,
		),
	quotaValueCycleSessions: (
		params: {
			providerId: QuotaProviderId;
			poolKey?: string | null;
			startMs: number;
			endMs: number;
			model?: string | null;
		},
		requestOptions?: RequestOptions,
	) =>
		getJson<QuotaValueCycleSessionsPayload>(
			`/api/quotas/value/cycles/sessions${queryString({
				providerId: params.providerId,
				pool: params.poolKey ?? undefined,
				startMs: params.startMs,
				endMs: params.endMs,
				model: params.model ?? undefined,
			})}`,
			requestOptions,
		),
	updateQuotaConfig: (
		patch: {
			providerId: QuotaProviderId;
			enabled?: boolean;
			region?: string;
			apiKey?: string | null;
			monthlyPriceUsd?: number | null;
		},
		requestOptions?: RequestOptions,
	) =>
		sendJson<QuotaProviderConfig>(
			"/api/quotas/config",
			"POST",
			patch,
			"Could not update quota provider configuration",
			requestOptions,
		),
	desktopPopoverAction: (
		action: DesktopPopoverAction,
		requestOptions?: RequestOptions,
	) =>
		sendJson<{ ok: boolean }>(
			"/api/desktop/popover-action",
			"POST",
			action,
			"Failed to perform tray action",
			requestOptions,
		),
};
