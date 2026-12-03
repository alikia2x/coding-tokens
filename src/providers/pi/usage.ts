import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import type { SourceResult } from "../../types";
import { blankSourceResult } from "../../util";
import type { SessionDiscoveryItem } from "../types";
import {
	discoverPiEntries,
	findPiFileForSession,
	isPiAvailable,
} from "./discovery";
import { parsePiUsageFile } from "./parser";

export function readPiUsageSync(
	paths: PlatformPathService = defaultPlatformPathService,
	item?: SessionDiscoveryItem,
): SourceResult {
	const result = blankSourceResult("pi", isPiAvailable(paths));
	const parentCache = new Map<string, string | null>();
	const seenKeys = new Set<string>();

	const files = item
		? (() => {
				const fp =
					findPiFileForSession(paths, item.filePath) ??
					findPiFileForSession(paths, item.sessionId);
				return fp ? [fp] : [];
			})()
		: discoverPiEntries(paths).map((e) => e.filePath);

	for (const filePath of files) {
		try {
			const parsed = parsePiUsageFile(filePath, "pi", { parentCache });
			if (!parsed) continue;
			for (const entry of parsed.items) {
				if (entry.dedupKey) {
					if (seenKeys.has(entry.dedupKey)) continue;
					seenKeys.add(entry.dedupKey);
				}
				result.records.push(entry.record);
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
				`${filePath}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
	}

	return result;
}
