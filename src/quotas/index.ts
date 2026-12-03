export {
	buildQuotaSnapshot,
	decodeHtmlEntities,
	decodeJwtClaims,
	findLatestJetBrainsQuotaXml,
	parseDotEnv,
	parseGhHostsYaml,
	parseSimpleToml,
	readFirstExistingJsonc,
	readFirstMatchingJson,
	readJsoncFileIfExists,
	readVscdbItemValues,
	stripJsoncComments,
} from "./credentials";
export {
	classificationToFetchStatus,
	classifyHttpStatus,
	DEFAULT_HTTP_TIMEOUT_MS,
	parseRetryAfterMs,
	redactSecrets,
	requestQuotaBytes,
	requestQuotaJson,
} from "./http";
export {
	decodeGoKeyringPassword,
	decodeSecurityPassword,
	defaultExecFn,
	type KeychainEntry,
	parseSecurityAttributes,
	readInternetPasswordEntry,
	readKeychainEntry,
	readKeychainPassword,
} from "./keychain";
export {
	buildQuotaWindow,
	clampPercent,
	computePaceExpectedPercent,
	formatResetCountdown,
} from "./pace";
export { QUOTA_PROVIDER_CATALOG } from "./providers/helpers";
export {
	BUILTIN_QUOTA_ADAPTERS,
	DefaultQuotaRegistry,
	defaultQuotaRegistry,
	probeAllQuotas,
} from "./registry";
export {
	normalizeDurationMs,
	normalizeDurationSeconds,
	normalizeResetTime,
} from "./reset-time";
export type {
	ExecFn,
	ExecOptions,
	ExecResult,
	FetchFn,
	QuotaProbeContext,
	QuotaProbeOptions,
	QuotaProviderAdapter,
} from "./types";
