import {
	QUOTA_PROVIDER_IDS,
	type QuotaProviderId,
	type QuotaProviderSettingEntry,
} from "@shared/types";
import { CodexBarImportError, CodexBarNotFoundError } from "../data/codexbar";
import { store } from "../data/store";

const QUOTA_PROVIDER_SET = new Set<string>(QUOTA_PROVIDER_IDS);

export interface QuotasRouteHelpers {
	json: (value: unknown, status?: number) => Response;
	readJsonBody: (request: Request) => Promise<Record<string, unknown>>;
	numberParam: (url: URL, name: string) => number | null;
	validationError: (message: string, status?: number) => Error;
}

function assertQuotaProviderId(
	raw: unknown,
	helpers: QuotasRouteHelpers,
): QuotaProviderId {
	if (typeof raw !== "string" || !QUOTA_PROVIDER_SET.has(raw)) {
		throw helpers.validationError(
			`Invalid quota providerId: ${String(raw ?? "")}`,
			400,
		);
	}
	return raw as QuotaProviderId;
}

async function readOptionalJsonBody(
	request: Request,
	helpers: QuotasRouteHelpers,
): Promise<Record<string, unknown>> {
	const contentType = request.headers.get("content-type") ?? "";
	const contentLength = request.headers.get("content-length");
	if (!contentType && (!contentLength || contentLength === "0")) {
		return {};
	}
	if (contentType.toLowerCase().includes("application/json")) {
		const raw = await request.text();
		if (!raw.trim()) {
			return {};
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			throw helpers.validationError("Request body must be valid JSON", 400);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw helpers.validationError("Request body must be a JSON object", 400);
		}
		return parsed as Record<string, unknown>;
	}
	return helpers.readJsonBody(request);
}

export async function handleQuotasRoute(
	url: URL,
	request: Request,
	segments: string[],
	helpers: QuotasRouteHelpers,
): Promise<Response | null> {
	const method = request.method.toUpperCase();
	const sub = segments[2];

	if (segments.length === 2 && method === "GET") {
		return helpers.json(store.quotasStatus());
	}

	if (segments.length === 3 && sub === "import-codexbar" && method === "GET") {
		return helpers.json(store.codexBarImportStatus());
	}

	if (segments.length === 3 && sub === "import-codexbar" && method === "POST") {
		const body = await helpers.readJsonBody(request);
		if (body.confirm !== true)
			throw helpers.validationError("Confirm quota history import");
		try {
			return helpers.json(store.importCodexBarHistory());
		} catch (error) {
			if (error instanceof CodexBarNotFoundError) {
				throw helpers.validationError(error.message, 404);
			}
			if (error instanceof CodexBarImportError) {
				throw helpers.validationError(error.message, 422);
			}
			throw error;
		}
	}

	if (
		segments.length === 3 &&
		sub === "import-codexbar" &&
		method === "DELETE"
	) {
		return helpers.json(store.clearCodexBarHistory());
	}
	if (segments.length === 3 && sub === "refresh" && method === "POST") {
		const body = await readOptionalJsonBody(request, helpers);
		let providerIds: QuotaProviderId[] | undefined;
		if (body.providerIds !== undefined) {
			if (!Array.isArray(body.providerIds)) {
				throw helpers.validationError("providerIds must be an array", 400);
			}
			providerIds = body.providerIds.map((item) =>
				assertQuotaProviderId(item, helpers),
			);
		}
		const payload = await store.refreshQuotas(providerIds);
		return helpers.json(payload);
	}

	if (segments.length === 3 && sub === "history" && method === "GET") {
		const rawProvider = url.searchParams.get("providerId")?.trim() || undefined;
		const providerId = rawProvider
			? assertQuotaProviderId(rawProvider, helpers)
			: undefined;
		const rawAccountKey = url.searchParams.get("accountKey")?.trim();
		const accountKey = rawAccountKey ? rawAccountKey : undefined;
		const rawWindowId = url.searchParams.get("windowId")?.trim();
		const windowId = rawWindowId ? rawWindowId : undefined;
		const from = helpers.numberParam(url, "from") ?? undefined;
		const until = helpers.numberParam(url, "until") ?? undefined;
		if (from !== undefined && until !== undefined && from > until) {
			throw helpers.validationError("from must be less than or equal to until");
		}
		return helpers.json(
			store.quotaHistory({ providerId, accountKey, windowId, from, until }),
		);
	}

	if (segments.length === 3 && sub === "value" && method === "GET") {
		const rawProvider =
			url.searchParams.get("providerId")?.trim() ||
			url.searchParams.get("provider")?.trim() ||
			undefined;
		const providerId = rawProvider
			? assertQuotaProviderId(rawProvider, helpers)
			: undefined;
		const periodDays = helpers.numberParam(url, "periodDays") ?? undefined;
		const historyDays = helpers.numberParam(url, "historyDays") ?? undefined;
		if (
			periodDays !== undefined &&
			(!Number.isInteger(periodDays) || periodDays < 1)
		) {
			throw helpers.validationError(
				"periodDays must be a positive integer",
				400,
			);
		}
		if (
			historyDays !== undefined &&
			(!Number.isInteger(historyDays) || historyDays < 1)
		) {
			throw helpers.validationError(
				"historyDays must be a positive integer",
				400,
			);
		}
		return helpers.json(
			store.quotaValue({ providerId, periodDays, historyDays }),
		);
	}

	if (
		segments.length === 4 &&
		sub === "value" &&
		segments[3] === "cycles" &&
		method === "GET"
	) {
		const rawProvider =
			url.searchParams.get("provider")?.trim() ||
			url.searchParams.get("providerId")?.trim() ||
			undefined;
		const providerId = rawProvider
			? assertQuotaProviderId(rawProvider, helpers)
			: undefined;
		const accountKey = url.searchParams.get("accountKey")?.trim() || undefined;
		const pool = url.searchParams.get("pool")?.trim() || undefined;
		const windowType = url.searchParams.get("windowType")?.trim() || undefined;
		const model = url.searchParams.get("model")?.trim() || undefined;
		const cleanOnlyRaw = url.searchParams.get("cleanOnly");
		const cleanOnly =
			cleanOnlyRaw === "true" || cleanOnlyRaw === "1" ? true : undefined;
		const historyDays = helpers.numberParam(url, "historyDays") ?? undefined;
		const limit = helpers.numberParam(url, "limit") ?? undefined;
		const offset = helpers.numberParam(url, "offset") ?? undefined;
		if (
			historyDays !== undefined &&
			(!Number.isInteger(historyDays) || historyDays < 1)
		) {
			throw helpers.validationError(
				"historyDays must be a positive integer",
				400,
			);
		}
		if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
			throw helpers.validationError("limit must be a positive integer", 400);
		}
		if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
			throw helpers.validationError(
				"offset must be a non-negative integer",
				400,
			);
		}
		return helpers.json(
			store.quotaValueCycles({
				providerId,
				accountKey,
				pool,
				windowType,
				model,
				cleanOnly,
				historyDays,
				limit,
				offset,
			}),
		);
	}

	if (
		segments.length === 5 &&
		sub === "value" &&
		segments[3] === "cycles" &&
		segments[4] === "sessions" &&
		method === "GET"
	) {
		const rawProvider =
			url.searchParams.get("provider")?.trim() ||
			url.searchParams.get("providerId")?.trim() ||
			undefined;
		const providerId = assertQuotaProviderId(rawProvider, helpers);
		const poolKey = url.searchParams.get("pool")?.trim() || null;
		const startMs = helpers.numberParam(url, "startMs");
		const endMs = helpers.numberParam(url, "endMs");
		if (startMs === null || !Number.isFinite(startMs)) {
			throw helpers.validationError("startMs is required", 400);
		}
		if (endMs === null || !Number.isFinite(endMs)) {
			throw helpers.validationError("endMs is required", 400);
		}
		if (startMs > endMs) {
			throw helpers.validationError(
				"startMs must be less than or equal to endMs",
				400,
			);
		}
		const model = url.searchParams.get("model")?.trim() || null;
		return helpers.json(
			store.quotaValueCycleSessions({
				providerId,
				poolKey,
				startMs,
				endMs,
				model,
			}),
		);
	}

	if (segments.length === 3 && sub === "config" && method === "GET") {
		return helpers.json({ configs: store.quotasConfigs() });
	}

	if (segments.length === 3 && sub === "config" && method === "POST") {
		const body = await helpers.readJsonBody(request);
		const providerId = assertQuotaProviderId(body.providerId, helpers);
		const patch: QuotaProviderSettingEntry = {};

		if (body.enabled !== undefined) {
			if (typeof body.enabled !== "boolean") {
				throw helpers.validationError("enabled must be a boolean", 400);
			}
			patch.enabled = body.enabled;
		}
		if (body.region !== undefined) {
			if (body.region !== null && typeof body.region !== "string") {
				throw helpers.validationError("region must be a string or null", 400);
			}
			patch.region = body.region ?? "";
		}
		if (body.apiKey !== undefined) {
			if (body.apiKey !== null && typeof body.apiKey !== "string") {
				throw helpers.validationError("apiKey must be a string or null", 400);
			}
			patch.apiKey = body.apiKey;
		}
		if (body.monthlyPriceUsd !== undefined) {
			if (
				body.monthlyPriceUsd !== null &&
				(typeof body.monthlyPriceUsd !== "number" ||
					!Number.isFinite(body.monthlyPriceUsd) ||
					body.monthlyPriceUsd < 0)
			) {
				throw helpers.validationError(
					"monthlyPriceUsd must be a non-negative number or null",
					400,
				);
			}
			patch.monthlyPriceUsd = body.monthlyPriceUsd;
		}

		const updated = store.updateQuotaConfig(providerId, patch);
		return helpers.json(updated);
	}

	return null;
}
