import { BUILTIN_HARNESS_METADATA } from "../../../shared/colors";
import type { HarnessMetadata } from "../../../shared/types";
import type { PlatformPathService } from "../../platform/paths";
import type {
	SourceResult,
	TranscriptReadResult,
	TranscriptSession,
} from "../../types";
import type {
	CatalogMetadataOptions,
	CatalogMetadataResult,
	HarnessProvider,
	SessionDiscoveryItem,
} from "../types";
import { computeFilesFingerprint } from "../utils";
import {
	discoverKimiSessions,
	formatKimiSubagentTitle,
	getKimiRoots,
	getKimiSessionFiles,
	isKimiAvailable,
	readKimiCatalogMetadata,
} from "./discovery";
import {
	readKimiSingleTranscriptSync,
	readKimiTranscriptsSync,
} from "./transcripts";
import { readKimiUsageSync } from "./usage";

export class KimiProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "kimi");
		if (!meta) {
			throw new Error("Missing built-in metadata for kimi");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isKimiAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverKimiSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readKimiUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readKimiSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getKimiSessionFiles(paths).map((f) => f.filePath);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		const roots = getKimiRoots(paths);
		const watch: string[] = [];
		for (const dir of [roots.shareSessionsRoot, roots.codeSessionsRoot]) {
			if (!watch.includes(dir)) watch.push(dir);
		}
		return watch;
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readKimiTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readKimiTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readKimiCatalogMetadata(paths, options);
	}

	formatSubagentTitle(meta: {
		subagentRole?: string | null;
		subagentType?: string | null;
		isReview?: boolean;
	}): string {
		return formatKimiSubagentTitle(meta);
	}
}
