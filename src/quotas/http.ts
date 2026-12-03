import type { QuotaFetchStatus } from "@shared/types";
import type { FetchFn } from "./types";

export const DEFAULT_HTTP_TIMEOUT_MS = 12_000;

export interface HttpRequestOptions {
	method?: "GET" | "POST" | "PUT" | "DELETE";
	headers?: Record<string, string>;
	body?: string | Uint8Array;
	timeoutMs?: number;
	accept?: string;
	nowMs?: number;
}

export interface HttpResponseResult<T = unknown> {
	ok: boolean;
	status: number;
	headers: Headers;
	data: T | null;
	rawBytes: Uint8Array | null;
	text: string;
	classification: "ok" | "expired" | "rate_limited" | "unavailable" | "error";
	errorCode: string | null;
	errorMessage: string | null;
	retryAfterMs: number | null;
}

export function redactSecrets(input: string): string {
	return input
		.replace(/\b(Bearer|Token|Basic)\s+[A-Za-z0-9._\-+/=]+/gi, "$1 [redacted]")
		.replace(
			/\b(sk-ant|sk-proj|github_pat|gho|ghp|ghu|ghs|ghr|sk|rk|pk|xai)[-_][A-Za-z0-9._-]{8,}/g,
			"$1-[redacted]",
		);
}

export function parseRetryAfterMs(
	headers: Headers,
	nowMs: number = Date.now(),
): number | null {
	const raw = headers.get("retry-after");
	if (!raw) {
		return null;
	}
	const trimmed = raw.trim();
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return Number.isFinite(seconds) && seconds > 0
			? Math.round(seconds * 1000)
			: null;
	}
	const parsedDate = Date.parse(trimmed);
	if (!Number.isNaN(parsedDate)) {
		const diff = parsedDate - nowMs;
		return diff > 0 ? diff : null;
	}
	return null;
}

export function classifyHttpStatus(
	status: number,
): "ok" | "expired" | "rate_limited" | "unavailable" | "error" {
	if (status >= 200 && status < 300) {
		return "ok";
	}
	if (status === 401 || status === 403) {
		return "expired";
	}
	if (status === 429) {
		return "rate_limited";
	}
	if (status === 408 || status >= 500) {
		return "unavailable";
	}
	return "error";
}

export function classificationToFetchStatus(
	classification: HttpResponseResult["classification"],
): QuotaFetchStatus {
	switch (classification) {
		case "ok":
			return "ok";
		case "rate_limited":
			return "rate_limited";
		case "unavailable":
			return "unavailable";
		case "expired":
		case "error":
			return "error";
	}
}

function truncateWithoutBreakingUrl(input: string, maxLen: number): string {
	if (input.length <= maxLen) {
		return input;
	}
	let cut = maxLen;
	// Avoid chopping an http(s):// URL in the middle of its path
	const urlRegex = /https?:\/\/\S+/g;
	for (const match of input.matchAll(urlRegex)) {
		const start = match.index ?? 0;
		const end = start + match[0].length;
		if (start < cut && end > cut) {
			const beforeUrl = input
				.slice(0, start)
				.trimEnd()
				.replace(/\s+(?:at|in|on|to|from|via|see|visit|or|:)$/i, "")
				.trimEnd();
			if (beforeUrl.length > 0) {
				return beforeUrl;
			}
			// URL starts at the beginning of the message: keep at least scheme+host
			const hostMatch = /^https?:\/\/[^/\s]+/.exec(match[0]);
			return hostMatch ? hostMatch[0].slice(0, maxLen) : input.slice(0, maxLen);
		}
	}
	const lastSpace = input.lastIndexOf(" ", cut);
	if (lastSpace > Math.floor(maxLen * 0.6)) {
		cut = lastSpace;
	}
	return input.slice(0, cut).trimEnd();
}

function summarizeErrorMessage(
	status: number,
	data: unknown,
	text: string,
): string {
	if (data && typeof data === "object") {
		const obj = data as Record<string, unknown>;
		const nestedError =
			obj.error && typeof obj.error === "object"
				? (obj.error as Record<string, unknown>)
				: null;
		const rawCode =
			(typeof nestedError?.code === "string" && nestedError.code.trim()) ||
			(typeof obj.code === "string" && obj.code.trim()) ||
			null;
		const candidate =
			(typeof nestedError?.message === "string" &&
				nestedError.message.trim()) ||
			(typeof obj.message === "string" && obj.message.trim()) ||
			(typeof obj.msg === "string" && obj.msg.trim()) ||
			(typeof obj.detail === "string" && obj.detail.trim()) ||
			(typeof obj.error === "string" && obj.error.trim()) ||
			null;
		if (candidate) {
			const isGenericError = /^error$/i.test(candidate);
			const enriched =
				isGenericError && rawCode ? `${candidate}: ${rawCode}` : candidate;
			return truncateWithoutBreakingUrl(redactSecrets(enriched), 280);
		}
		if (rawCode) {
			return truncateWithoutBreakingUrl(
				redactSecrets(`HTTP ${status}: ${rawCode}`),
				280,
			);
		}
	}
	const cleanText = redactSecrets(text.replace(/\s+/g, " ").trim());
	if (cleanText) {
		return truncateWithoutBreakingUrl(`HTTP ${status}: ${cleanText}`, 240);
	}
	return `HTTP ${status}`;
}

export async function requestQuotaJson<T = unknown>(
	fetchFn: FetchFn,
	url: string,
	options: HttpRequestOptions = {},
): Promise<HttpResponseResult<T>> {
	return executeHttpRequest<T>(fetchFn, url, {
		...options,
		accept: options.accept ?? "application/json",
	});
}

export async function requestQuotaBytes(
	fetchFn: FetchFn,
	url: string,
	options: HttpRequestOptions = {},
): Promise<HttpResponseResult<unknown>> {
	return executeHttpRequest<unknown>(fetchFn, url, options, true);
}

async function executeHttpRequest<T>(
	fetchFn: FetchFn,
	url: string,
	options: HttpRequestOptions,
	binary = false,
): Promise<HttpResponseResult<T>> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
	const nowMs = options.nowMs ?? Date.now();
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | null = null;

	const headers: Record<string, string> = {
		Accept: options.accept ?? "application/json",
		...options.headers,
	};

	const timeoutPromise = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
			reject(new Error(`Request timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	});

	try {
		const fetchBody =
			options.body instanceof Uint8Array
				? (options.body as unknown as BodyInit)
				: options.body;
		const response = await Promise.race([
			fetchFn(url, {
				method: options.method ?? "GET",
				headers,
				body: fetchBody,
				signal: controller.signal,
			}),
			timeoutPromise,
		]);

		const classification = classifyHttpStatus(response.status);
		const retryAfterMs =
			classification === "rate_limited"
				? parseRetryAfterMs(response.headers, nowMs)
				: null;

		if (binary) {
			const buf = new Uint8Array(
				await Promise.race([response.arrayBuffer(), timeoutPromise]),
			);
			const text = new TextDecoder().decode(buf);
			return {
				ok: response.ok,
				status: response.status,
				headers: response.headers,
				data: null,
				rawBytes: buf,
				text,
				classification,
				errorCode: response.ok ? null : `http_${response.status}`,
				errorMessage: response.ok
					? null
					: summarizeErrorMessage(response.status, null, text),
				retryAfterMs,
			};
		}

		const text = await Promise.race([response.text(), timeoutPromise]);
		let data: T | null = null;
		if (text.trim().length > 0) {
			try {
				data = JSON.parse(text) as T;
			} catch {
				data = null;
			}
		}

		if (!response.ok) {
			return {
				ok: false,
				status: response.status,
				headers: response.headers,
				data,
				rawBytes: null,
				text,
				classification,
				errorCode: `http_${response.status}`,
				errorMessage: summarizeErrorMessage(response.status, data, text),
				retryAfterMs,
			};
		}

		if (text.trim().length > 0 && data === null) {
			return {
				ok: false,
				status: response.status,
				headers: response.headers,
				data: null,
				rawBytes: null,
				text,
				classification: "error",
				errorCode: "invalid_json",
				errorMessage: "Response was not valid JSON",
				retryAfterMs: null,
			};
		}

		return {
			ok: true,
			status: response.status,
			headers: response.headers,
			data,
			rawBytes: null,
			text,
			classification: "ok",
			errorCode: null,
			errorMessage: null,
			retryAfterMs: null,
		};
	} catch (err) {
		const message =
			err instanceof Error
				? redactSecrets(err.message)
				: "Network request failed";
		return {
			ok: false,
			status: 0,
			headers: new Headers(),
			data: null,
			rawBytes: null,
			text: "",
			classification: "unavailable",
			errorCode: message.toLowerCase().includes("timed out")
				? "timeout"
				: "network_error",
			errorMessage: message,
			retryAfterMs: null,
		};
	} finally {
		if (timer !== null) {
			clearTimeout(timer);
		}
	}
}
