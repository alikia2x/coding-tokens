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
	discoverCodebuffSessions,
	getCodebuffProjectRoots,
	getCodebuffSessionFiles,
	isCodebuffAvailable,
	readCodebuffCatalogMetadata,
} from "./discovery";
import {
	readCodebuffSingleTranscriptSync,
	readCodebuffTranscriptsSync,
} from "./transcripts";
import { readCodebuffUsageSync } from "./usage";

export class CodebuffProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "codebuff");
		if (!meta) {
			throw new Error("Missing built-in metadata for codebuff");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isCodebuffAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverCodebuffSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readCodebuffUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readCodebuffSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getCodebuffSessionFiles(paths);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		return getCodebuffProjectRoots(paths);
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readCodebuffTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readCodebuffTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readCodebuffCatalogMetadata(paths, options);
	}
}
