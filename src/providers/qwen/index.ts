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
	discoverQwenSessions,
	getQwenRoots,
	getQwenSessionFiles,
	isQwenAvailable,
	readQwenCatalogMetadata,
} from "./discovery";
import {
	readQwenSingleTranscriptSync,
	readQwenTranscriptsSync,
} from "./transcripts";
import { readQwenUsageSync } from "./usage";

export class QwenProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "qwen");
		if (!meta) {
			throw new Error("Missing built-in metadata for qwen");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isQwenAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverQwenSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readQwenUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readQwenSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getQwenSessionFiles(paths);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		const { projectsRoot } = getQwenRoots(paths);
		return isQwenAvailable(paths) ? [projectsRoot] : [];
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readQwenTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readQwenTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readQwenCatalogMetadata(paths, options);
	}
}
