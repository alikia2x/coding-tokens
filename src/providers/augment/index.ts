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
	discoverAugmentSessions,
	getAugmentSessionFiles,
	readAugmentCatalogMetadata,
} from "./discovery";
import {
	readAugmentSingleTranscriptSync,
	readAugmentTranscriptsSync,
} from "./transcripts";
import { readAugmentUsageSync } from "./usage";

export class AugmentProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const builtin = BUILTIN_HARNESS_METADATA.find((m) => m.id === "augment");
		this.metadata = builtin ?? {
			id: "augment",
			displayName: "Augment",
			shortLabel: "Augment",
			color: "#0EA5E9",
			description: "Augment Code CLI software engineering agent",
			defaultEnabled: true,
		};
	}

	async isAvailable(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<boolean> {
		return getAugmentSessionFiles(paths).length > 0;
	}

	async discoverSessions(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<SessionDiscoveryItem[]> {
		return discoverAugmentSessions(paths);
	}

	async readUsage(
		paths: PlatformPathService = defaultPlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readAugmentUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService = defaultPlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readAugmentSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<string> {
		return computeFilesFingerprint(getAugmentSessionFiles(paths));
	}

	getWatchPaths(
		paths: PlatformPathService = defaultPlatformPathService,
	): string[] {
		const watch = new Set<string>();
		for (const root of paths.resolveHarnessPaths("augment")) {
			watch.add(root);
		}
		for (const file of getAugmentSessionFiles(paths)) {
			watch.add(file);
		}
		return Array.from(watch);
	}

	readTranscriptsSync(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readAugmentTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readAugmentTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService = defaultPlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readAugmentCatalogMetadata(paths, options);
	}
}
