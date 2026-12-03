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
	discoverMuxSessions,
	formatMuxSubagentTitle,
	getMuxAllFiles,
	getMuxRoots,
	isMuxAvailable,
	readMuxCatalogMetadata,
} from "./discovery";
import {
	readMuxSingleTranscriptSync,
	readMuxTranscriptsSync,
} from "./transcripts";
import { readMuxUsageSync } from "./usage";

export class MuxProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "mux");
		if (!meta) {
			throw new Error("Missing built-in metadata for mux");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isMuxAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverMuxSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readMuxUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readMuxSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getMuxAllFiles(paths);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		const { sessionsRoot } = getMuxRoots(paths);
		return [sessionsRoot];
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readMuxTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readMuxTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readMuxCatalogMetadata(paths, options);
	}

	formatSubagentTitle(meta: {
		title?: string | null;
		subagentRole?: string | null;
		subagentType?: string | null;
		sessionId?: string | null;
	}): string {
		return formatMuxSubagentTitle(meta);
	}
}
