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
	discoverZedSessions,
	getZedDbPaths,
	readZedCatalogMetadata,
} from "./discovery";
import {
	readZedSingleTranscriptSync,
	readZedTranscriptsSync,
} from "./transcripts";
import { readZedUsageSync } from "./usage";

export class ZedProvider implements HarnessProvider {
	readonly metadata: HarnessMetadata;

	constructor() {
		const meta = BUILTIN_HARNESS_METADATA.find((m) => m.id === "zed");
		this.metadata = meta ?? {
			id: "zed",
			displayName: "Zed",
			shortLabel: "Zed",
			color: "light-dark(oklch(0.56 0.16 240), oklch(0.68 0.15 240))",
			description: "Zed editor AI assistant threads",
			defaultEnabled: true,
		};
	}

	async isAvailable(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<boolean> {
		return getZedDbPaths(paths).length > 0;
	}

	async discoverSessions(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<SessionDiscoveryItem[]> {
		return discoverZedSessions(paths);
	}

	async readUsage(
		paths: PlatformPathService = defaultPlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult> {
		return readZedUsageSync(paths, item);
	}

	async readTranscript(
		paths: PlatformPathService = defaultPlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null> {
		return readZedSingleTranscriptSync(paths, sessionId);
	}

	async computeFingerprint(
		paths: PlatformPathService = defaultPlatformPathService,
	): Promise<string> {
		return computeFilesFingerprint(getZedDbPaths(paths));
	}

	getWatchPaths(
		paths: PlatformPathService = defaultPlatformPathService,
	): string[] {
		return getZedDbPaths(paths);
	}

	readTranscriptsSync(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult {
		return readZedTranscriptsSync(paths, targetFiles);
	}

	async readTranscripts(
		paths: PlatformPathService = defaultPlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult> {
		return readZedTranscriptsSync(paths, targetFiles);
	}

	readCatalogMetadata(
		paths: PlatformPathService = defaultPlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult {
		return readZedCatalogMetadata(paths, options);
	}

	formatSubagentTitle(meta: {
		subagentRole?: string | null;
		subagentType?: string | null;
		isReview?: boolean;
	}): string {
		if (meta.subagentRole) return `Zed Subagent (${meta.subagentRole})`;
		return "Zed Subagent";
	}
}
