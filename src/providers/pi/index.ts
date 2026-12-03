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
	discoverPiSessions,
	formatPiSubagentTitle,
	getPiRoots,
	getPiSessionFiles,
	isPiAvailable,
	readPiCatalogMetadata,
} from "./discovery";
import {
	readPiSingleTranscriptSync,
	readPiTranscriptsSync,
} from "./transcripts";
import { readPiUsageSync } from "./usage";

export class PiProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "pi");
		if (!meta) {
			throw new Error("Missing built-in metadata for pi");
		}
		this.metadata = meta;
	}

	async isAvailable(paths: PlatformPathService): Promise<boolean> {
		return isPiAvailable(paths);
	}

	async discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]> {
		return discoverPiSessions(paths, knownStamps);
	}

	async readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readPiUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readPiSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(paths: PlatformPathService): Promise<string> {
		const files = getPiSessionFiles(paths);
		return computeFilesFingerprint(files);
	}

	getWatchPaths(paths: PlatformPathService): string[] {
		const { sessionsRoot } = getPiRoots(paths);
		return [sessionsRoot];
	}

	readTranscriptsSync(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readPiTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readPiTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readPiCatalogMetadata(paths, options);
	}

	formatSubagentTitle(meta: {
		title?: string | null;
		subagentRole?: string | null;
		subagentType?: string | null;
		sessionId?: string | null;
	}): string {
		return formatPiSubagentTitle(meta);
	}
}
