import type {
	HarnessName,
	QuotaProviderId,
	QuotaProviderSettingEntry,
	QuotaProviderSnapshot,
} from "@shared/types";
import type { PlatformPathService } from "../platform/paths";

export type FetchFn = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

export interface ExecResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}

export interface ExecOptions {
	timeoutMs?: number;
	env?: Record<string, string | undefined>;
	stdin?: string;
}

export type ExecFn = (
	command: string,
	args: string[],
	options?: ExecOptions,
) => Promise<ExecResult>;

export interface QuotaProbeContext {
	fetchFn: FetchFn;
	execFn: ExecFn;
	platformPaths: PlatformPathService;
	env: Record<string, string | undefined>;
	nowMs: number;
	skipLiveProbes: boolean;
	config: QuotaProviderSettingEntry;
	platform: NodeJS.Platform;
}

export interface QuotaProviderAdapter {
	readonly id: QuotaProviderId;
	readonly displayName: string;
	readonly tier: "A" | "B";
	readonly defaultEnabled: boolean;
	readonly harnessId: HarnessName | null;
	probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot>;
}

export interface QuotaProbeOptions {
	providerIds?: QuotaProviderId[];
	configs?: Partial<Record<QuotaProviderId, QuotaProviderSettingEntry>>;
	fetchFn?: FetchFn;
	execFn?: ExecFn;
	platformPaths?: PlatformPathService;
	env?: Record<string, string | undefined>;
	nowMs?: number;
	skipLiveProbes?: boolean;
	platform?: NodeJS.Platform;
	concurrency?: number;
	includeDisabled?: boolean;
}
