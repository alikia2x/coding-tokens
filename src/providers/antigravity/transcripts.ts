import { existsSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { readAntigravityTranscripts } from "../../transcripts/antigravity";
import type { TranscriptReadResult, TranscriptSession } from "../../types";
import { existingAntigravityRoots, getAntigravityDbFiles } from "./discovery";

export function readAntigravityTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	return readAntigravityTranscripts(targetFiles, paths);
}

export function readAntigravitySingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const safeDirectId =
		sessionId.length > 0 &&
		!sessionId.includes("/") &&
		!sessionId.includes("\\") &&
		!sessionId.includes("..");
	if (safeDirectId) {
		for (const root of existingAntigravityRoots(paths)) {
			const directPath = path.join(root, "conversations", `${sessionId}.db`);
			if (!existsSync(directPath)) continue;
			const result = readAntigravityTranscriptsSync(
				paths,
				new Set([directPath]),
			);
			const match = result.sessions.find((s) => s.sessionId === sessionId);
			if (match) return match;
		}
	}

	const files = getAntigravityDbFiles(paths);
	const target = files.find((f) => path.basename(f, ".db") === sessionId);
	if (!target) return null;
	const result = readAntigravityTranscriptsSync(paths, new Set([target]));
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
