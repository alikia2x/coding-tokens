import type { HarnessName, QuotaProviderId } from "./types";

export interface QuotaProviderCatalogEntry {
	displayName: string;
	shortLabel: string;
	harnessId: HarnessName | null;
	tier: "A" | "B";
}

export const QUOTA_PROVIDER_CATALOG: Record<
	QuotaProviderId,
	QuotaProviderCatalogEntry
> = {
	claude: {
		displayName: "Claude",
		shortLabel: "Claude",
		harnessId: "claude",
		tier: "A",
	},
	codex: {
		displayName: "Codex",
		shortLabel: "Codex",
		harnessId: "codex",
		tier: "A",
	},
	gemini: {
		displayName: "Gemini",
		shortLabel: "Gemini",
		harnessId: "gemini",
		tier: "A",
	},
	copilot: {
		displayName: "GitHub Copilot",
		shortLabel: "Copilot",
		harnessId: "copilot",
		tier: "A",
	},
	cursor: {
		displayName: "Cursor",
		shortLabel: "Cursor",
		harnessId: "cursor",
		tier: "A",
	},
	antigravity: {
		displayName: "Antigravity",
		shortLabel: "Antigravity",
		harnessId: "antigravity",
		tier: "A",
	},
	kiro: {
		displayName: "Kiro",
		shortLabel: "Kiro",
		harnessId: "kiro",
		tier: "A",
	},
	amp: {
		displayName: "Amp",
		shortLabel: "Amp",
		harnessId: "amp",
		tier: "A",
	},
	kimi: {
		displayName: "Kimi Code",
		shortLabel: "Kimi",
		harnessId: "kimi",
		tier: "A",
	},
	zai: {
		displayName: "Z.AI",
		shortLabel: "Z.AI",
		harnessId: null,
		tier: "A",
	},
	minimax: {
		displayName: "MiniMax",
		shortLabel: "MiniMax",
		harnessId: null,
		tier: "A",
	},
	"opencode-go": {
		displayName: "OpenCode Go",
		shortLabel: "OpenCode",
		harnessId: "opencode",
		tier: "A",
	},
	kilo: {
		displayName: "Kilo",
		shortLabel: "Kilo",
		harnessId: "kilo",
		tier: "A",
	},
	factory: {
		displayName: "Factory Droid",
		shortLabel: "Factory",
		harnessId: "factory",
		tier: "A",
	},
	devin: {
		displayName: "Devin",
		shortLabel: "Devin",
		harnessId: null,
		tier: "A",
	},
	windsurf: {
		displayName: "Windsurf",
		shortLabel: "Windsurf",
		harnessId: "windsurf",
		tier: "A",
	},
	jetbrains: {
		displayName: "JetBrains AI",
		shortLabel: "JetBrains",
		harnessId: null,
		tier: "A",
	},
	zed: {
		displayName: "Zed AI",
		shortLabel: "Zed",
		harnessId: "zed",
		tier: "A",
	},
	commandcode: {
		displayName: "Command Code",
		shortLabel: "Command",
		harnessId: "commandcode",
		tier: "A",
	},
	mimo: {
		displayName: "Xiaomi MiMo",
		shortLabel: "MiMo",
		harnessId: null,
		tier: "B",
	},
	zenmux: {
		displayName: "ZenMux",
		shortLabel: "ZenMux",
		harnessId: null,
		tier: "B",
	},
	"ollama-cloud": {
		displayName: "Ollama Cloud",
		shortLabel: "Ollama",
		harnessId: null,
		tier: "B",
	},
	volcengine: {
		displayName: "Volcengine",
		shortLabel: "Volcengine",
		harnessId: null,
		tier: "B",
	},
	alibaba: {
		displayName: "Alibaba Cloud",
		shortLabel: "Alibaba",
		harnessId: null,
		tier: "B",
	},
	qwencloud: {
		displayName: "Qwen Cloud",
		shortLabel: "Qwen",
		harnessId: null,
		tier: "B",
	},
	openrouter: {
		displayName: "OpenRouter",
		shortLabel: "OpenRouter",
		harnessId: null,
		tier: "B",
	},
	grok: {
		displayName: "Grok",
		shortLabel: "Grok",
		harnessId: null,
		tier: "B",
	},
	augment: {
		displayName: "Augment Code",
		shortLabel: "Augment",
		harnessId: "augment",
		tier: "B",
	},
	warp: {
		displayName: "Warp",
		shortLabel: "Warp",
		harnessId: null,
		tier: "B",
	},
};

export function getQuotaProviderShortLabel(
	providerId: QuotaProviderId,
	fallback?: string | null,
): string {
	return (
		QUOTA_PROVIDER_CATALOG[providerId]?.shortLabel ?? fallback ?? providerId
	);
}
