import type { HarnessId, HarnessMetadata } from "../../shared/types";
import type { PlatformPathService } from "../platform/paths";
import type {
	SourceResult,
	TranscriptReadResult,
	TranscriptSession,
} from "../types";

/**
 * Metadata descriptor for a discovered session file or DB record.
 */
export interface SessionDiscoveryItem {
	sessionId: string;
	harness: HarnessId;
	filePath: string;
	mtimeMs: number;
	sizeBytes: number;
	cwd?: string | null;
	title?: string | null;
	startedAt?: number | null;
	isSubagent?: boolean;
	isReview?: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	sourceKind?: "file" | "opencode";
}

export interface CatalogMetadataOptions {
	targetSessionIds?: ReadonlySet<string>;
	targetFiles?: ReadonlySet<string>;
}

export interface CatalogMetadataEntry {
	sessionId: string;
	title?: string | null;
	cwd?: string | null;
	startedAt?: number | null;
	isSubagent?: boolean;
	isReview?: boolean;
	parentSessionId?: string | null;
	subagentRole?: string | null;
	subagentType?: string | null;
	source?: { kind: "file" | "opencode"; path: string } | null;
}

export interface CatalogMetadataResult {
	entries: CatalogMetadataEntry[];
	/** Optional title overrides keyed by sessionId (e.g., Codex local_thread_catalog). */
	titleOverrides?: Map<string, string>;
	warnings: string[];
}

/**
 * Optional capability flags describing harness-specific behaviors.
 */
export interface HarnessCapabilities {
	/**
	 * Whether session titles should be cleaned via `cleanUserMessage(harness, text)`
	 * (e.g., when raw user messages contain injected wrappers).
	 */
	cleanTitleWithUserMessage?: boolean;
}

/**
 * Pluggable provider interface for an AI coding harness.
 * All harness integrations implement this interface.
 */
export interface HarnessProvider {
	readonly metadata: HarnessMetadata;
	readonly capabilities?: HarnessCapabilities;

	/**
	 * Checks whether the harness is installed or has local session data on the host.
	 */
	isAvailable(paths: PlatformPathService): Promise<boolean>;

	/**
	 * Scans harness storage directories and returns metadata items for all detected sessions.
	 * When `knownStamps` (keyed by `filePath`) is provided, providers may reuse unchanged
	 * file stamps whose `mtimeMs` and `sizeBytes` match without re-opening the file.
	 */
	discoverSessions(
		paths: PlatformPathService,
		knownStamps?: ReadonlyMap<string, SessionDiscoveryItem>,
	): Promise<SessionDiscoveryItem[]>;

	/**
	 * Parses token and cost usage records.
	 * If `item` is omitted, performs a full sweep across all sessions.
	 * If `item` is provided, parses usage only for the specified session file.
	 */
	readUsage(
		paths: PlatformPathService,
		item?: SessionDiscoveryItem,
	): Promise<SourceResult>;

	/**
	 * Parses and reconstructs the conversation transcript for a single session.
	 */
	readTranscript(
		paths: PlatformPathService,
		sessionId: string,
	): Promise<TranscriptSession | null>;

	/**
	 * Computes a deterministic cache fingerprint based on the modification stamps
	 * of all session data files. Format: `v${INDEX_VERSION}:${files.length}:${sha256}`.
	 */
	computeFingerprint(paths: PlatformPathService): Promise<string>;

	/**
	 * Returns directory and file paths that should be monitored for file system change events.
	 */
	getWatchPaths(paths: PlatformPathService): string[];

	/**
	 * Optional batch transcript reader for bulk processing.
	 */
	readTranscripts?(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): Promise<TranscriptReadResult>;

	/**
	 * Optional synchronous batch transcript reader for callers/tests that require
	 * synchronous reading without duplicating reader tables.
	 */
	readTranscriptsSync?(
		paths: PlatformPathService,
		targetFiles?: ReadonlySet<string>,
	): TranscriptReadResult;

	/**
	 * Optional resolver returning all transcript file paths for a given session ID.
	 * Useful for harnesses that split one conversation across multiple files.
	 */
	resolveSessionFiles?(paths: PlatformPathService, sessionId: string): string[];

	/**
	 * Optional batch resolver mapping multiple session IDs to their transcript files
	 * in a single directory walk.
	 */
	resolveSessionFilesBatch?(
		paths: PlatformPathService,
		sessionIds: ReadonlySet<string>,
	): Map<string, string[]>;

	/**
	 * Optional synchronous catalog metadata reader for session title, parent/role
	 * links, and source metadata without duplicating per-harness parsing in server/.
	 */
	readCatalogMetadata?(
		paths: PlatformPathService,
		options?: CatalogMetadataOptions,
	): CatalogMetadataResult;

	/**
	 * Optional subagent fallback title formatter when no explicit session title exists.
	 */
	formatSubagentTitle?(meta: {
		subagentRole?: string | null;
		subagentType?: string | null;
		isReview?: boolean;
	}): string;
}
