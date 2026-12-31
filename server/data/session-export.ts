import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { access, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
	BatchExportOrganization,
	BatchSessionExportResult,
	SessionDetailLevel,
	SessionExportOptions,
	SessionExportResult,
} from "@shared/types";
import { createZipArchive } from "../../src/exporter";
import { defaultPlatformPathService } from "../../src/platform/paths";
import {
	type BatchExportWorkerRequest,
	collectDescendantSubagentKeys,
	computeExportRelativePath,
	type ExportWorkerEvent,
	type ExportWorkerItem,
	groupSubagentRelativePath,
	planBatchExportKeys,
	resolveExportTitle,
	type SingleExportWorkerEvent,
	type SingleExportWorkerRequest,
	sessionTimestampWindow,
	type TimestampWindow,
	timestampWindowsOverlap,
	uniqueRelativePath,
} from "./session-export-format";
import { store } from "./store";
import { resolveWorkerCommand } from "./worker-command";

export type { SessionExportResult, TimestampWindow };
export { sessionTimestampWindow, timestampWindowsOverlap };

export interface SingleExportProgress {
	completed: number;
	total: number;
	currentTitle?: string;
}

export interface SingleSessionExportExecutionOptions
	extends SessionExportOptions {
	signal?: AbortSignal;
	onProgress?: (progress: SingleExportProgress) => void;
	buildZip?: boolean;
}

export interface RenderedSingleSessionExport {
	filename: string;
	markdown: string;
	subagents: Array<{ filename: string; markdown: string }>;
	zipBase64?: string;
	zipBytesLength?: number;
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

function uniqueFolderPath(directory: string, base: string): string {
	let candidate = path.join(directory, base);
	let index = 2;
	while (existsSync(candidate)) {
		candidate = path.join(directory, `${base}-${index}`);
		index += 1;
	}
	return candidate;
}

async function pathExists(candidate: string): Promise<boolean> {
	try {
		await access(candidate);
		return true;
	} catch {
		return false;
	}
}

async function uniquePathAsync(
	directory: string,
	base: string,
): Promise<string> {
	let candidate = path.join(directory, `${base}.md`);
	let index = 2;
	while (await pathExists(candidate)) {
		candidate = path.join(directory, `${base}-${index}.md`);
		index += 1;
	}
	return candidate;
}

async function uniqueFolderPathAsync(
	directory: string,
	base: string,
): Promise<string> {
	let candidate = path.join(directory, base);
	let index = 2;
	while (await pathExists(candidate)) {
		candidate = path.join(directory, `${base}-${index}`);
		index += 1;
	}
	return candidate;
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

async function runSingleSessionExportWorker(
	payload: SingleExportWorkerRequest,
	options?: {
		signal?: AbortSignal;
		onProgress?: (progress: SingleExportProgress) => void;
	},
): Promise<RenderedSingleSessionExport> {
	if (options?.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}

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

	const decoder = new TextDecoder();
	let buffer = "";
	let stderrTail = "";
	let workerResult: RenderedSingleSessionExport | null = null;
	let workerError: string | null = null;

	const processLine = (line: string) => {
		if (!line.trim()) return;
		resetWatchdog();
		const event = JSON.parse(line) as SingleExportWorkerEvent;
		if (event.type === "progress") {
			options?.onProgress?.({
				completed: event.completed,
				total: event.total,
				currentTitle: event.currentTitle,
			});
		} else if (event.type === "result") {
			workerResult = {
				filename: event.filename,
				markdown: event.markdown,
				subagents: event.subagents,
				...(event.zipBase64 !== undefined
					? { zipBase64: event.zipBase64 }
					: {}),
				...(event.zipBytesLength !== undefined
					? { zipBytesLength: event.zipBytesLength }
					: {}),
			};
		} else if (event.type === "error") {
			workerError = event.error;
		}
	};

	return await new Promise<RenderedSingleSessionExport>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			if (watchdog) {
				clearTimeout(watchdog);
				watchdog = null;
			}
			options?.signal?.removeEventListener("abort", onAbort);
		};

		const onAbort = () => {
			killWorker();
			if (!settled) {
				settled = true;
				cleanup();
				reject(new DOMException("Export cancelled", "AbortError"));
			}
		};

		if (options?.signal?.aborted) {
			onAbort();
			return;
		}
		options?.signal?.addEventListener("abort", onAbort, { once: true });

		proc.stdout?.on("data", (chunk: Buffer | string) => {
			if (options?.signal?.aborted) {
				onAbort();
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

		proc.stderr?.on("data", (chunk: Buffer | string) => {
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			if (stderrTail.length < 4096) {
				stderrTail += text.slice(0, 4096 - stderrTail.length);
			}
		});

		proc.on("error", (err) => {
			cleanup();
			if (!settled) {
				settled = true;
				reject(err);
			}
		});

		proc.on("close", (code) => {
			cleanup();
			if (settled) return;
			if (options?.signal?.aborted) {
				settled = true;
				reject(new DOMException("Export cancelled", "AbortError"));
				return;
			}
			try {
				const tail = (buffer + decoder.decode()).trim();
				if (tail) processLine(tail);
			} catch (err) {
				settled = true;
				reject(err);
				return;
			}
			settled = true;
			if (workerResult) {
				resolve(workerResult);
				return;
			}
			if (workerError) {
				reject(new Error(workerError));
				return;
			}
			if (stalled) {
				reject(new Error("Session export timed out in isolated worker"));
				return;
			}
			reject(
				new Error(
					stderrTail.trim() ||
						`Session export worker exited with code ${code ?? 1}`,
				),
			);
		});

		if (proc.stdin) {
			proc.stdin.on("error", () => {
				// Ignore broken pipe if worker exits early.
			});
			proc.stdin.end(JSON.stringify(payload));
		}
	});
}

export async function renderSingleSessionExport(
	key: string,
	detail: SessionDetailLevel,
	options?: SingleSessionExportExecutionOptions,
): Promise<RenderedSingleSessionExport> {
	validateTurnRangeOptions(options?.turnStart, options?.turnEnd);
	if (options?.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}
	await store.ensureHydrated();
	if (options?.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}
	const entry = store.sessionEntry(key);
	if (!entry) {
		throw new Error("Session not found");
	}
	const meta = store.ensureSessionSource(entry);
	const parent: ExportWorkerItem = {
		key,
		meta,
		records: entry.records,
	};

	const subagents: ExportWorkerItem[] = [];
	if (options?.includeSubagents) {
		const descendantKeys = collectDescendantSubagentKeys(
			key,
			store.catalogEntries(),
		);
		for (const subKey of descendantKeys) {
			const subEntry = store.sessionEntry(subKey);
			if (!subEntry) continue;
			const subMeta = store.ensureSessionSource(subEntry);
			subagents.push({
				key: subKey,
				meta: subMeta,
				records: subEntry.records,
			});
		}
	}

	const initialTitle = resolveExportTitle(meta.title, undefined, meta.harness)
		.replace(/\s+/gu, " ")
		.trim()
		.slice(0, 80);
	options?.onProgress?.({
		completed: 0,
		total: 1 + subagents.length,
		currentTitle: initialTitle || undefined,
	});

	return await runSingleSessionExportWorker(
		{
			mode: "single",
			parent,
			subagents,
			detail,
			includeTimestamps: options?.includeTimestamps ?? true,
			includeTokenStats: options?.includeTokenStats ?? false,
			includeReasoning: options?.includeReasoning,
			includeAgentMessages: options?.includeAgentMessages,
			scopeSubagentsToRange: options?.scopeSubagentsToRange !== false,
			turnStart: options?.turnStart,
			turnEnd: options?.turnEnd,
			buildZip: options?.buildZip,
		},
		{
			signal: options?.signal,
			onProgress: options?.onProgress,
		},
	);
}

export async function exportSessionMarkdown(
	key: string,
	detail: SessionDetailLevel,
	directory?: string,
	options?: SingleSessionExportExecutionOptions,
): Promise<SessionExportResult> {
	const { filename, markdown, subagents } = await renderSingleSessionExport(
		key,
		detail,
		options,
	);
	if (options?.signal?.aborted) {
		throw new DOMException("Export cancelled", "AbortError");
	}
	const base = filename.replace(/\.md$/u, "");
	const targetDirectory = directory
		? defaultPlatformPathService.normalize(directory)
		: path.join(defaultPlatformPathService.getHomeDir(), "Downloads");
	await mkdir(targetDirectory, { recursive: true });

	if (subagents.length > 0) {
		const bundleDir = await uniqueFolderPathAsync(targetDirectory, base);
		await mkdir(bundleDir, { recursive: true });
		const destination = await uniquePathAsync(bundleDir, base);
		await writeFile(destination, markdown, "utf8");
		let totalBytes = Buffer.byteLength(markdown, "utf8");
		let subagentCount = 0;

		const subagentsDir = path.join(bundleDir, "subagents");
		await mkdir(subagentsDir, { recursive: true });
		for (const sub of subagents) {
			if (options?.signal?.aborted) {
				throw new DOMException("Export cancelled", "AbortError");
			}
			const subBase = sub.filename.replace(/\.md$/u, "");
			const subDest = await uniquePathAsync(subagentsDir, subBase);
			await writeFile(subDest, sub.markdown, "utf8");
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

	const destination = await uniquePathAsync(targetDirectory, base);
	await writeFile(destination, markdown, "utf8");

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
	const payload: BatchExportWorkerRequest = {
		mode: "batch",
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
