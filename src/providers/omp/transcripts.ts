import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { parsePiTranscriptFile } from "../pi/parser";
import {
	discoverOmpEntries,
	findOmpEntryForSession,
	isOmpAvailable,
} from "./discovery";

export function readOmpSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const entry = findOmpEntryForSession(paths, sessionId);
	if (!entry) return null;
	return parsePiTranscriptFile(entry.filePath, "omp", {
		forcedIsSubagent: entry.context.forcedIsSubagent,
		forcedParentSessionId: entry.context.forcedParentSessionId,
		forcedSubagentRole: entry.context.forcedSubagentRole,
		parentCache: new Map<string, string | null>(),
	});
}

export function readOmpTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverOmpEntries(paths);
	const parentCache = new Map<string, string | null>();
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (targetFiles && !targetFiles.has(entry.filePath)) continue;
		try {
			const built = parsePiTranscriptFile(entry.filePath, "omp", {
				forcedIsSubagent: entry.context.forcedIsSubagent,
				forcedParentSessionId: entry.context.forcedParentSessionId,
				forcedSubagentRole: entry.context.forcedSubagentRole,
				parentCache,
			});
			if (built) sessions.push(built);
		} catch (err) {
			warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return {
		harness: "omp",
		available: isOmpAvailable(paths),
		sessions,
		warnings,
	};
}
