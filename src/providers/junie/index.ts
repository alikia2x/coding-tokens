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
	discoverJunieSessions,
	getJunieSessionEventFiles,
	readJunieCatalogMetadata,
} from "./discovery";
import {
	readJunieSingleTranscriptSync,
	readJunieTranscriptsSync,
} from "./transcripts";
import { readJunieUsageSync } from "./usage";

export class JunieProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const builtin = BUILTIN_HARNESS_METADATA.find((m) => m.id === "junie");
		this.metadata = builtin ?? {
			id: "junie",
			displayName: "Junie",
			shortLabel: "Junie",
			color: "#06B6D4",
			description: "JetBrains Junie coding agent",
			defaultEnabled: true,
		};
	}

	async isAvailable(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<boolean> {
		return getJunieSessionEventFiles(paths).length > 0;
	}

	async discoverSessions(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<SessionDiscoveryItem[]> {
		return discoverJunieSessions(paths);
	}

	async readUsage(
		paths: PlatformPathService = defaultPlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readJunieUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService = defaultPlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readJunieSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<string> {
		return computeFilesFingerprint(getJunieSessionEventFiles(paths));
	}

	getWatchPaths(
		paths: PlatformPathService = defaultPlatformPathService,
	): string[] {
		const watch = new Set<string>();
		for (const root of paths.resolveHarnessPaths("junie")) {
			watch.add(root);
		}
		for (const file of getJunieSessionEventFiles(paths)) {
			watch.add(file);
		}
		return Array.from(watch);
	}

	readTranscriptsSync(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readJunieTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readJunieTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService = defaultPlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readJunieCatalogMetadata(paths, options);
	}
}
