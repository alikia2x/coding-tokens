import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult } from "../../types";
import { blankSourceResult } from "../../util";
import { parsePiUsageFile } from "../pi/parser";
import type { SessionDiscoveryItem } from "../types";
import {
	discoverOmpEntries,
	findOmpEntryForSession,
	getOmpRoots,
	isOmpAvailable,
	resolveOmpPathContext,
} from "./discovery";

export function readOmpUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("omp", isOmpAvailable(paths));
	const parentCache = new Map<string, string | null>();
	const seenKeys = new Set<string>();
	const { sessionsRoot } = getOmpRoots(paths);

	const entries = item
		? (() => {
				const found =
					findOmpEntryForSession(paths, item.filePath) ??
					findOmpEntryForSession(paths, item.sessionId);
				if (found) return [found];
				return [];
			})()
		: discoverOmpEntries(paths);

	for (const entry of entries) {
		try {
			const ctx =
				entry.context ??
				resolveOmpPathContext(entry.filePath, sessionsRoot, parentCache);
			const parsed = parsePiUsageFile(entry.filePath, "omp", {
				forcedIsSubagent: ctx.forcedIsSubagent,
				forcedParentSessionId: ctx.forcedParentSessionId,
				forcedSubagentRole: ctx.forcedSubagentRole,
				parentCache,
			});
			if (!parsed) continue;
			for (const usageItem of parsed.items) {
				if (usageItem.dedupKey) {
					if (seenKeys.has(usageItem.dedupKey)) continue;
					seenKeys.add(usageItem.dedupKey);
				}
				result.records.push(usageItem.record);
			}
			if (!parsed.metadata.isSubagent && parsed.userMessages > 0) {
				result.messages.set(
					parsed.metadata.sessionId,
					(result.messages.get(parsed.metadata.sessionId) ?? 0) +
						parsed.userMessages,
				);
			}
		} catch (err) {
			result.warnings.push(
				`${entry.filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return result;
}
