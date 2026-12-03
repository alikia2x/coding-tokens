import { BUILTIN_HARNESS_METADATA } from "../../../shared/colors";
import type { HarnessMetadata } from "../../../shared/types";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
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
	discoverForgeSessions,
	getForgeDbPaths,
	readForgeCatalogMetadata,
} from "./discovery";
import {
	readForgeSingleTranscriptSync,
	readForgeTranscriptsSync,
} from "./transcripts";
import { readForgeUsageSync } from "./usage";

export class ForgeProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const builtin = BUILTIN_HARNESS_METADATA.find((m) => m.id === "forge");
		this.metadata = builtin ?? {
			id: "forge",
			displayName: "Forge",
			shortLabel: "Forge",
			color: "#EA580C",
			description: "Forge AI software engineering agent",
			defaultEnabled: true,
		};
	}

	async isAvailable(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<boolean> {
		return getForgeDbPaths(paths).length > 0;
	}

	async discoverSessions(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<SessionDiscoveryItem[]> {
		return discoverForgeSessions(paths);
	}

	async readUsage(
		paths: PlatformPathService = defaultPlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readForgeUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService = defaultPlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readForgeSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<string> {
		return computeFilesFingerprint(getForgeDbPaths(paths));
	}

	getWatchPaths(
		paths: PlatformPathService = defaultPlatformPathService,
	): string[] {
		return getForgeDbPaths(paths);
	}

	readTranscriptsSync(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readForgeTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readForgeTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService = defaultPlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readForgeCatalogMetadata(paths, options);
	}
}
