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
	discoverAmpSessions,
	getAmpThreadFiles,
	readAmpCatalogMetadata,
} from "./discovery";
import {
	readAmpSingleTranscriptSync,
	readAmpTranscriptsSync,
} from "./transcripts";
import { readAmpUsageSync } from "./usage";

export class AmpProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const builtin = BUILTIN_HARNESS_METADATA.find((m) => m.id === "amp");
		this.metadata = builtin ?? {
			id: "amp",
			displayName: "Amp",
			shortLabel: "Amp",
			color: "#EF4444",
			description: "Sourcegraph Amp coding agent",
			defaultEnabled: true,
		};
	}

	async isAvailable(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<boolean> {
		return getAmpThreadFiles(paths).length > 0;
	}

	async discoverSessions(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<SessionDiscoveryItem[]> {
		return discoverAmpSessions(paths);
	}

	async readUsage(
		paths: PlatformPathService = defaultPlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readAmpUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService = defaultPlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readAmpSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<string> {
		return computeFilesFingerprint(getAmpThreadFiles(paths));
	}

	getWatchPaths(
		paths: PlatformPathService = defaultPlatformPathService,
	): string[] {
		const resolved = new Set<string>();
		for (const root of paths.resolveHarnessPaths("amp")) {
			resolved.add(root);
		}
		for (const file of getAmpThreadFiles(paths)) {
			resolved.add(file);
		}
		return Array.from(resolved);
	}

	readTranscriptsSync(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readAmpTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readAmpTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService = defaultPlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readAmpCatalogMetadata(paths, options);
	}
}
