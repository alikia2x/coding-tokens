import {
	QUOTA_PROVIDER_IDS,
	type QuotaProviderId,
	type QuotaProviderSettingEntry,
	type QuotaProviderSnapshot,
} from "@shared/types";
import { defaultPlatformPathService } from "../platform/paths";
import { buildQuotaSnapshot } from "./credentials";
import { defaultExecFn } from "./keychain";
import { ampAdapter } from "./providers/amp";
import { antigravityAdapter } from "./providers/antigravity";
import { augmentAdapter } from "./providers/augment";
import { claudeAdapter } from "./providers/claude";
import { codexAdapter } from "./providers/codex";
import {
	alibabaAdapter,
	mimoAdapter,
	ollamaCloudAdapter,
	qwencloudAdapter,
	zenmuxAdapter,
} from "./providers/coding-plan";
import { commandcodeAdapter } from "./providers/commandcode";
import { copilotAdapter } from "./providers/copilot";
import { cursorAdapter } from "./providers/cursor";
import { devinAdapter } from "./providers/devin";
import { factoryAdapter } from "./providers/factory";
import { geminiAdapter } from "./providers/gemini";
import { grokAdapter } from "./providers/grok";
import { jetbrainsAdapter } from "./providers/jetbrains";
import { kiloAdapter } from "./providers/kilo";
import { kimiAdapter } from "./providers/kimi";
import { kiroAdapter } from "./providers/kiro";
import { minimaxAdapter } from "./providers/minimax";
import { opencodeGoAdapter } from "./providers/opencode-go";
import { openrouterAdapter } from "./providers/openrouter";
import { volcengineAdapter } from "./providers/volcengine";
import { warpAdapter } from "./providers/warp";
import { windsurfAdapter } from "./providers/windsurf";
import { zaiAdapter } from "./providers/zai";
import { zedAdapter } from "./providers/zed";
import type {
	FetchFn,
	QuotaProbeContext,
	QuotaProbeOptions,
	QuotaProviderAdapter,
} from "./types";

const DEFAULT_CONCURRENCY = 4;

export const BUILTIN_QUOTA_ADAPTERS: readonly QuotaProviderAdapter[] = [
	claudeAdapter,
	codexAdapter,
	geminiAdapter,
	copilotAdapter,
	cursorAdapter,
	antigravityAdapter,
	kiroAdapter,
	ampAdapter,
	kimiAdapter,
	zaiAdapter,
	minimaxAdapter,
	opencodeGoAdapter,
	kiloAdapter,
	factoryAdapter,
	devinAdapter,
	windsurfAdapter,
	jetbrainsAdapter,
	zedAdapter,
	commandcodeAdapter,
	mimoAdapter,
	zenmuxAdapter,
	ollamaCloudAdapter,
	volcengineAdapter,
	alibabaAdapter,
	qwencloudAdapter,
	openrouterAdapter,
	grokAdapter,
	augmentAdapter,
	warpAdapter,
];

function buildContext(
	adapterConfig: QuotaProviderSettingEntry,
	options: QuotaProbeOptions,
): QuotaProbeContext {
	return {
		fetchFn: options.fetchFn ?? globalThis.fetch.bind(globalThis),
		execFn: options.execFn ?? defaultExecFn,
		platformPaths: options.platformPaths ?? defaultPlatformPathService,
		env: options.env ?? process.env,
		nowMs: options.nowMs ?? Date.now(),
		skipLiveProbes: options.skipLiveProbes ?? process.env.NODE_ENV === "test",
		config: adapterConfig,
		platform: options.platform ?? process.platform,
	};
}

export class DefaultQuotaRegistry {
	private readonly adapters = new Map<QuotaProviderId, QuotaProviderAdapter>();
	private readonly defaultInFlight = new Map<
		string,
		Promise<QuotaProviderSnapshot>
	>();
	private readonly scopedInFlight = new WeakMap<
		FetchFn,
		Map<string, Promise<QuotaProviderSnapshot>>
	>();

	constructor(
		adapters: readonly QuotaProviderAdapter[] = BUILTIN_QUOTA_ADAPTERS,
	) {
		for (const adapter of adapters) {
			this.adapters.set(adapter.id, adapter);
		}
	}

	register(adapter: QuotaProviderAdapter): void {
		this.adapters.set(adapter.id, adapter);
	}

	get(id: QuotaProviderId): QuotaProviderAdapter | undefined {
		return this.adapters.get(id);
	}

	list(): QuotaProviderAdapter[] {
		const ordered: QuotaProviderAdapter[] = [];
		for (const id of QUOTA_PROVIDER_IDS) {
			const adapter = this.adapters.get(id);
			if (adapter) {
				ordered.push(adapter);
			}
		}
		for (const adapter of this.adapters.values()) {
			if (!QUOTA_PROVIDER_IDS.includes(adapter.id)) {
				ordered.push(adapter);
			}
		}
		return ordered;
	}

	listIds(): QuotaProviderId[] {
		return this.list().map((a) => a.id);
	}

	private getInFlightBucket(
		fetchFn: FetchFn | undefined,
	): Map<string, Promise<QuotaProviderSnapshot>> {
		if (!fetchFn) {
			return this.defaultInFlight;
		}
		let bucket = this.scopedInFlight.get(fetchFn);
		if (!bucket) {
			bucket = new Map();
			this.scopedInFlight.set(fetchFn, bucket);
		}
		return bucket;
	}

	async probe(
		providerId: QuotaProviderId,
		options: QuotaProbeOptions = {},
	): Promise<QuotaProviderSnapshot> {
		const adapter = this.adapters.get(providerId);
		if (!adapter) {
			throw new Error(`Unknown quota provider: ${providerId}`);
		}

		const config: QuotaProviderSettingEntry =
			options.configs?.[providerId] ?? {};
		const flightKey = `${providerId}:${config.region ?? ""}:${config.apiKey ?? ""}:${config.enabled ?? ""}`;
		const bucket = this.getInFlightBucket(options.fetchFn);
		const existing = bucket.get(flightKey);
		if (existing) {
			return existing;
		}

		const ctx = buildContext(config, options);
		const task = (async () => {
			try {
				return await adapter.probe(ctx);
			} catch (err) {
				const msg =
					err instanceof Error ? err.message : "Unexpected quota probe failure";
				return buildQuotaSnapshot(
					adapter,
					{
						credentialStatus: "valid",
						fetchStatus: "error",
						authSource: "none",
						errorCode: "probe_exception",
						errorMessage: msg,
					},
					ctx.nowMs,
				);
			} finally {
				bucket.delete(flightKey);
			}
		})();

		bucket.set(flightKey, task);
		return task;
	}

	async probeAll(
		options: QuotaProbeOptions = {},
	): Promise<QuotaProviderSnapshot[]> {
		const targetIds = options.providerIds?.length
			? options.providerIds
			: this.listIds();

		const filtered = targetIds.filter((id) => {
			if (!this.adapters.has(id)) {
				return false;
			}
			const cfg = options.configs?.[id];
			if (cfg?.enabled === false && !options.includeDisabled) {
				return false;
			}
			return true;
		});

		const concurrency = Math.max(
			1,
			Math.min(16, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY)),
		);
		const results = new Array<QuotaProviderSnapshot>(filtered.length);
		let nextIndex = 0;

		const worker = async () => {
			while (nextIndex < filtered.length) {
				const idx = nextIndex++;
				const id = filtered[idx];
				if (!id) {
					continue;
				}
				results[idx] = await this.probe(id, options);
			}
		};

		const workers = Array.from(
			{ length: Math.min(concurrency, filtered.length) },
			() => worker(),
		);
		await Promise.all(workers);
		return results;
	}
}

export const defaultQuotaRegistry = new DefaultQuotaRegistry();

export async function probeAllQuotas(
	options: QuotaProbeOptions = {},
): Promise<QuotaProviderSnapshot[]> {
	return defaultQuotaRegistry.probeAll(options);
}
