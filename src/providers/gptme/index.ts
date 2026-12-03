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
	discoverGptmeSessions,
	getGptmeLogDirs,
	getGptmeSessionFiles,
	isGptmeAvailable,
	readGptmeCatalogMetadata,
} from "./discovery";
import {
	readGptmeSingleTranscriptSync,
	readGptmeTranscriptsSync,
} from "./transcripts";
import { readGptmeUsageSync } from "./usage";

export class GptmeProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "gptme");
		if (!meta) {
			throw new Error("Missing built-in metadata for gptme");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isGptmeAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverGptmeSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readGptmeUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readGptmeSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getGptmeSessionFiles(paths);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		return getGptmeLogDirs(paths);
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readGptmeTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readGptmeTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readGptmeCatalogMetadata(paths, options);
	}
}
