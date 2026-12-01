import type {
	CustomModelPriceRule,
	HarnessName,
	SourceResult,
	UsageRecord,
} from "@shared/types";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { applyPricingToRecords } from "../../src/pricing/engine";
import type { Catalog } from "../../src/pricing/modelsdev";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import type {
	HarnessProvider,
	SessionDiscoveryItem,
} from "../../src/providers/types";
import { extractSearchText } from "../../src/services/transcripts";
import { extractHarnessSearchTexts } from "../../src/transcripts";
import type { TranscriptSession } from "../../src/types";
import { buildCatalogFromBatch, type SessionMeta } from "./catalog";
import { appendAll, sessionKey } from "./totals";
import { resolveWorkerCommand } from "./worker-command";

export type ParseJobMode = "batch" | "full";

export interface ParseJobRequest {
	jobId: string;
	harness: HarnessName;
	mode: ParseJobMode;
	items: SessionDiscoveryItem[];
}

export interface ParseJobResult {
	jobId: string;
	harness: HarnessName;
	mode: ParseJobMode;
	available: boolean;
	sessionIds: string[];
	records: UsageRecord[];
	messages: Array<[string, number]>;
	texts: Array<[string, string]>;
	catalogEntries: Array<[string, SessionMeta]>;
	discoveredItems: SessionDiscoveryItem[];
	warnings: string[];
}

export type ParseWorkerInMessage =
	| {
			type: "init";
			catalog: Catalog | null;
			rules: Record<string, CustomModelPriceRule>;
	  }
	| ({ type: "job" } & ParseJobRequest)
	| { type: "shutdown" };

export type ParseWorkerOutMessage =
	| { type: "ready" }
	| ({ type: "result" } & ParseJobResult)
	| { type: "error"; jobId: string; harness: HarnessName; error: string };

async function runBatchParseJob(
	provider: HarnessProvider,
	request: ParseJobRequest,
	catalog: Catalog | null,
	rules: Record<string, CustomModelPriceRule>,
): Promise<ParseJobResult> {
	const { harness, items } = request;
	const label = provider.metadata.displayName;
	const records: UsageRecord[] = [];
	const messages = new Map<string, number>();
	const warnings: string[] = [];
	const sessionIds = new Set<string>();
	for (const item of items) {
		sessionIds.add(item.sessionId);
	}

	for (const item of items) {
		try {
			const single = await provider.readUsage(defaultPlatformPathService, item);
			appendAll(records, single.records);
			appendAll(warnings, single.warnings);
			for (const [sid, count] of single.messages) {
				messages.set(sid, count);
			}
		} catch (err) {
			warnings.push(
				`Failed reading ${label} (${item.sessionId}): ${String(err)}`,
			);
		}
	}

	if (records.length > 0) {
		applyPricingToRecords(records, { catalog, rules });
	}

	const texts = new Map<string, string>();
	const parsedSessions: TranscriptSession[] = [];
	if (harness === "opencode") {
		// Query OpenCode transcripts per sessionId so we hit indexed session_id
		// columns instead of loading the entire database into memory.
		for (const sid of sessionIds) {
			try {
				const sess = await provider.readTranscript(
					defaultPlatformPathService,
					sid,
				);
				if (sess) {
					const text = extractSearchText(sess);
					if (text) texts.set(sess.sessionId, text);
					parsedSessions.push({
						...sess,
						items: sess.items.slice(0, 8),
					});
				}
			} catch {}
		}
	} else {
		const targetFiles = new Set<string>();
		if (sessionIds.size > 0 && provider.resolveSessionFilesBatch) {
			const batched = provider.resolveSessionFilesBatch(
				defaultPlatformPathService,
				sessionIds,
			);
			for (const files of batched.values()) {
				for (const fp of files) targetFiles.add(fp);
			}
		}
		for (const item of items) {
			if (!provider.resolveSessionFilesBatch && provider.resolveSessionFiles) {
				for (const fp of provider.resolveSessionFiles(
					defaultPlatformPathService,
					item.sessionId,
				)) {
					targetFiles.add(fp);
				}
			}
			targetFiles.add(item.filePath);
		}

		if (items.length > 0 && provider.readTranscripts) {
			try {
				const tRes = await provider.readTranscripts(
					defaultPlatformPathService,
					targetFiles,
				);
				for (const sess of tRes.sessions) {
					if (!sessionIds.has(sess.sessionId)) continue;
					const text = extractSearchText(sess);
					if (text) texts.set(sess.sessionId, text);
					parsedSessions.push({
						...sess,
						items: sess.items.slice(0, 8),
					});
				}
			} catch {}
		} else if (items.length > 0) {
			for (const sid of sessionIds) {
				try {
					const sess = await provider.readTranscript(
						defaultPlatformPathService,
						sid,
					);
					if (sess) {
						const text = extractSearchText(sess);
						if (text) texts.set(sess.sessionId, text);
						parsedSessions.push({
							...sess,
							items: sess.items.slice(0, 8),
						});
					}
				} catch {}
			}
		}
	}

	const changedFiles = new Set(items.map((item) => item.filePath));
	let metadata:
		| Awaited<ReturnType<NonNullable<HarnessProvider["readCatalogMetadata"]>>>
		| undefined;
	if (provider.readCatalogMetadata) {
		try {
			metadata = await provider.readCatalogMetadata(
				defaultPlatformPathService,
				{
					targetSessionIds: sessionIds,
					targetFiles: changedFiles,
				},
			);
		} catch {}
	}
	const harnessCat =
		sessionIds.size > 0
			? buildCatalogFromBatch({
					harness,
					records,
					discovered: items,
					sessions: parsedSessions,
					metadata,
				})
			: { entries: new Map<string, SessionMeta>(), warnings: [] };
	appendAll(warnings, harnessCat.warnings);

	// Keep catalog entries keyed to this batch's sessionIds only.
	const catalogEntries: Array<[string, SessionMeta]> = [];
	for (const sid of sessionIds) {
		const key = sessionKey({ harness, sessionId: sid });
		const meta = harnessCat.entries.get(key);
		if (meta) catalogEntries.push([key, meta]);
	}

	return {
		jobId: request.jobId,
		harness,
		mode: "batch",
		available: items.length > 0,
		sessionIds: [...sessionIds],
		records,
		messages: [...messages.entries()],
		texts: [...texts.entries()],
		catalogEntries,
		discoveredItems: items,
		warnings,
	};
}

async function runFullParseJob(
	provider: HarnessProvider,
	request: ParseJobRequest,
	catalog: Catalog | null,
	rules: Record<string, CustomModelPriceRule>,
): Promise<ParseJobResult> {
	const { harness, items } = request;
	const label = provider.metadata.displayName;

	let result: SourceResult;
	try {
		result = await provider.readUsage(defaultPlatformPathService);
	} catch (err) {
		result = {
			harness,
			available: false,
			records: [],
			warnings: [`Failed reading usage for ${label}: ${String(err)}`],
			messages: new Map(),
		};
	}

	if (result.records.length > 0) {
		applyPricingToRecords(result.records, { catalog, rules });
	}

	const texts = new Map<string, string>();
	const parsedSessions: TranscriptSession[] = [];
	if (provider.readTranscripts) {
		try {
			const tRes = await provider.readTranscripts(defaultPlatformPathService);
			for (const sess of tRes.sessions) {
				const text = extractSearchText(sess);
				if (text) texts.set(sess.sessionId, text);
				parsedSessions.push({
					...sess,
					items: sess.items.slice(0, 8),
				});
			}
		} catch {}
	} else {
		try {
			for (const [sid, body] of extractHarnessSearchTexts(harness)) {
				texts.set(sid, body);
			}
		} catch {}
	}

	let metadata:
		| Awaited<ReturnType<NonNullable<HarnessProvider["readCatalogMetadata"]>>>
		| undefined;
	if (provider.readCatalogMetadata) {
		try {
			metadata = await provider.readCatalogMetadata(defaultPlatformPathService);
		} catch {}
	}
	const harnessCat = buildCatalogFromBatch({
		harness,
		records: result.records,
		discovered: items,
		sessions: parsedSessions,
		metadata,
	});
	const warnings = [...result.warnings, ...harnessCat.warnings];
	const sessionIds = new Set<string>();
	for (const item of items) sessionIds.add(item.sessionId);
	for (const rec of result.records) sessionIds.add(rec.sessionId);

	return {
		jobId: request.jobId,
		harness,
		mode: "full",
		available: result.available,
		sessionIds: [...sessionIds],
		records: result.records,
		messages: [...result.messages.entries()],
		texts: [...texts.entries()],
		catalogEntries: [...harnessCat.entries.entries()],
		discoveredItems: items,
		warnings,
	};
}

export async function executeParseJob(
	request: ParseJobRequest,
	catalog: Catalog | null,
	rules: Record<string, CustomModelPriceRule>,
): Promise<ParseJobResult> {
	const provider = defaultHarnessRegistry.get(request.harness);
	if (!provider) {
		throw new Error(`Unknown harness: ${request.harness}`);
	}
	if (request.mode === "batch") {
		return runBatchParseJob(provider, request, catalog, rules);
	}
	return runFullParseJob(provider, request, catalog, rules);
}

interface WorkerSlot {
	id: number;
	proc: ReturnType<typeof Bun.spawn>;
	busy: boolean;
	ready: Promise<void>;
	activeJob: {
		jobId: string;
		resolve: (result: ParseJobResult) => void;
		reject: (err: Error) => void;
	} | null;
}

export class ParseWorkerPool {
	private readonly workers: WorkerSlot[] = [];
	private readonly queue: Array<{
		request: ParseJobRequest;
		resolve: (result: ParseJobResult) => void;
		reject: (err: Error) => void;
	}> = [];
	private closed = false;
	private cancelled = false;
	private activeCount = 0;

	constructor(
		private readonly size: number,
		private readonly catalog: Catalog | null,
		private readonly rules: Record<string, CustomModelPriceRule>,
	) {}

	get activeWorkers(): number {
		return this.activeCount;
	}

	private spawnWorker(id: number): WorkerSlot | null {
		let command: string[];
		try {
			command = resolveWorkerCommand("parse-worker.ts");
		} catch {
			return null;
		}

		let resolveReady!: () => void;
		const ready = new Promise<void>((resolve) => {
			resolveReady = resolve;
		});

		const slot: WorkerSlot = {
			id,
			proc: null as unknown as ReturnType<typeof Bun.spawn>,
			busy: false,
			ready,
			activeJob: null,
		};

		const proc = Bun.spawn(command, {
			env: {
				...process.env,
				CODING_TOKENS_WORKER: "parse-worker",
			},
			stdout: "ignore",
			stderr: "pipe",
			ipc: (rawMessage: unknown) => {
				const msg = rawMessage as ParseWorkerOutMessage;
				if (msg.type === "ready") {
					resolveReady();
					return;
				}
				const job = slot.activeJob;
				if (!job || msg.jobId !== job.jobId) return;
				slot.activeJob = null;
				slot.busy = false;
				this.activeCount = Math.max(0, this.activeCount - 1);
				if (msg.type === "result") {
					job.resolve(msg);
				} else if (msg.type === "error") {
					job.reject(new Error(msg.error));
				}
				this.pump();
			},
		});

		slot.proc = proc;
		void proc.exited.then((code) => {
			resolveReady();
			if (slot.activeJob) {
				const job = slot.activeJob;
				slot.activeJob = null;
				slot.busy = false;
				this.activeCount = Math.max(0, this.activeCount - 1);
				job.reject(
					this.cancelled
						? new DOMException("Sync cancelled", "AbortError")
						: new Error(`Parse worker ${id} exited with code ${code}`),
				);
			}
			this.pump();
		});

		proc.send({
			type: "init",
			catalog: this.catalog,
			rules: this.rules,
		} satisfies ParseWorkerInMessage);

		return slot;
	}

	start(): boolean {
		const count = Math.max(1, this.size);
		for (let i = 0; i < count; i += 1) {
			const slot = this.spawnWorker(i);
			if (!slot) {
				this.cancel();
				return false;
			}
			this.workers.push(slot);
		}
		return this.workers.length > 0;
	}

	private pump(): void {
		if (this.closed || this.cancelled) return;
		for (const slot of this.workers) {
			if (slot.busy || slot.proc.killed) continue;
			const next = this.queue.shift();
			if (!next) return;
			slot.busy = true;
			this.activeCount += 1;
			slot.activeJob = {
				jobId: next.request.jobId,
				resolve: next.resolve,
				reject: next.reject,
			};
			void slot.ready.then(() => {
				if (this.closed || this.cancelled || slot.proc.killed) {
					if (slot.activeJob?.jobId === next.request.jobId) {
						slot.activeJob = null;
						slot.busy = false;
						this.activeCount = Math.max(0, this.activeCount - 1);
						next.reject(new DOMException("Sync cancelled", "AbortError"));
					}
					return;
				}
				try {
					slot.proc.send({
						type: "job",
						...next.request,
					} satisfies ParseWorkerInMessage);
				} catch (err) {
					slot.activeJob = null;
					slot.busy = false;
					this.activeCount = Math.max(0, this.activeCount - 1);
					next.reject(err instanceof Error ? err : new Error(String(err)));
				}
			});
		}
	}

	run(request: ParseJobRequest): Promise<ParseJobResult> {
		if (this.closed || this.cancelled) {
			return Promise.reject(new DOMException("Sync cancelled", "AbortError"));
		}
		return new Promise<ParseJobResult>((resolve, reject) => {
			this.queue.push({ request, resolve, reject });
			this.pump();
		});
	}

	cancel(): void {
		this.cancelled = true;
		while (this.queue.length > 0) {
			const item = this.queue.shift();
			item?.reject(new DOMException("Sync cancelled", "AbortError"));
		}
		for (const slot of this.workers) {
			if (slot.activeJob) {
				const job = slot.activeJob;
				slot.activeJob = null;
				slot.busy = false;
				job.reject(new DOMException("Sync cancelled", "AbortError"));
			}
			try {
				slot.proc.kill();
			} catch {}
		}
		this.activeCount = 0;
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		while (this.queue.length > 0) {
			const item = this.queue.shift();
			item?.reject(new DOMException("Worker pool closed", "AbortError"));
		}
		const exits: Promise<number>[] = [];
		for (const slot of this.workers) {
			try {
				slot.proc.send({ type: "shutdown" } satisfies ParseWorkerInMessage);
			} catch {
				try {
					slot.proc.kill();
				} catch {}
			}
			exits.push(slot.proc.exited.catch(() => 0));
		}
		await Promise.race([
			Promise.all(exits),
			new Promise((resolve) => setTimeout(resolve, 1000)),
		]);
		for (const slot of this.workers) {
			if (!slot.proc.killed && slot.proc.exitCode === null) {
				try {
					slot.proc.kill();
				} catch {}
			}
		}
		this.activeCount = 0;
	}
}

export async function runParseWorker(): Promise<void> {
	let catalog: Catalog | null = null;
	let rules: Record<string, CustomModelPriceRule> = {};

	await new Promise<void>((resolve) => {
		const onMessage = async (rawMessage: unknown) => {
			const msg = rawMessage as ParseWorkerInMessage;
			if (msg.type === "init") {
				catalog = msg.catalog;
				rules = msg.rules;
				process.send?.({ type: "ready" } satisfies ParseWorkerOutMessage);
				return;
			}
			if (msg.type === "shutdown") {
				process.off("message", onMessage);
				resolve();
				return;
			}
			if (msg.type === "job") {
				try {
					const result = await executeParseJob(msg, catalog, rules);
					process.send?.({
						type: "result",
						...result,
					} satisfies ParseWorkerOutMessage);
				} catch (err) {
					process.send?.({
						type: "error",
						jobId: msg.jobId,
						harness: msg.harness,
						error: err instanceof Error ? err.message : String(err),
					} satisfies ParseWorkerOutMessage);
				}
			}
		};
		process.on("message", onMessage);
	});
}

if (import.meta.main) {
	await runParseWorker();
}
