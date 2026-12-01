import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { readOpenCodeTranscripts } from "../../transcripts/opencode";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { getOpenCodeDbPaths } from "./discovery";

export function readOpenCodeTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	return readOpenCodeTranscripts(targetFiles, paths);
}

export function readOpenCodeSingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const dbPaths = getOpenCodeDbPaths(paths);
	if (!dbPaths.length) return null;
	const result = readOpenCodeTranscripts(new Set(dbPaths), paths, sessionId);
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
