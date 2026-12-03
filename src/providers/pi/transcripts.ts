import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import {
	discoverPiEntries,
	findPiFileForSession,
	isPiAvailable,
} from "./discovery";
import { parsePiTranscriptFile } from "./parser";

export function readPiSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const filePath = findPiFileForSession(paths, sessionId);
	if (!filePath) return null;
	return parsePiTranscriptFile(filePath, "pi", {
		parentCache: new Map<string, string | null>(),
	});
}

export function readPiTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const entries = discoverPiEntries(paths);
	const parentCache = new Map<string, string | null>();
	const sessions: TranscriptSession[] = [];
	const warnings: string[] = [];

	for (const entry of entries) {
		if (targetFiles && !targetFiles.has(entry.filePath)) continue;
		try {
			const built = parsePiTranscriptFile(entry.filePath, "pi", {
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
		harness: "pi",
		available: isPiAvailable(paths),
		sessions,
		warnings,
	};
}
