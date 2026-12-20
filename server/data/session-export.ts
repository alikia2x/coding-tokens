import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
	BatchExportOrganization,
	BatchSessionExportResult,
	SessionDetailLevel,
	SessionExportOptions,
	SessionExportResult,
	UsageRecord,
} from "@shared/types";
import {
	createZipArchive,
	filterSessionByTurnRange,
	renderSessionMarkdown,
} from "../../src/exporter";
import { defaultPlatformPathService } from "../../src/platform/paths";
import type { TranscriptSession } from "../../src/types";
import {
	loadSessionTranscript,
	loadSessionTranscriptsBatch,
} from "./session-detail";
import {
	collectDescendantSubagentKeys,
	computeExportRelativePath,
	type ExportWorkerEvent,
	type ExportWorkerItem,
	type ExportWorkerRequest,
	groupSubagentRelativePath,
	planBatchExportKeys,
	resolveExportTitle,
	safeFilename,
	uniqueRelativePath,
} from "./session-export-format";
import { store } from "./store";
import { resolveWorkerCommand } from "./worker-command";

export type { SessionExportResult };

export interface RenderedSingleSessionExport {
	filename: string;
	markdown: string;
	subagents: Array<{ filename: string; markdown: string }>;
}

const WORKER_STALL_TIMEOUT_MS = 45_000;

function timestampSlug(now = new Date()): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function uniqueExtensionPath(
	directory: string,
	base: string,
	ext: string,
): string {
	let candidate = path.join(directory, `${base}${ext}`);
	let index = 2;
	while (existsSync(candidate)) {
		candidate = path.join(directory, `${base}-${index}${ext}`);
		index += 1;
	}
	return candidate;
}

function uniquePath(directory: string, base: string): string {
	return uniqueExtensionPath(directory, base, ".md");
}

function uniqueFolderPath(directory: string, base: string): string {
	let candidate = path.join(directory, base);
	let index = 2;
	while (existsSync(candidate)) {
		candidate = path.join(directory, `${base}-${index}`);
		index += 1;
	}
	return candidate;
}

export interface TimestampWindow {
	min: number;
	max: number;
}

export function sessionTimestampWindow(
	session: Pick<TranscriptSession, "items" | "startedAt">,
	records: readonly UsageRecord[],
	metaStartedAt?: number | null,
): TimestampWindow | null {
	let min = Infinity;
	let max = -Infinity;
	const consider = (ts: number | null | undefined) => {
		if (ts !== null && ts !== undefined && Number.isFinite(ts)) {
			if (ts < min) min = ts;
			if (ts > max) max = ts;
		}
	};
	consider(session.startedAt);
	consider(metaStartedAt);
	for (const item of session.items) {
		consider(item.timestamp);
	}
	for (const record of records) {
		consider(record.timestamp);
	}
	return min <= max ? { min, max } : null;
}

export function timestampWindowsOverlap(
	a: TimestampWindow | null,
	b: TimestampWindow | null,
): boolean {
	if (!a || !b) return true;
	return a.max >= b.min && a.min <= b.max;
}

function validateTurnRangeOptions(turnStart?: number, turnEnd?: number): void {
	if (
		turnStart !== undefined &&
		(typeof turnStart !== "number" ||
			!Number.isInteger(turnStart) ||
			turnStart < 1)
	) {
		throw new Error(
			"turnStart must be a positive integer greater than or equal to 1",
		);
	}
	if (
		turnEnd !== undefined &&
		(typeof turnEnd !== "number" || !Number.isInteger(turnEnd) || turnEnd < 1)
	) {
		throw new Error(
			"turnEnd must be a positive integer greater than or equal to 1",
		);
	}
	if (turnStart !== undefined && turnEnd !== undefined && turnEnd < turnStart) {
		throw new Error("turnEnd must be greater than or equal to turnStart");
	}
}

export async function renderSingleSessionExport(
	key: string,
	detail: SessionDetailLevel,
	options?: SessionExportOptions,
): Promise<RenderedSingleSessionExport> {
	validateTurnRangeOptions(options?.turnStart, options?.turnEnd);
	const loaded = await loadSessionTranscript(key);
	if (!loaded.ok)
		throw new Error(loaded.warnings.at(-1) ?? "Session could not be loaded");
	const { meta, records, session } = loaded.value;
	session.usageRecords = records;
	session.isSubagent = session.isSubagent || meta.isSubagent;
	session.isReview = session.isReview || meta.isReview;
	session.parentSessionId ??= meta.parentSessionId ?? null;
	session.title = resolveExportTitle(
		meta.title,
		session.title,
		session.harness,
	);
	const includeTimestamps = options?.includeTimestamps ?? true;
	const includeTokenStats = options?.includeTokenStats ?? false;
	const includeReasoning = options?.includeReasoning;
	const includeAgentMessages = options?.includeAgentMessages;
	const scopeSubagentsToRange = options?.scopeSubagentsToRange !== false;
	const hasTurnRange =
		options?.turnStart !== undefined || options?.turnEnd !== undefined;
	const filtered = hasTurnRange
		? filterSessionByTurnRange(session, {
				start: options?.turnStart,
				end: options?.turnEnd,
			})
		: null;
	const rangeWindow: TimestampWindow | null =
		filtered && filtered.minTimestamp !== null && filtered.maxTimestamp !== null
			? { min: filtered.minTimestamp, max: filtered.maxTimestamp }
			: null;
	const turnSuffix =
		filtered && filtered.totalTurns > 0 && filtered.start <= filtered.end
			? `-turns-${filtered.start}-${filtered.end}`
			: "";

	const markdown = renderSessionMarkdown(session, {
		detail,
		includeTimestamps,
		includeTokenStats,
		includeReasoning,
		includeAgentMessages,
		turnStart: options?.turnStart,
		turnEnd: options?.turnEnd,
	});
	if (!markdown) {
		throw new Error(
			hasTurnRange
				? "No messages in the selected turn range at this detail level"
				: "No messages at this detail level",
		);
	}
	const base = `${safeFilename(session.title ?? session.sessionId)}-${safeFilename(
		session.sessionId,
	).slice(-8)}${turnSuffix}`;
	const filename = `${base}.md`;
	const subagents: Array<{ filename: string; markdown: string }> = [];

	if (options?.includeSubagents) {
		const descendantKeys = collectDescendantSubagentKeys(
			key,
			store.catalogEntries(),
		);
		if (descendantKeys.length > 0) {
			const loadedSubs = await loadSessionTranscriptsBatch(descendantKeys);
			const usedNames = new Set<string>();
			for (const subKey of descendantKeys) {
				const subLoaded = loadedSubs.get(subKey);
				if (!subLoaded?.ok) continue;
				const {
					meta: subMeta,
					records: subRecords,
					session: subSession,
				} = subLoaded.value;
				if (hasTurnRange && scopeSubagentsToRange) {
					const subWindow = sessionTimestampWindow(
						subSession,
						subRecords,
						subMeta.startedAt,
					);
					if (!timestampWindowsOverlap(rangeWindow, subWindow)) {
						continue;
					}
				}
				subSession.usageRecords = subRecords;
				subSession.isSubagent = subSession.isSubagent || subMeta.isSubagent;
				subSession.isReview = subSession.isReview || subMeta.isReview;
				subSession.parentSessionId ??= subMeta.parentSessionId ?? null;
				subSession.title = resolveExportTitle(
					subMeta.title,
					subSession.title,
					subSession.harness,
				);
				const subMarkdown = renderSessionMarkdown(subSession, {
					detail,
					includeTimestamps,
					includeTokenStats,
					includeReasoning,
					includeAgentMessages,
				});
				if (!subMarkdown) continue;
				const subBase = `${safeFilename(subSession.title ?? subSession.sessionId)}-${safeFilename(
					subSession.sessionId,
				).slice(-8)}`;
				subagents.push({
					filename: uniqueRelativePath(usedNames, `${subBase}.md`),
					markdown: subMarkdown,
				});
			}
		}
	}

	return { filename, markdown, subagents };
}

export async function exportSessionMarkdown(
	key: string,
	detail: SessionDetailLevel,
	directory?: string,
	options?: SessionExportOptions,
): Promise<SessionExportResult> {
	const { filename, markdown, subagents } = await renderSingleSessionExport(
		key,
		detail,
		options,
	);
	const base = filename.replace(/\.md$/u, "");
	const targetDirectory = directory
		? defaultPlatformPathService.normalize(directory)
		: path.join(defaultPlatformPathService.getHomeDir(), "Downloads");
	mkdirSync(targetDirectory, { recursive: true });

	if (subagents.length > 0) {
		const bundleDir = uniqueFolderPath(targetDirectory, base);
		mkdirSync(bundleDir, { recursive: true });
		const destination = uniquePath(bundleDir, base);
		writeFileSync(destination, markdown, "utf8");
		let totalBytes = Buffer.byteLength(markdown, "utf8");
		let subagentCount = 0;

		const subagentsDir = path.join(bundleDir, "subagents");
		mkdirSync(subagentsDir, { recursive: true });
		for (const sub of subagents) {
			const subBase = sub.filename.replace(/\.md$/u, "");
			const subDest = uniquePath(subagentsDir, subBase);
			writeFileSync(subDest, sub.markdown, "utf8");
			totalBytes += Buffer.byteLength(sub.markdown, "utf8");
			subagentCount += 1;
		}

		return {
			path: destination,
			filename: path.basename(destination),
			bytes: totalBytes,
			filesWritten: 1 + subagentCount,
			subagentCount,
		};
	}

	const destination = uniquePath(targetDirectory, base);
	writeFileSync(destination, markdown, "utf8");

	return {
		path: destination,
		filename: path.basename(destination),
		bytes: Buffer.byteLength(markdown, "utf8"),
		filesWritten: 1,
		subagentCount: 0,
	};
}

export interface BatchExportProgress {
	completed: number;
	total: number;
	currentTitle?: string;
}

interface WorkerShardResult {
	rendered: Map<string, { rawRelative: string; content: string }>;
	warningsByKey: Map<string, string>;
	unfinished: ExportWorkerItem[];
	stalledOrCrashed: boolean;
}

async function runSingleWorkerShard(
	items: ExportWorkerItem[],
	options: {
		detail: SessionDetailLevel;
		includeTimestamps: boolean;
		includeTokenStats: boolean;
		includeReasoning?: boolean;
		includeAgentMessages?: boolean;
		organization: BatchExportOrganization;
		pathTemplate?: string;
		signal?: AbortSignal;
		onItemSettled: (title?: string) => void;
	},
): Promise<WorkerShardResult> {
	if (options.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}

	const rendered = new Map<string, { rawRelative: string; content: string }>();
	const warningsByKey = new Map<string, string>();
	const settledKeys = new Set<string>();
	const payload: ExportWorkerRequest = {
		items,
		detail: options.detail,
		includeTimestamps: options.includeTimestamps,
		includeTokenStats: options.includeTokenStats,
		includeReasoning: options.includeReasoning,
		includeAgentMessages: options.includeAgentMessages,
		organization: options.organization,
		pathTemplate: options.pathTemplate,
	};

	const cmd = resolveWorkerCommand("export-worker.ts");
	const [command, ...cmdArgs] = cmd;
	if (!command) {
		throw new Error("Worker command is empty");
	}
	const proc = spawn(command, cmdArgs, {
		env: {
			...process.env,
			CODING_TOKENS_WORKER: "batch-export",
		},
		stdio: ["pipe", "pipe", "pipe"],
	});

	let stalled = false;
	let watchdog: ReturnType<typeof setTimeout> | null = null;
	const resetWatchdog = () => {
		if (watchdog) clearTimeout(watchdog);
		watchdog = setTimeout(() => {
			stalled = true;
			try {
				proc.kill("SIGKILL");
			} catch {}
		}, WORKER_STALL_TIMEOUT_MS);
	};
	resetWatchdog();

	const killWorker = () => {
		if (watchdog) {
			clearTimeout(watchdog);
			watchdog = null;
		}
		try {
			proc.kill("SIGKILL");
		} catch {}
	};
	options.signal?.addEventListener("abort", killWorker, { once: true });

	const decoder = new TextDecoder();
	let buffer = "";

	const processLine = (line: string) => {
		if (!line.trim()) return;
		resetWatchdog();
		const event = JSON.parse(line) as ExportWorkerEvent;
		if (settledKeys.has(event.key)) return;
		settledKeys.add(event.key);
		if (event.type === "item") {
			rendered.set(event.key, {
				rawRelative: event.rawRelative,
				content: event.content,
			});
		} else if (event.type === "miss") {
			if (event.warning) warningsByKey.set(event.key, event.warning);
		}
		options.onItemSettled(event.currentTitle);
	};

	const exitCode = await new Promise<number>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			if (watchdog) {
				clearTimeout(watchdog);
				watchdog = null;
			}
			options.signal?.removeEventListener("abort", killWorker);
		};

		proc.stdout?.on("data", (chunk: Buffer | string) => {
			if (options.signal?.aborted) {
				killWorker();
				if (!settled) {
					settled = true;
					cleanup();
					reject(new DOMException("Export cancelled", "AbortError"));
				}
				return;
			}
			const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			buffer += decoder.decode(bytes, { stream: true });
			let nl = buffer.indexOf("\n");
			while (nl !== -1) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				try {
					processLine(line);
				} catch (err) {
					killWorker();
					if (!settled) {
						settled = true;
						cleanup();
						reject(err);
					}
					return;
				}
				nl = buffer.indexOf("\n");
			}
		});

		proc.stderr?.on("data", () => {
			// Drain stderr so child process never blocks on full pipe.
		});

		proc.on("error", () => {
			cleanup();
			if (!settled) {
				settled = true;
				resolve(1);
			}
		});

		proc.on("close", (code) => {
			cleanup();
			if (settled) return;
			if (options.signal?.aborted) {
				settled = true;
				reject(new DOMException("Export cancelled", "AbortError"));
				return;
			}
			try {
				const tail = (buffer + decoder.decode()).trim();
				if (tail) processLine(tail);
				settled = true;
				resolve(code ?? 1);
			} catch (err) {
				settled = true;
				reject(err);
			}
		});

		if (proc.stdin) {
			proc.stdin.on("error", () => {
				// Ignore broken pipe if worker exits early.
			});
			proc.stdin.end(JSON.stringify(payload));
		}
	});

	const unfinished = items.filter((item) => !settledKeys.has(item.key));
	return {
		rendered,
		warningsByKey,
		unfinished,
		stalledOrCrashed: stalled || exitCode !== 0 || unfinished.length > 0,
	};
}

/**
 * Execute batch export across parallel isolated child processes, bisecting any shard
 * whose worker crashes or stalls so a single malformed session is quarantined safely.
 */
async function runWorkerShardWithIsolation(
	items: ExportWorkerItem[],
	options: {
		detail: SessionDetailLevel;
		includeTimestamps: boolean;
		includeTokenStats: boolean;
		includeReasoning?: boolean;
		includeAgentMessages?: boolean;
		organization: BatchExportOrganization;
		pathTemplate?: string;
		signal?: AbortSignal;
		onItemSettled: (title?: string) => void;
	},
	rendered: Map<string, { rawRelative: string; content: string }>,
	warningsByKey: Map<string, string>,
): Promise<void> {
	const result = await runSingleWorkerShard(items, options);
	for (const [k, v] of result.rendered) rendered.set(k, v);
	for (const [k, w] of result.warningsByKey) warningsByKey.set(k, w);

	if (!result.stalledOrCrashed || result.unfinished.length === 0) return;

	if (result.unfinished.length === 1) {
		const poison = result.unfinished[0];
		if (!poison) return;
		warningsByKey.set(
			poison.key,
			`${poison.key}: Session parser timed out or crashed cleanly in isolated worker`,
		);
		options.onItemSettled(poison.meta.title);
		return;
	}

	const mid = Math.ceil(result.unfinished.length / 2);
	await Promise.all([
		runWorkerShardWithIsolation(
			result.unfinished.slice(0, mid),
			options,
			rendered,
			warningsByKey,
		),
		runWorkerShardWithIsolation(
			result.unfinished.slice(mid),
			options,
			rendered,
			warningsByKey,
		),
	]);
}

export async function renderBatchSessionEntries(options: {
	keys: string[];
	detail: SessionDetailLevel;
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	includeSubagents?: boolean;
	organization?: BatchExportOrganization;
	pathTemplate?: string;
	signal?: AbortSignal;
	onProgress?: (progress: BatchExportProgress) => void;
}): Promise<{
	entries: Array<{ name: string; content: string }>;
	total: number;
	warnings: string[];
}> {
	const initialKeys = [
		...new Set(options.keys.map((key) => key.trim()).filter(Boolean)),
	];
	if (initialKeys.length === 0) {
		throw new Error("At least one session key is required");
	}
	if (options.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}

	await store.ensureHydrated();
	const organization = options.organization ?? "flat";
	const includeTimestamps = options.includeTimestamps ?? true;
	const includeTokenStats = options.includeTokenStats ?? false;
	const includeReasoning = options.includeReasoning;
	const includeAgentMessages = options.includeAgentMessages;
	const plan = planBatchExportKeys(
		initialKeys,
		store.catalogEntries(),
		options.includeSubagents === true,
	);
	const total = plan.length;

	const workerItems: ExportWorkerItem[] = [];
	const rendered = new Map<string, { rawRelative: string; content: string }>();
	const warningsByKey = new Map<string, string>();
	let completed = 0;

	for (const planItem of plan) {
		const entry = store.sessionEntry(planItem.key);
		if (!entry) {
			warningsByKey.set(
				planItem.key,
				`${planItem.key}: Session could not be loaded`,
			);
			completed += 1;
			options.onProgress?.({ completed, total });
			continue;
		}
		const meta = store.ensureSessionSource(entry);
		workerItems.push({ key: planItem.key, meta, records: entry.records });
	}

	if (workerItems.length > 0) {
		const cpuBudget = Math.min(
			4,
			Math.max(1, os.availableParallelism?.() ?? 2),
		);
		const workerCount =
			workerItems.length >= 16
				? Math.min(cpuBudget, Math.ceil(workerItems.length / 8))
				: 1;
		const shards: ExportWorkerItem[][] = Array.from(
			{ length: workerCount },
			() => [],
		);
		for (const [idx, item] of workerItems.entries()) {
			shards[idx % workerCount]?.push(item);
		}

		await Promise.all(
			shards
				.filter((shard) => shard.length > 0)
				.map((shard) =>
					runWorkerShardWithIsolation(
						shard,
						{
							detail: options.detail,
							includeTimestamps,
							includeTokenStats,
							includeReasoning,
							includeAgentMessages,
							organization,
							pathTemplate: options.pathTemplate,
							signal: options.signal,
							onItemSettled: (title) => {
								completed += 1;
								options.onProgress?.({
									completed: Math.min(completed, total),
									total,
									currentTitle: title,
								});
							},
						},
						rendered,
						warningsByKey,
					),
				),
		);
	}

	if (options.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}

	const entries: Array<{ name: string; content: string }> = [];
	const usedPaths = new Set<string>();
	const rootDirByKey = new Map<string, string>();
	const warnings: string[] = [];

	for (const planItem of plan) {
		const warn = warningsByKey.get(planItem.key);
		if (warn) warnings.push(warn);
		const item = rendered.get(planItem.key);
		if (!item) continue;

		let rawRelative = item.rawRelative;
		if (planItem.parentRootKey !== null) {
			let parentDir = rootDirByKey.get(planItem.parentRootKey);
			if (parentDir === undefined) {
				const parentEntry = store.sessionEntry(planItem.parentRootKey);
				if (parentEntry) {
					const parentRelative = computeExportRelativePath(
						parentEntry.meta,
						parentEntry.records,
						{
							organization,
							pathTemplate: options.pathTemplate,
						},
					);
					parentDir = path.posix.dirname(parentRelative);
				} else {
					parentDir = ".";
				}
				rootDirByKey.set(planItem.parentRootKey, parentDir);
			}
			rawRelative = groupSubagentRelativePath(parentDir, item.rawRelative);
		}

		const finalPath = uniqueRelativePath(usedPaths, rawRelative);
		if (planItem.parentRootKey === null) {
			rootDirByKey.set(planItem.key, path.posix.dirname(finalPath));
		}
		entries.push({
			name: finalPath,
			content: item.content,
		});
	}

	return { entries, total, warnings };
}

export async function buildSessionsBatchZip(options: {
	keys: string[];
	detail: SessionDetailLevel;
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	includeSubagents?: boolean;
	organization?: BatchExportOrganization;
	pathTemplate?: string;
	signal?: AbortSignal;
	onProgress?: (progress: BatchExportProgress) => void;
}): Promise<{
	zipBytes: Uint8Array;
	filename: string;
	filesWritten: number;
	skippedCount: number;
	warnings: string[];
}> {
	const { entries, total, warnings } = await renderBatchSessionEntries(options);
	const zipBytes = createZipArchive(entries);
	const filename = `coding-tokens-export-${timestampSlug()}.zip`;
	return {
		zipBytes,
		filename,
		filesWritten: entries.length,
		skippedCount: Math.max(0, total - entries.length),
		warnings,
	};
}

export async function exportSessionsBatchMarkdown(options: {
	keys: string[];
	detail: SessionDetailLevel;
	includeTimestamps?: boolean;
	includeTokenStats?: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	includeSubagents?: boolean;
	directory?: string;
	asZip?: boolean;
	organization?: BatchExportOrganization;
	pathTemplate?: string;
	signal?: AbortSignal;
	onProgress?: (progress: BatchExportProgress) => void;
}): Promise<BatchSessionExportResult> {
	const baseDirectory = options.directory
		? defaultPlatformPathService.normalize(options.directory)
		: path.join(defaultPlatformPathService.getHomeDir(), "Downloads");
	mkdirSync(baseDirectory, { recursive: true });
	const slug = `coding-tokens-export-${timestampSlug()}`;

	if (options.asZip) {
		const built = await buildSessionsBatchZip(options);
		const zipPath = uniqueExtensionPath(baseDirectory, slug, ".zip");
		writeFileSync(zipPath, built.zipBytes);
		return {
			directory: baseDirectory,
			outputPath: zipPath,
			zipPath,
			filename: path.basename(zipPath),
			bytes: built.zipBytes.byteLength,
			filesWritten: built.filesWritten,
			skippedCount: built.skippedCount,
			warnings: built.warnings,
		};
	}

	const { entries, total, warnings } = await renderBatchSessionEntries(options);
	const exportFolder = uniqueFolderPath(baseDirectory, slug);
	mkdirSync(exportFolder, { recursive: true });
	let totalBytes = 0;
	for (const entry of entries) {
		const dest = path.join(exportFolder, entry.name);
		mkdirSync(path.dirname(dest), { recursive: true });
		writeFileSync(dest, entry.content, "utf8");
		totalBytes += Buffer.byteLength(entry.content, "utf8");
	}
	return {
		directory: exportFolder,
		outputPath: exportFolder,
		filename: path.basename(exportFolder),
		bytes: totalBytes,
		filesWritten: entries.length,
		skippedCount: Math.max(0, total - entries.length),
		warnings,
	};
}
