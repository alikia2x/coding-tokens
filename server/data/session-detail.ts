import { existsSync, statSync } from "node:fs";
import type {
	DetailItem,
	GenerationMetrics,
	HarnessName,
	LinkedSessionSummary,
	SessionDetailLevel,
	SessionDetailPayload,
	SessionStats,
	TurnSummary,
	UsageRecord,
	UsageTotals,
} from "@shared/types";
import { HARNESS_LABELS } from "@shared/types";
import {
	computeSessionGenerationMetrics,
	turnForRecord,
} from "../../src/metrics/generation";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import {
	normalizeToolOperations,
	pairToolItems,
	type ToolNormalizeContext,
	type ToolResultLike,
	unwrapToolOutput,
} from "../../src/tools/normalize";
import {
	readTranscriptSources,
	selectItemsForDetail,
	type TranscriptItem,
	type TranscriptSession,
} from "../../src/transcripts";
import { projectNameFor, store } from "./store";
import {
	appendAll,
	emptyTotals,
	mergeTotals,
	roundTotals,
	summarizeSessionRecords,
	timestampBounds,
} from "./totals";

const MAX_MESSAGE = 100_000;
const MAX_TOOL_INPUT = 16_000;
const MAX_TOOL_OUTPUT = 16_000;

interface DetailLimits {
	message: number;
	input: number;
	output: number;
}

function limitsForLevel(level: SessionDetailLevel): DetailLimits {
	switch (level) {
		case "agent_full":
			return {
				message: MAX_MESSAGE,
				input: MAX_TOOL_INPUT,
				output: MAX_TOOL_OUTPUT,
			};
		case "agent":
			return { message: 50_000, input: 8_000, output: 4_000 };
		default:
			return { message: 50_000, input: 0, output: 0 };
	}
}

function limit(
	value: string | null | undefined,
	max: number,
): {
	text: string | null;
	truncated: boolean;
} {
	if (value === null || value === undefined || value === "") {
		return { text: null, truncated: false };
	}
	if (value.length <= max) return { text: value, truncated: false };
	return {
		text: `${value.slice(0, max)}\n\n[truncated ${value.length - max} characters]`,
		truncated: true,
	};
}

function payloadText(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

function pairedResultsByCall(
	items: readonly TranscriptItem[],
): Map<TranscriptItem, ToolResultLike> {
	const map = new Map<TranscriptItem, ToolResultLike>();
	for (const pair of pairToolItems(items)) {
		if (pair.call.kind !== "tool_call" || !pair.results.length) continue;
		const last = pair.results.at(-1);
		if (pair.results.length === 1 && last) {
			map.set(pair.call, last);
			continue;
		}
		const combinedText = pair.results
			.map((entry) => unwrapToolOutput(entry.output, entry.text))
			.filter((entry): entry is string => Boolean(entry))
			.join("\n");
		const errorResult = pair.results.find(
			(entry) => entry.status && /error|fail|cancel/iu.test(entry.status),
		);
		map.set(pair.call, {
			output: last?.output,
			text: combinedText || last?.text,
			status: errorResult?.status ?? last?.status,
		});
	}
	return map;
}

function detailItem(
	item: TranscriptItem,
	level: SessionDetailLevel,
	pairedResult?: ToolResultLike,
	durationMs?: number | null,
	normalizeContext?: ToolNormalizeContext,
): DetailItem {
	const limits = limitsForLevel(level);
	const unwrappedOutput =
		item.kind === "tool_result"
			? unwrapToolOutput(item.output, item.text)
			: payloadText(item.output);

	const text = limit(item.text ?? unwrappedOutput, limits.message);
	const input =
		limits.input > 0
			? limit(payloadText(item.input), limits.input)
			: { text: null, truncated: false };
	const output =
		limits.output > 0
			? limit(unwrappedOutput ?? item.text ?? null, limits.output)
			: { text: null, truncated: false };

	let operations: DetailItem["operations"];
	if (item.kind === "tool_call") {
		operations = normalizeToolOperations(item, pairedResult, normalizeContext);
	} else if (item.kind === "tool_result" && item.name && !item.toolCallId) {
		operations = normalizeToolOperations(
			{ name: item.name, category: item.category, status: item.status },
			item,
			normalizeContext,
		);
	}

	return {
		id: item.id,
		order: item.order,
		turnId: item.turnId,
		role: item.role,
		kind: item.kind,
		phase: item.phase,
		text: text.text,
		name: item.name ?? null,
		inputText: input.text,
		outputText: output.text,
		toolCallId: item.toolCallId ?? null,
		category: item.category ?? null,
		status: item.status ?? null,
		operations,
		timestamp: item.timestamp,
		durationMs: durationMs ?? null,
		truncated: text.truncated || input.truncated || output.truncated,
	};
}

function buildTurns(
	session: TranscriptSession,
	records: UsageRecord[],
): TurnSummary[] {
	const knownTurns = new Set<string>();
	const users: TranscriptItem[] = [];
	const order = new Map<string, number>();
	const itemsByTurn = new Map<string, TranscriptItem[]>();
	for (const item of session.items) {
		knownTurns.add(item.turnId);
		if (item.role === "user" && item.kind === "message") {
			users.push(item);
		}
		if (!order.has(item.turnId)) order.set(item.turnId, item.order);
		const list = itemsByTurn.get(item.turnId) ?? [];
		list.push(item);
		itemsByTurn.set(item.turnId, list);
	}
	const grouped = new Map<string, UsageRecord[]>();
	for (const record of records) {
		const turnId = turnForRecord(record, users, knownTurns);
		const list = grouped.get(turnId) ?? [];
		list.push(record);
		grouped.set(turnId, list);
	}
	const turnIds = [...new Set([...order.keys(), ...grouped.keys()])].sort(
		(left, right) => (order.get(left) ?? 1e9) - (order.get(right) ?? 1e9),
	);
	return turnIds.map((turnId, index) => {
		const turnRecords = grouped.get(turnId) ?? [];
		const items = itemsByTurn.get(turnId) ?? [];
		const recordBounds = timestampBounds(turnRecords);
		const itemBounds = timestampBounds(items);
		const startedAt =
			recordBounds && itemBounds
				? Math.min(recordBounds.min, itemBounds.min)
				: (recordBounds?.min ?? itemBounds?.min ?? null);
		const endedAt =
			recordBounds && itemBounds
				? Math.max(recordBounds.max, itemBounds.max)
				: (recordBounds?.max ?? itemBounds?.max ?? null);
		return {
			id: turnId,
			index,
			startedAt,
			endedAt,
			requests: turnRecords.length,
			totals: summarizeSessionRecords(turnRecords),
			models: [...new Set(turnRecords.map((record) => record.model))],
		};
	});
}

function emptyStats(): SessionStats {
	return {
		turns: 0,
		toolCalls: 0,
		commandCalls: 0,
		readCalls: 0,
		writeCalls: 0,
		otherCalls: 0,
		models: [],
	};
}

function sessionStats(
	session: TranscriptSession,
	records: UsageRecord[],
	turns: TurnSummary[],
	metrics?: GenerationMetrics,
): SessionStats {
	const calls = session.items.filter((item) => item.kind === "tool_call");
	const byModel = new Map<string, UsageRecord[]>();
	for (const record of records) {
		const list = byModel.get(record.model) ?? [];
		list.push(record);
		byModel.set(record.model, list);
	}
	return {
		turns: turns.length,
		toolCalls: calls.length,
		commandCalls: calls.filter((item) => item.category === "command").length,
		readCalls: calls.filter((item) => item.category === "read").length,
		writeCalls: calls.filter((item) => item.category === "write").length,
		otherCalls: calls.filter((item) => item.category === "other").length,
		models: [...byModel.entries()]
			.map(([model, modelRecords]) => ({
				model,
				totals: summarizeSessionRecords(modelRecords),
			}))
			.sort((left, right) => right.totals.costUsd - left.totals.costUsd),
		metrics,
	};
}

function computeFamilyTotals(
	summaryTotals: UsageTotals,
	childSessions: readonly LinkedSessionSummary[],
): { subagentTotals?: UsageTotals; combinedTotals?: UsageTotals } {
	if (!childSessions.length) return {};
	const sub = emptyTotals();
	for (const child of childSessions) {
		mergeTotals(sub, child.totals);
	}
	const subagentTotals = roundTotals(sub);
	const combined = emptyTotals();
	mergeTotals(combined, summaryTotals);
	mergeTotals(combined, subagentTotals);
	const combinedTotals = roundTotals(combined);
	return { subagentTotals, combinedTotals };
}

function resolveCatalogSessionForSubagent(
	sid: string,
	parentHarness: HarnessName,
	childById: ReadonlyMap<string, LinkedSessionSummary>,
): {
	sessionId: string;
	harness: HarnessName;
	title: string;
	subagentRole?: string | null;
	subagentType?: string | null;
	fromChild: boolean;
} | null {
	const childMatch = childById.get(sid) ?? childById.get(`agent-${sid}`);
	if (childMatch) {
		return {
			sessionId: childMatch.sessionId,
			harness: childMatch.harness,
			title: childMatch.title,
			subagentRole: childMatch.subagentRole,
			subagentType: childMatch.subagentType,
			fromChild: true,
		};
	}

	const entry =
		store.sessionEntry(`${parentHarness}:${sid}`) ??
		store.sessionEntry(`${parentHarness}:agent-${sid}`);
	if (entry) {
		const summary = store.summarize(entry.meta, entry.records, {
			from: null,
			until: null,
		});
		return {
			sessionId: summary.sessionId,
			harness: summary.harness,
			title: summary.title,
			subagentRole: summary.subagentRole,
			subagentType: summary.subagentType,
			fromChild: false,
		};
	}

	for (const meta of store.catalogEntries().values()) {
		if (meta.sessionId === sid || meta.sessionId === `agent-${sid}`) {
			const summary = store.summarize(
				meta,
				store.sessionEntry(meta.key)?.records ?? [],
				{ from: null, until: null },
			);
			return {
				sessionId: summary.sessionId,
				harness: summary.harness,
				title: summary.title,
				subagentRole: summary.subagentRole,
				subagentType: summary.subagentType,
				fromChild: false,
			};
		}
	}

	return null;
}

function isSubagentSpawnOp(
	op: NonNullable<DetailItem["operations"]>[number],
): boolean {
	const name = op.rawName.toLowerCase();
	if (
		name === "define_subagent" ||
		name === "manage_subagents" ||
		name === "list_agents" ||
		name === "send_message" ||
		name === "send_input" ||
		name === "wait_agent" ||
		name === "close_agent" ||
		name === "resume_agent" ||
		name === "interrupt_agent" ||
		name === "followup_task" ||
		name === "agent_output"
	) {
		return false;
	}
	if (name === "swarm") {
		return !op.subagent?.type || op.subagent.type === "swarm:add";
	}
	return true;
}

function linkSubagentOperations(
	items: DetailItem[],
	childSessions: readonly LinkedSessionSummary[],
	parentHarness: HarnessName,
): void {
	const childById = new Map<string, LinkedSessionSummary>();
	for (const child of childSessions) {
		childById.set(child.sessionId, child);
	}
	const claimedChildIds = new Set<string>();

	// Pass 1: link subagent tool calls that already extracted an explicit sessionId.
	for (const item of items) {
		if (!item.operations?.length) continue;
		for (const op of item.operations) {
			if (op.detailKind !== "subagent" && op.verb !== "subagent") continue;
			const sid = op.subagent?.sessionId;
			if (!sid) continue;
			const matched = resolveCatalogSessionForSubagent(
				sid,
				parentHarness,
				childById,
			);
			if (!matched) continue;
			if (matched.fromChild) claimedChildIds.add(matched.sessionId);
			const cleanTitle =
				matched.title && matched.title !== "Untitled session"
					? matched.title
					: op.subagent?.title;
			const role = op.subagent?.role ?? matched.subagentRole ?? undefined;
			const type = op.subagent?.type ?? matched.subagentType ?? undefined;
			op.subagent = {
				...op.subagent,
				sessionId: matched.sessionId,
				harness: matched.harness,
				...(cleanTitle ? { title: cleanTitle } : {}),
				...(role ? { role } : {}),
				...(type ? { type } : {}),
			};
		}
	}

	// Pass 2: match unlinked spawn calls against remaining childSessions by role/type and closest timestamp.
	if (!childSessions.length) return;
	for (const item of items) {
		if (!item.operations?.length) continue;
		for (const op of item.operations) {
			if (op.detailKind !== "subagent" && op.verb !== "subagent") continue;
			if (op.subagent?.sessionId) continue;
			if (!isSubagentSpawnOp(op)) continue;

			const opRole = op.subagent?.role?.trim().toLowerCase() ?? null;
			const opType = op.subagent?.type?.trim().toLowerCase() ?? null;
			const opBaseType = opType?.startsWith("swarm:") ? "swarm" : opType;

			let bestChild: LinkedSessionSummary | null = null;
			let bestScore = -1;
			let bestDist = Number.POSITIVE_INFINITY;

			for (const child of childSessions) {
				if (claimedChildIds.has(child.sessionId)) continue;
				const childRole = child.subagentRole?.trim().toLowerCase() ?? null;
				const childType = child.subagentType?.trim().toLowerCase() ?? null;
				if (
					opRole &&
					childRole &&
					opRole !== childRole &&
					opRole !== childType
				) {
					continue;
				}
				let score = 0;
				if (opRole && childRole && opRole === childRole) score += 4;
				if (opBaseType && childType && opBaseType === childType) score += 2;
				if (opBaseType && childRole && opBaseType === childRole) score += 2;
				if (opRole && childType && opRole === childType) score += 1;

				const childTs = child.startedAt ?? child.lastActivityAt;
				const dist =
					item.timestamp !== null && childTs !== null
						? Math.abs(childTs - item.timestamp)
						: Number.MAX_SAFE_INTEGER;

				if (score > bestScore || (score === bestScore && dist < bestDist)) {
					bestScore = score;
					bestDist = dist;
					bestChild = child;
				}
			}

			if (!bestChild) continue;
			claimedChildIds.add(bestChild.sessionId);
			const cleanTitle =
				bestChild.title && bestChild.title !== "Untitled session"
					? bestChild.title
					: op.subagent?.title;
			const role = op.subagent?.role ?? bestChild.subagentRole ?? undefined;
			const type = op.subagent?.type ?? bestChild.subagentType ?? undefined;
			op.subagent = {
				...(op.subagent ?? {}),
				sessionId: bestChild.sessionId,
				harness: bestChild.harness,
				...(cleanTitle ? { title: cleanTitle } : {}),
				...(role ? { role } : {}),
				...(type ? { type } : {}),
			};
		}
	}
}

function emptyPayload(
	key: string,
	level: SessionDetailLevel,
	warnings: string[],
): SessionDetailPayload {
	const entry = store.sessionEntry(key);
	const records = entry?.records ?? [];
	const summary = entry
		? store.summarize(entry.meta, records, { from: null, until: null })
		: {
				key,
				harness: (key.split(":")[0] ?? "codex") as HarnessName,
				sessionId: key.split(":").slice(1).join(":"),
				title: "Session not found",
				cwd: null,
				projectName: "Unknown project",
				models: [],
				startedAt: null,
				lastActivityAt: null,
				durationMs: null,
				totals: summarizeSessionRecords([]),
				isSubagent: false,
				isReview: false,
				hasTranscript: false,
			};
	const family = entry ? store.sessionFamily(entry.meta) : null;
	const familyTotals = family
		? computeFamilyTotals(summary.totals, family.childSessions)
		: {};
	return {
		summary,
		stats: emptyStats(),
		level,
		items: [],
		turns: [],
		totalItems: 0,
		truncated: false,
		warnings,
		...(family?.parentSession ? { parentSession: family.parentSession } : {}),
		...(family?.childSessions.length
			? { childSessions: family.childSessions }
			: {}),
		...familyTotals,
	};
}

export interface SessionTranscript {
	meta: NonNullable<ReturnType<typeof store.sessionEntry>>["meta"];
	records: UsageRecord[];
	session: TranscriptSession;
	warnings: string[];
}

export type SessionTranscriptResult =
	| { ok: true; value: SessionTranscript }
	| { ok: false; warnings: string[] };

export async function loadSessionTranscript(
	key: string,
): Promise<SessionTranscriptResult> {
	await store.ensureHydrated();
	const entry = store.sessionEntry(key);
	if (!entry) return { ok: false, warnings: ["Session not found"] };
	const meta = store.ensureSessionSource(entry);

	// Try HarnessProvider from registry first.
	// When meta.source points to a concrete file for a single-session-per-file provider,
	// pass targetFiles to readTranscripts to avoid redundant full directory scans.
	const provider = defaultHarnessRegistry.get(meta.harness);
	if (
		provider?.readTranscripts &&
		meta.source?.kind === "file" &&
		meta.harness !== "opencode"
	) {
		try {
			const targetFiles = new Set<string>();
			if (provider.resolveSessionFiles) {
				for (const filePath of provider.resolveSessionFiles(
					defaultPlatformPathService,
					meta.sessionId,
				)) {
					targetFiles.add(filePath);
				}
			}
			if (existsSync(meta.source.path) && statSync(meta.source.path).isFile()) {
				targetFiles.add(meta.source.path);
			}
			if (targetFiles.size > 0) {
				const batch = await provider.readTranscripts(
					defaultPlatformPathService,
					targetFiles,
				);
				const session = batch.sessions.find(
					(candidate) => candidate.sessionId === meta.sessionId,
				);
				if (session) {
					session.usageRecords = entry.records;
					return {
						ok: true,
						value: { meta, records: entry.records, session, warnings: [] },
					};
				}
			}
		} catch {}
	}

	if (provider) {
		try {
			const session = await provider.readTranscript(
				defaultPlatformPathService,
				meta.sessionId,
			);
			if (session) {
				session.usageRecords = entry.records;
				return {
					ok: true,
					value: { meta, records: entry.records, session, warnings: [] },
				};
			}
		} catch {}
	}

	// Resolve all transcript files for providers that split a session across
	// multiple files (e.g. Codex rollout segments).
	const paths = new Set<string>();
	if (provider?.resolveSessionFiles) {
		for (const filePath of provider.resolveSessionFiles(
			defaultPlatformPathService,
			meta.sessionId,
		)) {
			paths.add(filePath);
		}
	}
	if (meta.source) paths.add(meta.source.path);
	const harnessLabel =
		provider?.metadata.displayName ??
		HARNESS_LABELS[meta.harness] ??
		meta.harness;
	if (!paths.size)
		return {
			ok: false,
			warnings: [`${harnessLabel}: no transcript file was found`],
		};
	const results = readTranscriptSources([meta.harness], {
		[meta.harness]: paths,
	});
	const result = results[0];
	const warnings = [...(result?.warnings ?? [])];
	const session = result?.sessions.find(
		(candidate) => candidate.sessionId === meta.sessionId,
	);
	if (!session) {
		return {
			ok: false,
			warnings: [...warnings, `${harnessLabel}: transcript could not be read`],
		};
	}
	session.usageRecords = entry.records;
	return {
		ok: true,
		value: { meta, records: entry.records, session, warnings },
	};
}

export async function loadSessionTranscriptsBatch(
	keys: readonly string[],
	options: {
		signal?: AbortSignal;
		onProgress?: (loaded: number, total: number, title?: string) => void;
	} = {},
): Promise<Map<string, SessionTranscriptResult>> {
	await store.ensureHydrated();
	const results = new Map<string, SessionTranscriptResult>();
	const byHarness = new Map<
		HarnessName,
		Array<{
			key: string;
			entry: NonNullable<ReturnType<typeof store.sessionEntry>>;
			meta: NonNullable<ReturnType<typeof store.sessionEntry>>["meta"];
		}>
	>();

	for (const key of keys) {
		const entry = store.sessionEntry(key);
		if (!entry) {
			results.set(key, { ok: false, warnings: ["Session not found"] });
			continue;
		}
		const meta = store.ensureSessionSource(entry);
		const group = byHarness.get(meta.harness) ?? [];
		group.push({ key, entry, meta });
		byHarness.set(meta.harness, group);
	}

	let completed = results.size;
	const total = keys.length;

	for (const [harness, items] of byHarness) {
		if (options.signal?.aborted) {
			throw new DOMException("Export cancelled", "AbortError");
		}
		const provider = defaultHarnessRegistry.get(harness);
		const targetFiles = new Set<string>();
		const sessionIds = new Set(items.map((item) => item.meta.sessionId));
		if (provider?.resolveSessionFilesBatch && sessionIds.size) {
			const batched = provider.resolveSessionFilesBatch(
				defaultPlatformPathService,
				sessionIds,
			);
			for (const files of batched.values()) {
				for (const filePath of files) targetFiles.add(filePath);
			}
		}
		for (const item of items) {
			if (
				!provider?.resolveSessionFilesBatch &&
				provider?.resolveSessionFiles
			) {
				for (const filePath of provider.resolveSessionFiles(
					defaultPlatformPathService,
					item.meta.sessionId,
				)) {
					targetFiles.add(filePath);
				}
			}
			if (item.meta.source) {
				targetFiles.add(item.meta.source.path);
			}
		}

		const bySessionId = new Map<string, TranscriptSession>();
		const harnessWarnings: string[] = [];

		if (provider?.readTranscripts) {
			try {
				const batch = await provider.readTranscripts(
					defaultPlatformPathService,
					targetFiles.size ? targetFiles : undefined,
				);
				appendAll(harnessWarnings, batch.warnings);
				for (const sess of batch.sessions) {
					bySessionId.set(sess.sessionId, sess);
				}
			} catch {}
		} else if (targetFiles.size) {
			const res = readTranscriptSources([harness], {
				[harness]: targetFiles,
			})[0];
			if (res) {
				appendAll(harnessWarnings, res.warnings);
				for (const sess of res.sessions) {
					bySessionId.set(sess.sessionId, sess);
				}
			}
		}

		for (const item of items) {
			if (options.signal?.aborted) {
				throw new DOMException("Export cancelled", "AbortError");
			}
			let session = bySessionId.get(item.meta.sessionId);
			if (!session && provider) {
				try {
					session =
						(await provider.readTranscript(
							defaultPlatformPathService,
							item.meta.sessionId,
						)) ?? undefined;
				} catch {}
			}
			if (session) {
				session.usageRecords = item.entry.records;
				results.set(item.key, {
					ok: true,
					value: {
						meta: item.meta,
						records: item.entry.records,
						session,
						warnings: [],
					},
				});
			} else {
				const harnessLabel =
					provider?.metadata.displayName ?? HARNESS_LABELS[harness] ?? harness;
				results.set(item.key, {
					ok: false,
					warnings: [
						...harnessWarnings,
						`${harnessLabel}: transcript could not be read`,
					],
				});
			}
			completed += 1;
			options.onProgress?.(completed, total, item.meta.title);
		}
		await new Promise((resolve) => setTimeout(resolve, 0));
	}

	return results;
}

export function buildSessionDetailPayload(
	loaded: SessionTranscript,
	level: SessionDetailLevel,
): SessionDetailPayload {
	const { meta, records, session, warnings } = loaded;
	const effectiveMeta = {
		...meta,
		parentSessionId: meta.parentSessionId ?? session.parentSessionId ?? null,
		subagentRole: meta.subagentRole ?? session.subagentRole ?? null,
		subagentType: meta.subagentType ?? session.subagentType ?? null,
		isSubagent: meta.isSubagent || Boolean(session.isSubagent),
		isReview: meta.isReview || Boolean(session.isReview),
	};
	const family = store.sessionFamily(effectiveMeta);
	const summary = {
		...store.summarize(effectiveMeta, records, { from: null, until: null }),
		projectName: projectNameFor(effectiveMeta.cwd),
		title:
			effectiveMeta.title !== "Untitled session"
				? effectiveMeta.title
				: (session.title ?? effectiveMeta.title),
	};

	const rawTurns = buildTurns(session, records);
	const { turns, toolDurations, metrics } = computeSessionGenerationMetrics(
		session,
		records,
		rawTurns,
	);
	const pairedResults = pairedResultsByCall(session.items);
	const selected = selectItemsForDetail(session, level);
	const normalizeContext: ToolNormalizeContext = {
		harness: summary.harness,
		cwd: summary.cwd,
	};
	const items = selected
		.map((item) =>
			detailItem(
				item,
				level,
				pairedResults.get(item),
				toolDurations.get(item) ?? null,
				normalizeContext,
			),
		)
		.sort((left, right) => left.order - right.order);
	linkSubagentOperations(items, family.childSessions, effectiveMeta.harness);

	const familyTotals = computeFamilyTotals(
		summary.totals,
		family.childSessions,
	);

	return {
		summary,
		stats: sessionStats(session, records, turns, metrics),
		level,
		items,
		turns,
		totalItems: session.items.length,
		truncated: items.some((item) => item.truncated),
		warnings,
		...(family.parentSession ? { parentSession: family.parentSession } : {}),
		...(family.childSessions.length
			? { childSessions: family.childSessions }
			: {}),
		...familyTotals,
	};
}

export async function sessionDetailPayload(
	key: string,
	level: SessionDetailLevel,
): Promise<SessionDetailPayload> {
	try {
		const loaded = await loadSessionTranscript(key);
		if (!loaded.ok) return emptyPayload(key, level, loaded.warnings);
		return buildSessionDetailPayload(loaded.value, level);
	} catch (error) {
		return emptyPayload(key, level, [
			`Failed to parse session detail: ${error instanceof Error ? error.message : String(error)}`,
		]);
	}
}
