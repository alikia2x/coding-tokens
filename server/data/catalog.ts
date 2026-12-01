import { existsSync } from "node:fs";
import type { HarnessName, UsageRecord } from "@shared/types";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../../src/providers/types";
import { cleanUserMessage } from "../../src/transcripts/shared";
import type { TranscriptSession } from "../../src/types";
import { sessionKey, timestampBounds } from "./totals";

export type SessionSource =
	| { kind: "file"; path: string }
	| { kind: "opencode"; path: string };

export interface SessionMeta {
	key: string;
	harness: HarnessName;
	sessionId: string;
	title: string;
	cwd: string | null;
	startedAt: number | null;
	isSubagent: boolean;
	isReview: boolean;
	hasTranscript: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	source: SessionSource | null;
}

export interface SessionCatalog {
	entries: Map<string, SessionMeta>;
	warnings: string[];
}

export interface BuildCatalogOptions extends CatalogMetadataOptions {}

export interface BatchCatalogInput {
	harness: HarnessName;
	records: readonly UsageRecord[];
	discovered?: readonly SessionDiscoveryItem[];
	sessions?: readonly TranscriptSession[];
	metadata?: CatalogMetadataResult;
	titleOverrides?: ReadonlyMap<string, string>;
	sourceFiles?: ReadonlyMap<string, string>;
}

export function cleanSessionTitle(
	value: string | null | undefined,
	harness?: HarnessName,
): string {
	let text = (value ?? "").trim();
	const provider = harness ? defaultHarnessRegistry.get(harness) : undefined;
	if (harness && provider?.capabilities?.cleanTitleWithUserMessage) {
		text = cleanUserMessage(harness, text).trim();
		if (!text) return "Untitled session";
	}
	// Strip any truncated unclosed harness context block from title snippets.
	text = text
		.replace(
			/<(?:t3_context|t3_code_instructions|system-reminder|environment_context|runtime_info|pull_request_linking|skills_instructions)\b[^>]*>[\s\S]*$/iu,
			"",
		)
		.replaceAll(/\s+/gu, " ")
		.trim();
	const requestMarker = "## My request:";
	const requestIndex = text.indexOf(requestMarker);
	if (requestIndex >= 0) {
		text = text.slice(requestIndex + requestMarker.length).trim();
	}
	text = text
		.replace(/^#+\s*/u, "")
		.replace(/^["'`]+|["'`]+$/gu, "")
		.trim();
	if (!text) return "Untitled session";
	const characters = Array.from(text);
	if (characters.length <= 160) return text;
	return `${characters.slice(0, 159).join("").trimEnd()}…`;
}

function subagentFallbackTitle(
	harness: HarnessName,
	role?: string | null,
	type?: string | null,
	isReview?: boolean,
): string {
	const provider = defaultHarnessRegistry.get(harness);
	if (provider?.formatSubagentTitle) {
		return provider.formatSubagentTitle({
			subagentRole: role,
			subagentType: type,
			isReview,
		});
	}
	if (role) return `Subagent: ${role}`;
	if (type && type !== "subagent") return `Subagent: ${type}`;
	return "Subagent";
}

function entryFrom(
	harness: HarnessName,
	sessionId: string,
	values: {
		title?: string | null;
		cwd?: string | null;
		startedAt?: number | null;
		isSubagent?: boolean;
		isReview?: boolean;
		parentSessionId?: string | null;
		subagentRole?: string | null;
		subagentType?: string | null;
		source?: SessionSource | null;
	},
): SessionMeta {
	const source = values.source ?? null;
	const isSubagent = values.isSubagent ?? false;
	const isReview = values.isReview ?? false;
	const subagentRole = values.subagentRole ?? null;
	const subagentType = values.subagentType ?? null;
	let title = cleanSessionTitle(values.title, harness);
	if (title === "Untitled session" && isSubagent) {
		title = cleanSessionTitle(
			subagentFallbackTitle(harness, subagentRole, subagentType, isReview),
			harness,
		);
	}
	return {
		key: `${harness}:${sessionId}`,
		harness,
		sessionId,
		title,
		cwd: values.cwd ?? null,
		startedAt: values.startedAt ?? null,
		isSubagent,
		isReview,
		hasTranscript: source
			? source.kind === "opencode" || existsSync(source.path)
			: false,
		parentSessionId: values.parentSessionId ?? null,
		subagentRole,
		subagentType,
		source,
	};
}

function mergeEntry(
	entries: Map<string, SessionMeta>,
	candidate: SessionMeta,
): void {
	const current = entries.get(candidate.key);
	if (!current) {
		entries.set(candidate.key, candidate);
		return;
	}
	if (
		candidate.title !== "Untitled session" &&
		current.title === "Untitled session"
	) {
		current.title = candidate.title;
	}
	current.cwd ??= candidate.cwd;
	if (candidate.startedAt !== null && candidate.startedAt !== undefined) {
		current.startedAt =
			current.startedAt === null || current.startedAt === undefined
				? candidate.startedAt
				: Math.min(current.startedAt, candidate.startedAt);
	}
	current.isSubagent ||= candidate.isSubagent;
	current.isReview ||= candidate.isReview;
	current.hasTranscript ||= candidate.hasTranscript;
	current.parentSessionId ??= candidate.parentSessionId ?? null;
	current.subagentRole ??= candidate.subagentRole ?? null;
	current.subagentType ??= candidate.subagentType ?? null;
	current.source ??= candidate.source;
}

function applyMetadataEntries(
	entries: Map<string, SessionMeta>,
	harness: HarnessName,
	metadataEntries: readonly CatalogMetadataEntry[],
): void {
	for (const item of metadataEntries) {
		mergeEntry(
			entries,
			entryFrom(harness, item.sessionId, {
				title: item.title,
				cwd: item.cwd,
				startedAt: item.startedAt,
				isSubagent: item.isSubagent,
				isReview: item.isReview,
				parentSessionId: item.parentSessionId,
				subagentRole: item.subagentRole,
				subagentType: item.subagentType,
				source: item.source,
			}),
		);
	}
}

function mergeRecordsIntoCatalog(
	entries: Map<string, SessionMeta>,
	records: readonly UsageRecord[],
	targetHarnesses?: ReadonlySet<HarnessName>,
	targetSessionIds?: ReadonlySet<string>,
): void {
	const grouped = new Map<string, UsageRecord[]>();
	for (const record of records) {
		if (targetHarnesses && !targetHarnesses.has(record.harness)) continue;
		if (targetSessionIds && !targetSessionIds.has(record.sessionId)) continue;
		const key = sessionKey(record);
		const list = grouped.get(key) ?? [];
		list.push(record);
		grouped.set(key, list);
	}

	for (const [key, sessionRecords] of grouped) {
		const current = entries.get(key);
		const first =
			sessionRecords.find((record) => record.cwd) ?? sessionRecords[0];
		const earliest = timestampBounds(sessionRecords)?.min ?? null;
		const isSubagent = sessionRecords.some((record) => record.isSubagent);
		const isReview = sessionRecords.some((record) => record.isReview);
		const parentSessionId =
			sessionRecords.find((record) => record.parentSessionId)
				?.parentSessionId ?? null;
		const subagentRole =
			sessionRecords.find((record) => record.subagentRole)?.subagentRole ??
			null;
		const subagentType =
			sessionRecords.find((record) => record.subagentType)?.subagentType ??
			null;
		if (current) {
			current.cwd ??= first?.cwd ?? null;
			if (earliest !== null) {
				current.startedAt =
					current.startedAt === null || current.startedAt === undefined
						? earliest
						: Math.min(current.startedAt, earliest);
			}
			current.isSubagent ||= isSubagent;
			current.isReview ||= isReview;
			current.parentSessionId ??= parentSessionId;
			current.subagentRole ??= subagentRole;
			current.subagentType ??= subagentType;
			if (current.title === "Untitled session" && current.isSubagent) {
				current.title = cleanSessionTitle(
					subagentFallbackTitle(
						current.harness,
						current.subagentRole,
						current.subagentType,
						current.isReview,
					),
					current.harness,
				);
			}
			continue;
		}
		if (!first) continue;
		mergeEntry(
			entries,
			entryFrom(first.harness, first.sessionId, {
				title: null,
				cwd: first.cwd,
				startedAt: earliest,
				isSubagent,
				isReview,
				parentSessionId,
				subagentRole,
				subagentType,
			}),
		);
	}
}

function applyTitleOverrides(
	entries: Map<string, SessionMeta>,
	harness: HarnessName,
	overrides?: ReadonlyMap<string, string>,
): void {
	if (!overrides) return;
	for (const [sessionId, title] of overrides) {
		const entry = entries.get(`${harness}:${sessionId}`);
		if (!entry) continue;
		const cleaned = cleanSessionTitle(title, harness);
		if (cleaned !== "Untitled session") {
			entry.title = cleaned;
		}
	}
}

/**
 * Builds a `SessionCatalog` synchronously by asking each targeted `HarnessProvider`
 * for its `readCatalogMetadata` and merging usage-record attributes.
 */
export function buildSessionCatalog(
	records: readonly UsageRecord[],
	targetHarnesses?: ReadonlySet<HarnessName>,
	options?: BuildCatalogOptions,
): SessionCatalog {
	const entries = new Map<string, SessionMeta>();
	const warnings: string[] = [];
	const overridesByHarness: Array<{
		harness: HarnessName;
		overrides: ReadonlyMap<string, string>;
	}> = [];

	for (const provider of defaultHarnessRegistry.getAll()) {
		const harness = provider.metadata.id;
		if (targetHarnesses && !targetHarnesses.has(harness)) continue;
		if (!provider.readCatalogMetadata) continue;
		const result = provider.readCatalogMetadata(
			defaultPlatformPathService,
			options,
		);
		warnings.push(...result.warnings);
		applyMetadataEntries(entries, harness, result.entries);
		if (result.titleOverrides && result.titleOverrides.size > 0) {
			overridesByHarness.push({
				harness,
				overrides: result.titleOverrides,
			});
		}
	}

	mergeRecordsIntoCatalog(
		entries,
		records,
		targetHarnesses,
		options?.targetSessionIds,
	);

	for (const { harness, overrides } of overridesByHarness) {
		applyTitleOverrides(entries, harness, overrides);
	}

	return { entries, warnings };
}

/**
 * Fast in-memory catalog builder for batch / worker pipelines that already hold
 * parsed discovery items, sessions, and usage records without re-scanning disk.
 */
export function buildCatalogFromBatch(
	input: BatchCatalogInput,
): SessionCatalog {
	const entries = new Map<string, SessionMeta>();
	const warnings: string[] = [...(input.metadata?.warnings ?? [])];

	if (input.metadata) {
		applyMetadataEntries(entries, input.harness, input.metadata.entries);
	}

	if (input.discovered) {
		for (const item of input.discovered) {
			mergeEntry(
				entries,
				entryFrom(input.harness, item.sessionId, {
					title: item.title,
					cwd: item.cwd,
					startedAt: item.startedAt,
					isSubagent: item.isSubagent,
					isReview: item.isReview,
					parentSessionId: item.parentSessionId,
					subagentRole: item.subagentRole,
					subagentType: item.subagentType,
					source:
						item.sourceKind === "opencode"
							? { kind: "opencode", path: item.filePath }
							: { kind: "file", path: item.filePath },
				}),
			);
		}
	}

	if (input.sessions) {
		for (const session of input.sessions) {
			const sourcePath = input.sourceFiles?.get(session.sessionId);
			mergeEntry(
				entries,
				entryFrom(input.harness, session.sessionId, {
					title: session.title,
					cwd: session.cwd,
					startedAt: session.startedAt,
					isSubagent: session.isSubagent,
					isReview: session.isReview,
					parentSessionId: session.parentSessionId,
					subagentRole: session.subagentRole,
					subagentType: session.subagentType,
					source: sourcePath
						? input.harness === "opencode"
							? { kind: "opencode", path: sourcePath }
							: { kind: "file", path: sourcePath }
						: null,
				}),
			);
		}
	}

	mergeRecordsIntoCatalog(entries, input.records, new Set([input.harness]));
	applyTitleOverrides(entries, input.harness, input.metadata?.titleOverrides);
	applyTitleOverrides(entries, input.harness, input.titleOverrides);

	return { entries, warnings };
}

export function codexFallbackSource(sessionId: string): SessionSource | null {
	const provider = defaultHarnessRegistry.get("codex");
	const files =
		provider?.resolveSessionFiles?.(defaultPlatformPathService, sessionId) ??
		[];
	const latest = files.at(-1);
	return latest ? { kind: "file", path: latest } : null;
}
