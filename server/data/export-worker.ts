import { statSync } from "node:fs";
import type { HarnessName } from "@shared/types";
import { HARNESS_LABELS } from "@shared/types";
import {
	createZipArchive,
	filterSessionByTurnRange,
	renderSessionMarkdown,
} from "../../src/exporter";
import { defaultPlatformPathService } from "../../src/platform/paths";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import { readTranscriptSources } from "../../src/transcripts";
import type { TranscriptSession } from "../../src/types";
import {
	type ExportWorkerEvent,
	type ExportWorkerItem,
	type ExportWorkerRequest,
	renderExportSessionItem,
	resolveExportTitle,
	type SingleExportWorkerEvent,
	type SingleExportWorkerRequest,
	safeFilename,
	sessionTimestampWindow,
	type TimestampWindow,
	timestampWindowsOverlap,
	uniqueRelativePath,
} from "./session-export-format";
import { appendAll } from "./totals";

function emitEvent(event: ExportWorkerEvent): void {
	process.stdout.write(`${JSON.stringify(event)}\n`);
}

async function emitSingleEvent(event: SingleExportWorkerEvent): Promise<void> {
	const line = `${JSON.stringify(event)}\n`;
	if (!process.stdout.write(line)) {
		await new Promise<void>((resolve) => {
			process.stdout.once("drain", resolve);
		});
	}
}

function isRegularFileSync(filePath: string): boolean {
	try {
		return statSync(filePath).isFile();
	} catch {
		return false;
	}
}

async function loadSingleParentTranscript(
	item: ExportWorkerItem,
): Promise<
	{ ok: true; session: TranscriptSession } | { ok: false; error: string }
> {
	const { meta, records } = item;
	const provider = defaultHarnessRegistry.get(meta.harness);
	const resolvedFiles = provider?.resolveSessionFiles
		? provider.resolveSessionFiles(defaultPlatformPathService, meta.sessionId)
		: [];
	const trackedPaths = new Set<string>(resolvedFiles);
	if (meta.source?.path) trackedPaths.add(meta.source.path);

	if (
		provider?.readTranscripts &&
		meta.source?.kind === "file" &&
		meta.harness !== "opencode"
	) {
		try {
			const targetFiles = new Set<string>(resolvedFiles);
			if (isRegularFileSync(meta.source.path)) {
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
					session.usageRecords = records;
					return { ok: true, session };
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
				session.usageRecords = records;
				return { ok: true, session };
			}
		} catch {}
	}

	const harnessLabel =
		provider?.metadata.displayName ??
		HARNESS_LABELS[meta.harness] ??
		meta.harness;
	if (!trackedPaths.size) {
		return {
			ok: false,
			error: `${harnessLabel}: no transcript file was found`,
		};
	}

	const results = readTranscriptSources([meta.harness], {
		[meta.harness]: trackedPaths,
	});
	const result = results[0];
	const session = result?.sessions.find(
		(candidate) => candidate.sessionId === meta.sessionId,
	);
	if (!session) {
		return {
			ok: false,
			error: `${harnessLabel}: transcript could not be read`,
		};
	}
	session.usageRecords = records;
	return { ok: true, session };
}

function resolveBatchTargets(
	harness: HarnessName,
	items: readonly ExportWorkerItem[],
): Set<string> {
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
		if (!provider?.resolveSessionFilesBatch && provider?.resolveSessionFiles) {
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
	return targetFiles;
}

async function loadChunkTranscripts(
	harness: HarnessName,
	items: readonly ExportWorkerItem[],
): Promise<{
	bySessionId: Map<string, TranscriptSession>;
	warnings: string[];
}> {
	const provider = defaultHarnessRegistry.get(harness);
	const targetFiles = resolveBatchTargets(harness, items);
	const bySessionId = new Map<string, TranscriptSession>();
	const warnings: string[] = [];

	if (provider?.readTranscripts) {
		try {
			const batch = await provider.readTranscripts(
				defaultPlatformPathService,
				targetFiles.size ? targetFiles : undefined,
			);
			appendAll(warnings, batch.warnings);
			for (const sess of batch.sessions) {
				bySessionId.set(sess.sessionId, sess);
			}
			return { bySessionId, warnings };
		} catch (error) {
			warnings.push(error instanceof Error ? error.message : String(error));
		}
	}

	if (targetFiles.size) {
		const res = readTranscriptSources([harness], {
			[harness]: targetFiles,
		})[0];
		if (res) {
			appendAll(warnings, res.warnings);
			for (const sess of res.sessions) {
				bySessionId.set(sess.sessionId, sess);
			}
			return { bySessionId, warnings };
		}
	}

	// Per-session fallback when batch file resolution wasn't available
	if (provider) {
		for (const item of items) {
			try {
				const sess = await provider.readTranscript(
					defaultPlatformPathService,
					item.meta.sessionId,
				);
				if (sess) bySessionId.set(item.meta.sessionId, sess);
			} catch {}
		}
	}
	return { bySessionId, warnings };
}

async function runSingleExportWorker(
	request: SingleExportWorkerRequest,
): Promise<void> {
	try {
		await runSingleExportWorkerBody(request);
	} catch (error) {
		await emitSingleEvent({
			type: "error",
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

async function runSingleExportWorkerBody(
	request: SingleExportWorkerRequest,
): Promise<void> {
	const total = 1 + request.subagents.length;
	const loaded = await loadSingleParentTranscript(request.parent);
	if (!loaded.ok) {
		await emitSingleEvent({ type: "error", error: loaded.error });
		return;
	}

	const { meta, records } = request.parent;
	const session = loaded.session;
	session.usageRecords = records;
	session.isSubagent = session.isSubagent || meta.isSubagent;
	session.isReview = session.isReview || meta.isReview;
	session.parentSessionId ??= meta.parentSessionId ?? null;
	session.title = resolveExportTitle(
		meta.title,
		session.title,
		session.harness,
	);

	const parentTitle = session.title.replace(/\s+/gu, " ").trim().slice(0, 80);
	const hasTurnRange =
		request.turnStart !== undefined || request.turnEnd !== undefined;
	const filtered = hasTurnRange
		? filterSessionByTurnRange(session, {
				start: request.turnStart,
				end: request.turnEnd,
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
		detail: request.detail,
		includeTimestamps: request.includeTimestamps,
		includeTokenStats: request.includeTokenStats,
		includeReasoning: request.includeReasoning,
		includeAgentMessages: request.includeAgentMessages,
		turnStart: request.turnStart,
		turnEnd: request.turnEnd,
	});
	if (!markdown) {
		await emitSingleEvent({
			type: "error",
			error: hasTurnRange
				? "No messages in the selected turn range at this detail level"
				: "No messages at this detail level",
		});
		return;
	}

	let completed = 1;
	await emitSingleEvent({
		type: "progress",
		completed,
		total,
		currentTitle: parentTitle || undefined,
	});

	const base = `${safeFilename(session.title ?? session.sessionId)}-${safeFilename(
		session.sessionId,
	).slice(-8)}${turnSuffix}`;
	const filename = `${base}.md`;
	const subagents: Array<{ filename: string; markdown: string }> = [];

	if (request.subagents.length > 0) {
		const usedNames = new Set<string>();
		let index = 0;
		while (index < request.subagents.length) {
			const first = request.subagents[index];
			if (!first) break;
			const harness = first.meta.harness;
			const maxChunk = harness === "opencode" ? request.subagents.length : 8;
			const chunk: ExportWorkerItem[] = [];
			while (
				index < request.subagents.length &&
				chunk.length < maxChunk &&
				request.subagents[index]?.meta.harness === harness
			) {
				const nextItem = request.subagents[index];
				if (nextItem) chunk.push(nextItem);
				index += 1;
			}

			const provider = defaultHarnessRegistry.get(harness);
			const { bySessionId } = await loadChunkTranscripts(harness, chunk);

			for (const subItem of chunk) {
				let subSession = bySessionId.get(subItem.meta.sessionId);
				if (!subSession && provider) {
					try {
						subSession =
							(await provider.readTranscript(
								defaultPlatformPathService,
								subItem.meta.sessionId,
							)) ?? undefined;
					} catch {}
				}

				const fallbackTitle = subItem.meta.title
					?.replace(/\s+/gu, " ")
					.trim()
					.slice(0, 80);
				let currentTitle = fallbackTitle;

				if (subSession) {
					let include = true;
					if (hasTurnRange && request.scopeSubagentsToRange) {
						const subWindow = sessionTimestampWindow(
							subSession,
							subItem.records,
							subItem.meta.startedAt,
						);
						if (!timestampWindowsOverlap(rangeWindow, subWindow)) {
							include = false;
						}
					}

					if (include) {
						subSession.usageRecords = subItem.records;
						subSession.isSubagent =
							subSession.isSubagent || subItem.meta.isSubagent;
						subSession.isReview = subSession.isReview || subItem.meta.isReview;
						subSession.parentSessionId ??= subItem.meta.parentSessionId ?? null;
						subSession.title = resolveExportTitle(
							subItem.meta.title,
							subSession.title,
							subSession.harness,
						);
						currentTitle =
							subSession.title.replace(/\s+/gu, " ").trim().slice(0, 80) ||
							fallbackTitle;
						const subMarkdown = renderSessionMarkdown(subSession, {
							detail: request.detail,
							includeTimestamps: request.includeTimestamps,
							includeTokenStats: request.includeTokenStats,
							includeReasoning: request.includeReasoning,
							includeAgentMessages: request.includeAgentMessages,
						});
						if (subMarkdown) {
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

				completed += 1;
				await emitSingleEvent({
					type: "progress",
					completed: Math.min(completed, total),
					total,
					currentTitle: currentTitle || undefined,
				});
			}
		}
	}

	let zipBase64: string | undefined;
	let zipBytesLength: number | undefined;
	if (request.buildZip && subagents.length > 0) {
		const zipBytes = createZipArchive([
			{ name: filename, content: markdown },
			...subagents.map((sub) => ({
				name: `subagents/${sub.filename}`,
				content: sub.markdown,
			})),
		]);
		zipBytesLength = zipBytes.byteLength;
		zipBase64 = Buffer.from(zipBytes).toString("base64");
	}

	await emitSingleEvent({
		type: "result",
		filename,
		markdown,
		subagents,
		...(zipBase64 !== undefined ? { zipBase64, zipBytesLength } : {}),
	});
}

/**
 * Execute batch or single-session export work in an isolated OS process reading
 * request JSON from stdin and streaming NDJSON progress/entry lines to stdout.
 */
export async function runBatchExportWorker(): Promise<void> {
	const raw = await Bun.stdin.text();
	if (!raw.trim()) return;
	const request = JSON.parse(raw) as ExportWorkerRequest;
	if (request.mode === "single") {
		try {
			await runSingleExportWorker(request);
		} catch (error) {
			await emitSingleEvent({
				type: "error",
				error: error instanceof Error ? error.message : String(error),
			});
		}
		return;
	}
	const byHarness = new Map<HarnessName, ExportWorkerItem[]>();
	for (const item of request.items) {
		const list = byHarness.get(item.meta.harness) ?? [];
		list.push(item);
		byHarness.set(item.meta.harness, list);
	}

	for (const [harness, harnessItems] of byHarness) {
		const provider = defaultHarnessRegistry.get(harness);
		const harnessLabel =
			provider?.metadata.displayName ?? HARNESS_LABELS[harness] ?? harness;
		// OpenCode shares one SQLite database across sessions; read in one batch.
		// File-per-session harnesses stream every ~8 sessions for fine progress & isolation.
		const chunkSize = harness === "opencode" ? harnessItems.length : 8;
		for (let offset = 0; offset < harnessItems.length; offset += chunkSize) {
			const chunk = harnessItems.slice(offset, offset + chunkSize);
			const { bySessionId, warnings } = await loadChunkTranscripts(
				harness,
				chunk,
			);
			for (const item of chunk) {
				const currentTitle = item.meta.title
					?.replace(/\s+/gu, " ")
					.trim()
					.slice(0, 80);
				const session = bySessionId.get(item.meta.sessionId);
				if (!session) {
					emitEvent({
						type: "miss",
						key: item.key,
						warning: `${item.key}: ${warnings.at(-1) ?? `${harnessLabel}: transcript could not be read`}`,
						currentTitle,
					});
					continue;
				}
				try {
					const rendered = renderExportSessionItem(item, session, {
						detail: request.detail,
						includeTimestamps: request.includeTimestamps,
						includeTokenStats: request.includeTokenStats,
						includeReasoning: request.includeReasoning,
						includeAgentMessages: request.includeAgentMessages,
						organization: request.organization,
						pathTemplate: request.pathTemplate,
					});
					if (!rendered.content) {
						emitEvent({
							type: "miss",
							key: item.key,
							warning: "",
							currentTitle: rendered.currentTitle || currentTitle,
						});
					} else {
						emitEvent({
							type: "item",
							key: item.key,
							rawRelative: rendered.rawRelative,
							content: rendered.content,
							currentTitle: rendered.currentTitle || currentTitle,
						});
					}
				} catch (error) {
					emitEvent({
						type: "miss",
						key: item.key,
						warning: `${item.key}: ${error instanceof Error ? error.message : String(error)}`,
						currentTitle,
					});
				}
			}
		}
	}
}

if (import.meta.main) {
	await runBatchExportWorker();
}
