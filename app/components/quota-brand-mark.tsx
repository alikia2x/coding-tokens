import type { HarnessName, QuotaProviderId } from "@shared/types";
import { cn } from "cn";
import type { ComponentType } from "react";
import {
	AlibabaLogo,
	AnthropicLogo,
	GoogleLogo,
	KimiLogo,
	type LogoProps,
	MinimaxLogo,
	OpenaiLogo,
	XaiLogo,
	XiaomiLogo,
	ZaiLogo,
} from "~/assets/logos";
import {
	AmpIcon,
	AntigravityIcon,
	AugmentIcon,
	CommandCodeIcon,
	CopilotIcon,
	CursorIcon,
	DevinIcon,
	FactoryIcon,
	JetBrainsIcon,
	KiloIcon,
	KiroIcon,
	OllamaIcon,
	OpenCodeGoIcon,
	OpenRouterIcon,
	QwenCloudIcon,
	VolcengineIcon,
	WarpIcon,
	WindsurfIcon,
	ZedIcon,
	ZenMuxIcon,
} from "~/assets/provider-icons";

export const PROVIDER_BRAND_ICONS: Record<
	QuotaProviderId,
	ComponentType<LogoProps>
> = {
	claude: AnthropicLogo,
	codex: OpenaiLogo,
	gemini: GoogleLogo,
	copilot: CopilotIcon,
	cursor: CursorIcon,
	antigravity: AntigravityIcon,
	kiro: KiroIcon,
	amp: AmpIcon,
	kimi: KimiLogo,
	zai: ZaiLogo,
	minimax: MinimaxLogo,
	"opencode-go": OpenCodeGoIcon,
	kilo: KiloIcon,
	factory: FactoryIcon,
	devin: DevinIcon,
	windsurf: WindsurfIcon,
	jetbrains: JetBrainsIcon,
	zed: ZedIcon,
	commandcode: CommandCodeIcon,
	mimo: XiaomiLogo,
	zenmux: ZenMuxIcon,
	"ollama-cloud": OllamaIcon,
	volcengine: VolcengineIcon,
	alibaba: AlibabaLogo,
	qwencloud: QwenCloudIcon,
	openrouter: OpenRouterIcon,
	grok: XaiLogo,
	augment: AugmentIcon,
	warp: WarpIcon,
};

const FULL_COLOR_BRAND_ICONS = new Set<QuotaProviderId>([
	"gemini",
	"kimi",
	"minimax",
	"mimo",
	"alibaba",
	"volcengine",
]);

export interface QuotaBrandMarkProps {
	providerId: QuotaProviderId;
	harnessId?: HarnessName | null;
	className?: string;
}

export function QuotaBrandMark({ providerId, className }: QuotaBrandMarkProps) {
	const Icon = PROVIDER_BRAND_ICONS[providerId];
	const isMono = !FULL_COLOR_BRAND_ICONS.has(providerId);

	return (
		<Icon
			className={cn(
				"size-4 shrink-0",
				isMono ? "text-foreground" : undefined,
				className,
			)}
		/>
	);
}
