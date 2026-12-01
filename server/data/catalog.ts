import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import type { HarnessName, UsageRecord } from "@shared/types";
import { openSafeReadonlyDatabase as openPlatformReadonlyDatabase } from "../../src/platform/sqlite";
import { resolveAntigravitySubagentMeta } from "../../src/providers/antigravity/discovery";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import {
	decodeProto,
	loadSummaries,
	loadT3AntigravityMeta,
	openSafeReadonlyDatabase,
	protoSub,
	protoText,
	readAntigravityBlobMeta,
	readAntigravitySidecarCwd,
	readAntigravityStepTimestamp,
} from "../../src/sources/antigravity";
import { cleanUserMessage, codexSessionFiles } from "../../src/transcripts";
import { extractAntigravityUserText } from "../../src/transcripts/antigravity";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
	walkFiles,
} from "../../src/util";
import {
	codexHome,
	commandCodeRoot,
	existingAntigravityRoots,
	existingDshRoots,
	openCodeDbPaths,
} from "./paths";
import { appendAll, sessionKey, timestampBounds } from "./totals";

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
	if (requestIndex >= 0)
		text = text.slice(requestIndex + requestMarker.length).trim();
	text = text
		.replace(/^#+\s*/u, "")
		.replace(/^["'`]+|["'`]+$/gu, "")
		.trim();
	if (!text) return "Untitled session";
	const characters = Array.from(text);
	if (characters.length <= 160) return text;
	return `${characters.slice(0, 159).join("").trimEnd()}…`;
}

function pickFirstCleanTitle(
	harness: HarnessName,
	candidates: Array<string | null | undefined>,
): string | null {
	for (const candidate of candidates) {
		const trimmed = textOrNull(candidate?.trim());
		if (!trimmed) continue;
		if (cleanSessionTitle(trimmed, harness) !== "Untitled session") {
			return trimmed;
		}
	}
	return null;
}

function subagentFallbackTitle(
	harness: HarnessName,
	role?: string | null,
	type?: string | null,
	isReview?: boolean,
): string {
	if (harness === "codex") {
		if (type === "guardian" || type === "guardian_review") {
			return "Guardian review";
		}
		if (isReview) return "Review subagent";
		if (type === "memory_consolidation") return "Memory consolidation";
		if (role) return `Subagent: ${role}`;
		if (type && type !== "subagent" && type !== "thread_spawn") {
			return `Subagent: ${type}`;
		}
		return "Subagent";
	}
	if (harness === "dsh") {
		if (role) return `Subagent (${role})`;
		if (type && type !== "subagent") return `Subagent: ${type}`;
		return "Subagent";
	}
	if (harness === "antigravity") {
		return `Subagent: ${role ?? type ?? "unnamed"}`;
	}
	if (role) return `Subagent: ${role}`;
	if (type && type !== "subagent") return `Subagent: ${type}`;
	return "Subagent";
}

function textFromContent(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	const parts: string[] = [];
	for (const raw of value) {
		const block = objectOrEmpty(raw);
		const type = textOrNull(block.type) ?? "";
		if (type === "text" || type === "input_text" || type === "output_text") {
			if (typeof block.text === "string") parts.push(block.text);
		}
	}
	return parts.join("\n");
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
	return {
		key: `${harness}:${sessionId}`,
		harness,
		sessionId,
		title: cleanSessionTitle(values.title, harness),
		cwd: values.cwd ?? null,
		startedAt: values.startedAt ?? null,
		isSubagent: values.isSubagent ?? false,
		isReview: values.isReview ?? false,
		hasTranscript: source
			? source.kind === "opencode" || existsSync(source.path)
			: false,
		parentSessionId: values.parentSessionId ?? null,
		subagentRole: values.subagentRole ?? null,
		subagentType: values.subagentType ?? null,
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
	)
		current.title = candidate.title;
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

function tablesIn(db: Database): Set<string> {
	return new Set(
		db
			.query<{ name: string }, []>(
				"SELECT name FROM sqlite_master WHERE type = 'table'",
			)
			.all()
			.map((row) => row.name),
	);
}

function resolveRolloutPath(resolved: string): string {
	if (existsSync(resolved)) return resolved;
	for (const suffix of [".zst", ".zstd"]) {
		const candidate = `${resolved}${suffix}`;
		if (existsSync(candidate)) return candidate;
	}
	return resolved;
}

export interface BuildCatalogOptions {
	targetSessionIds?: ReadonlySet<string>;
	targetFiles?: ReadonlySet<string>;
}

function codexCatalog(
	entries: Map<string, SessionMeta>,
	warnings: string[],
	titles: Map<string, string>,
	options?: BuildCatalogOptions,
): void {
	const root = codexHome();
	const databases = [
		...safeReadDir(root).filter((name) => /^state_.*\.sqlite$/u.test(name)),
		...(() => {
			const nested = path.join(root, "sqlite", "codex-dev.db");
			return existsSync(nested) ? [path.relative(root, nested)] : [];
		})(),
	].map((name) => path.join(root, name));
	const seen = new Set<string>();
	for (const databasePath of databases) {
		if (seen.has(databasePath) || !existsSync(databasePath)) continue;
		seen.add(databasePath);
		try {
			const handle = openPlatformReadonlyDatabase(databasePath);
			try {
				const db = handle.db;
				const tables = tablesIn(db);
				if (tables.has("threads")) {
					const rows = db
						.query<
							{
								id: string;
								rollout_path: string | null;
								title: string | null;
								first_user_message: string | null;
								cwd: string | null;
								created_at_ms: number | null;
								thread_source: string | null;
								agent_nickname: string | null;
								agent_path: string | null;
							},
							[]
						>(
							"SELECT id, rollout_path, title, first_user_message, cwd, " +
								"created_at_ms, thread_source, agent_nickname, agent_path " +
								"FROM threads",
						)
						.all();
					for (const row of rows) {
						if (
							options?.targetSessionIds &&
							!options.targetSessionIds.has(row.id)
						) {
							continue;
						}
						const sourcePath = row.rollout_path
							? resolveRolloutPath(path.resolve(row.rollout_path))
							: null;
						const sourceLower = (row.thread_source ?? "").toLowerCase();
						const isReview =
							sourceLower === "guardian_review" ||
							sourceLower === "review" ||
							(row.title ?? "").toLowerCase() === "guardian review";
						const subagent =
							sourceLower.includes("subagent") ||
							sourceLower === "guardian_review" ||
							sourceLower === "memory_consolidation" ||
							isReview;
						const subagentRole =
							textOrNull(row.agent_nickname?.trim()) ??
							textOrNull(row.agent_path?.trim());
						const subagentType = subagent
							? (textOrNull(row.thread_source?.trim()) ?? "subagent")
							: null;
						const subagentTitle = subagent
							? subagentFallbackTitle(
									"codex",
									subagentRole,
									subagentType,
									isReview,
								)
							: null;
						mergeEntry(
							entries,
							entryFrom("codex", row.id, {
								title: pickFirstCleanTitle("codex", [
									row.title,
									row.first_user_message,
									subagentTitle,
								]),
								cwd: normalizedCwd(row.cwd),
								startedAt:
									typeof row.created_at_ms === "number" &&
									Number.isFinite(row.created_at_ms)
										? row.created_at_ms
										: null,
								isSubagent: subagent,
								isReview,
								subagentRole,
								subagentType,
								source: sourcePath ? { kind: "file", path: sourcePath } : null,
							}),
						);
					}
				}

				// Codex Desktop writes its generated thread titles here, while the
				// threads table often only has the raw first user message.
				if (tables.has("local_thread_catalog")) {
					const catalogRows = db
						.query<
							{
								thread_id: string;
								display_title: string | null;
								cwd: string | null;
								source_created_at: number | null;
								thread_source: string | null;
							},
							[]
						>(
							"SELECT thread_id, display_title, cwd, source_created_at, " +
								"thread_source FROM local_thread_catalog " +
								"WHERE display_title IS NOT NULL",
						)
						.all();
					for (const row of catalogRows) {
						if (
							options?.targetSessionIds &&
							!options.targetSessionIds.has(row.thread_id)
						) {
							continue;
						}
						const title = row.display_title?.trim();
						if (!title) continue;
						const key = `codex:${row.thread_id}`;
						titles.set(key, title);
						const current = entries.get(key);
						if (current) current.title = cleanSessionTitle(title, "codex");
					}
				}
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(
				`Codex: could not read session metadata (${String(error)})`,
			);
		}
	}
}

function dshGeneration(name: string): number {
	const match = name.match(/^session\.v(\d+)\.jsonl\.zstd$/u);
	return match ? Number(match[1]) : 0;
}

function dshLogs(
	root: string,
): Array<{ filePath: string; generation: number }> {
	const candidates = walkFiles(
		path.join(root, "sessions"),
		(_filePath, name) =>
			name.startsWith("session") && name.endsWith(".jsonl.zstd"),
	);
	const byDirectory = new Map<
		string,
		{ filePath: string; generation: number }
	>();
	for (const filePath of candidates) {
		const candidate = {
			filePath,
			generation: dshGeneration(path.basename(filePath)),
		};
		const directory = path.dirname(filePath);
		const current = byDirectory.get(directory);
		if (!current || candidate.generation > current.generation)
			byDirectory.set(directory, candidate);
	}
	return [...byDirectory.values()];
}

function dshCatalog(
	entries: Map<string, SessionMeta>,
	warnings: string[],
	options?: BuildCatalogOptions,
): void {
	const seen = new Set<string>();
	const targetFiles =
		options?.targetFiles && options.targetFiles.size > 0
			? [...options.targetFiles].map((filePath) => ({ filePath }))
			: null;
	const roots = targetFiles ? [null] : existingDshRoots();
	for (const root of roots) {
		const logs = targetFiles ?? (root ? dshLogs(root) : []);
		for (const { filePath } of logs) {
			try {
				const bytes = readFileSync(filePath);
				const text = filePath.endsWith(".zstd")
					? zstdDecompressSync(bytes).toString("utf8")
					: bytes.toString("utf8");
				const events = parseJsonl(text).map(objectOrEmpty);
				const header =
					events.find(
						(event) =>
							event.type === "session" || event.type === "session/start",
					) ?? {};
				const sessionId =
					textOrNull(header.id) ?? path.basename(path.dirname(filePath));
				if (
					options?.targetSessionIds &&
					!options.targetSessionIds.has(sessionId)
				) {
					continue;
				}
				if (seen.has(sessionId)) continue;
				seen.add(sessionId);
				const origin = (textOrNull(header.origin) ?? "").toLowerCase();
				const parentSessionId =
					textOrNull(header.parentSession) ??
					textOrNull(header.parentSessionId) ??
					textOrNull(header.parent_session_id);
				const subagentRole =
					textOrNull(header.subagentRole) ??
					textOrNull(header.subagent_role) ??
					textOrNull(header.role);
				const subagentType =
					textOrNull(header.subagentType) ?? textOrNull(header.subagent_type);
				const isSubagent =
					origin === "subagent" ||
					parentSessionId !== null ||
					(Number(header.delegationDepth) || 0) > 0;
				const isReview = origin === "review";
				let title = textOrNull(header.title);
				let firstUserText: string | null = null;
				for (const event of events) {
					const type = textOrNull(event.type) ?? "";
					const data = objectOrEmpty(event.data);
					if (type === "session/title") title = textOrNull(data.title) ?? title;
					if (!firstUserText && type === "user/message")
						firstUserText = textFromContent(data.content) || null;
				}
				const subagentTitle = isSubagent
					? subagentFallbackTitle("dsh", subagentRole, subagentType, isReview)
					: null;
				mergeEntry(
					entries,
					entryFrom("dsh", sessionId, {
						title: pickFirstCleanTitle("dsh", [
							title,
							firstUserText,
							subagentTitle,
						]),
						cwd: normalizedCwd(header.cwd),
						startedAt: timestampMs(header.createdAt),
						isSubagent,
						isReview,
						parentSessionId,
						subagentRole,
						subagentType,
						source: { kind: "file", path: filePath },
					}),
				);
			} catch (error) {
				warnings.push(
					`DSH: could not read session metadata (${String(error)})`,
				);
			}
		}
	}
}

function openCodeFirstUserText(
	db: Database,
	table: "session" | "session_v2",
	sessionId: string,
): string | null {
	try {
		if (table === "session_v2") {
			const row = db
				.query<{ data: string }, [string]>(
					"SELECT data FROM session_message WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 1",
				)
				.get(sessionId);
			if (!row) return null;
			const data = objectOrEmpty(JSON.parse(row.data));
			const meta = objectOrEmpty(data.metadata);
			return (
				textOrNull(meta.displayText) ??
				textOrNull(data.text) ??
				(textFromContent(data.content) || null)
			);
		}
		const rows = db
			.query<{ data: string }, [string]>(
				"SELECT data FROM message WHERE session_id = ? ORDER BY time_created LIMIT 5",
			)
			.all(sessionId);
		for (const row of rows) {
			const data = objectOrEmpty(JSON.parse(row.data));
			if (data.role !== "user") continue;
			const text = textOrNull(data.text) ?? textFromContent(data.content);
			if (text) return text;
		}
	} catch {}
	return null;
}

function openCodeCatalog(
	entries: Map<string, SessionMeta>,
	warnings: string[],
	options?: BuildCatalogOptions,
): void {
	for (const dbPath of openCodeDbPaths()) {
		try {
			const handle = openPlatformReadonlyDatabase(dbPath);
			try {
				const db = handle.db;
				const tables = tablesIn(db);
				const addRows = (
					table: "session" | "session_v2",
					titleColumn: string,
				): void => {
					if (!tables.has(table)) return;
					const rows = db
						.query<
							{
								id: string;
								title: string | null;
								directory: string | null;
								time_created: number | null;
								parent_id: string | null;
							},
							[]
						>(
							`SELECT id, ${titleColumn} AS title, directory, time_created, parent_id FROM ${table}`,
						)
						.all();
					for (const row of rows) {
						if (
							options?.targetSessionIds &&
							!options.targetSessionIds.has(row.id)
						) {
							continue;
						}
						const isSubagent = Boolean(row.parent_id);
						const title = pickFirstCleanTitle("opencode", [
							row.title,
							openCodeFirstUserText(db, table, row.id),
							isSubagent ? "Subagent" : null,
						]);
						mergeEntry(
							entries,
							entryFrom("opencode", row.id, {
								title,
								cwd: normalizedCwd(row.directory),
								startedAt: row.time_created,
								isSubagent,
								parentSessionId: row.parent_id,
								source: { kind: "opencode", path: dbPath },
							}),
						);
					}
				};
				addRows("session", "title");
				addRows("session_v2", "title");
			} finally {
				handle.close();
			}
		} catch (error) {
			warnings.push(
				`OpenCode: could not read session metadata (${String(error)})`,
			);
		}
	}
}

function commandCodeCatalog(
	entries: Map<string, SessionMeta>,
	warnings: string[],
	options?: BuildCatalogOptions,
): void {
	const files: string[] = [];
	if (options?.targetFiles && options.targetFiles.size > 0) {
		for (const filePath of options.targetFiles) {
			if (existsSync(filePath)) files.push(filePath);
		}
	} else {
		const projectsRoot = path.join(commandCodeRoot(), "projects");
		if (!existsSync(projectsRoot)) return;
		let projectDirs: string[] = [];
		try {
			projectDirs = readdirSync(projectsRoot, { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => path.join(projectsRoot, entry.name));
		} catch (error) {
			warnings.push(`Command Code: could not list projects (${String(error)})`);
			return;
		}
		for (const directory of projectDirs) {
			appendAll(
				files,
				walkFiles(
					directory,
					(_filePath, name) =>
						name.endsWith(".jsonl") &&
						!name.endsWith(".checkpoints.jsonl") &&
						!name.endsWith(".prompts.jsonl"),
				),
			);
		}
	}
	for (const filePath of files) {
		try {
			const text = readFileSync(filePath, "utf8");
			const newline = text.indexOf("\n");
			const firstLine = newline >= 0 ? text.slice(0, newline) : text;
			const header = objectOrEmpty(JSON.parse(firstLine));
			if (header.type !== "session") continue;
			const sessionId =
				textOrNull(header.id) ?? path.basename(filePath, ".jsonl");
			if (
				options?.targetSessionIds &&
				!options.targetSessionIds.has(sessionId)
			) {
				continue;
			}
			let metadataTitle: string | null = null;
			try {
				const meta = objectOrEmpty(
					JSON.parse(
						readFileSync(filePath.replace(/\.jsonl$/u, ".meta.json"), "utf8"),
					),
				);
				metadataTitle = textOrNull(meta.title);
			} catch {
				// Older sessions may not have a metadata sidecar.
			}
			mergeEntry(
				entries,
				entryFrom("commandcode", sessionId, {
					title: metadataTitle ?? textOrNull(header.title),
					cwd: normalizedCwd(header.cwd),
					startedAt: timestampMs(header.timestamp),
					source: { kind: "file", path: filePath },
				}),
			);
		} catch (error) {
			warnings.push(
				`Command Code: could not read session metadata (${String(error)})`,
			);
		}
	}
}

function antigravityFirstUserMessage(db: Database): string | null {
	try {
		const rows = db
			.query<{ step_payload: Uint8Array | null }, []>(
				"SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx LIMIT 5",
			)
			.all();
		for (const row of rows) {
			if (!row.step_payload) continue;
			const payload = decodeProto(row.step_payload);
			const rawText = extractAntigravityUserText(payload);
			const cleaned = rawText ? cleanUserMessage("antigravity", rawText) : "";
			if (cleaned) return cleaned;
		}
		return null;
	} catch {
		return null;
	}
}

function antigravityEarliestStepTimestamp(db: Database): number | null {
	try {
		const row = db
			.query<{ metadata: Uint8Array | null }, []>(
				"SELECT metadata FROM steps WHERE metadata IS NOT NULL ORDER BY idx LIMIT 1",
			)
			.get();
		return readAntigravityStepTimestamp(row?.metadata ?? null);
	} catch {
		return null;
	}
}

function antigravityCatalog(
	entries: Map<string, SessionMeta>,
	warnings: string[],
	options?: BuildCatalogOptions,
): void {
	const seen = new Set<string>();
	const t3Meta = loadT3AntigravityMeta();
	const roots = existingAntigravityRoots();
	const emptySummaries = new Map<
		string,
		{ title: string; cwd: string | null }
	>();
	const summariesByRoot = new Map<string, ReturnType<typeof loadSummaries>>();
	const getSummaries = (root: string | null) => {
		if (!root) return emptySummaries;
		let cached = summariesByRoot.get(root);
		if (!cached) {
			try {
				cached = loadSummaries(root);
			} catch {
				cached = emptySummaries;
			}
			summariesByRoot.set(root, cached);
		}
		return cached;
	};

	const fileEntries: Array<{ filePath: string; root: string | null }> = [];
	if (options?.targetFiles && options.targetFiles.size > 0) {
		const resolvedRoots = roots.map((root) => ({
			root,
			convPrefix: path.resolve(root, "conversations") + path.sep,
		}));
		for (const filePath of options.targetFiles) {
			if (!existsSync(filePath)) continue;
			const resolved = path.resolve(filePath);
			const matched = resolvedRoots.find((entry) =>
				resolved.startsWith(entry.convPrefix),
			);
			fileEntries.push({ filePath, root: matched?.root ?? null });
		}
	} else {
		for (const root of roots) {
			const files = walkFiles(
				path.join(root, "conversations"),
				(_filePath, name) => name.endsWith(".db"),
			);
			for (const filePath of files) {
				fileEntries.push({ filePath, root });
			}
		}
	}

	for (const { filePath, root } of fileEntries) {
		const sessionId = path.basename(filePath, ".db");
		if (seen.has(sessionId)) continue;
		seen.add(sessionId);
		if (options?.targetSessionIds && !options.targetSessionIds.has(sessionId)) {
			continue;
		}
		const summary = getSummaries(root).get(sessionId);
		try {
			const { db, cleanup } = openSafeReadonlyDatabase(filePath);
			try {
				const blobMeta = readAntigravityBlobMeta(db, sessionId);
				const subagentMeta = resolveAntigravitySubagentMeta(
					sessionId,
					blobMeta,
					t3Meta,
				);
				const isSubagent = subagentMeta.isSubagent;
				const cwd =
					summary?.cwd ?? blobMeta.cwd ?? readAntigravitySidecarCwd(filePath);
				const startedAt =
					blobMeta.startedAt ?? antigravityEarliestStepTimestamp(db);
				const t3SubTitle = textOrNull(
					t3Meta.subagentMeta.get(sessionId)?.title?.trim(),
				);
				const roleOrType =
					subagentMeta.subagentRole ?? subagentMeta.subagentType;
				const rawTitle = pickFirstCleanTitle("antigravity", [
					t3Meta.titles.get(sessionId),
					summary?.title,
					t3SubTitle,
					isSubagent
						? roleOrType
							? `Subagent: ${roleOrType}`
							: (antigravityFirstUserMessage(db) ?? "Subagent: unnamed")
						: antigravityFirstUserMessage(db),
				]);
				mergeEntry(
					entries,
					entryFrom("antigravity", sessionId, {
						title: rawTitle,
						cwd,
						startedAt,
						isSubagent,
						parentSessionId: subagentMeta.parentSessionId,
						subagentRole: subagentMeta.subagentRole,
						subagentType: subagentMeta.subagentType,
						source: { kind: "file", path: filePath },
					}),
				);
			} finally {
				cleanup();
			}
		} catch (error) {
			warnings.push(
				`Antigravity: could not read session metadata (${String(error)})`,
			);
		}
	}
}

function safeReadDir(directory: string): string[] {
	try {
		return readdirSync(directory);
	} catch {
		return [];
	}
}

export function buildSessionCatalog(
	records: readonly UsageRecord[],
	targetHarnesses?: ReadonlySet<HarnessName>,
	options?: BuildCatalogOptions,
): SessionCatalog {
	const entries = new Map<string, SessionMeta>();
	const warnings: string[] = [];
	const codexTitles = new Map<string, string>();
	const want = (harness: HarnessName) =>
		!targetHarnesses || targetHarnesses.has(harness);
	if (want("codex")) codexCatalog(entries, warnings, codexTitles, options);
	if (want("dsh")) dshCatalog(entries, warnings, options);
	if (want("opencode")) openCodeCatalog(entries, warnings, options);
	if (want("commandcode")) commandCodeCatalog(entries, warnings, options);
	if (want("antigravity")) antigravityCatalog(entries, warnings, options);

	const grouped = new Map<string, UsageRecord[]>();
	for (const record of records) {
		if (!want(record.harness)) continue;
		if (
			options?.targetSessionIds &&
			!options.targetSessionIds.has(record.sessionId)
		) {
			continue;
		}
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
				title: isSubagent
					? subagentFallbackTitle(
							first.harness,
							subagentRole,
							subagentType,
							isReview,
						)
					: null,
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

	// Prefer Codex Desktop's generated title for sessions that only exist in
	// usage records, but never invent sessions that have no local usage.
	for (const [key, title] of codexTitles) {
		const entry = entries.get(key);
		if (entry) entry.title = cleanSessionTitle(title, "codex");
	}

	return { entries, warnings };
}

export function codexFallbackSource(sessionId: string): SessionSource | null {
	const files = codexSessionFiles(sessionId);
	const latest = files.at(-1);
	return latest ? { kind: "file", path: latest } : null;
}
