import { cn } from "cn";
import type { ComponentType } from "react";
import {
	AlibabaLogo,
	AnthropicLogo,
	CohereLogo,
	DeepseekLogo,
	GoogleLogo,
	IbmLogo,
	InclusionaiLogo,
	KimiLogo,
	LiquidaiLogo,
	type LogoProps,
	MetaLogo,
	MinimaxLogo,
	MistralLogo,
	NvidiaLogo,
	OpenaiLogo,
	StepfunLogo,
	TencentLogo,
	UpstageLogo,
	XaiLogo,
	XiaomiLogo,
	ZaiLogo,
} from "~/assets/logos";

export type ModelBrand =
	| "openai"
	| "anthropic"
	| "google"
	| "deepseek"
	| "alibaba"
	| "meta"
	| "mistral"
	| "xai"
	| "zai"
	| "kimi"
	| "minimax"
	| "cohere"
	| "nvidia"
	| "stepfun"
	| "tencent"
	| "xiaomi"
	| "ibm"
	| "liquidai"
	| "upstage"
	| "inclusionai"
	| "other";

export function getModelBrand(model: string | null | undefined): ModelBrand {
	if (!model) return "other";
	const m = model.toLowerCase();
	if (
		m.includes("claude") ||
		m.includes("anthropic") ||
		m.includes("sonnet") ||
		m.includes("opus") ||
		m.includes("haiku")
	) {
		return "anthropic";
	}
	if (
		m.includes("gpt") ||
		m.includes("openai") ||
		m.includes("codex") ||
		m.includes("chatgpt") ||
		/(?:^|[/:-])o[134](?:-|$|mini|pro|high)/u.test(m)
	) {
		return "openai";
	}
	if (
		m.includes("gemini") ||
		m.includes("gemma") ||
		m.includes("google") ||
		m.includes("palm")
	) {
		return "google";
	}
	if (m.includes("deepseek")) {
		return "deepseek";
	}
	if (m.includes("qwen") || m.includes("qwq") || m.includes("alibaba")) {
		return "alibaba";
	}
	if (m.includes("llama") || m.includes("meta")) {
		return "meta";
	}
	if (
		m.includes("mistral") ||
		m.includes("mixtral") ||
		m.includes("codestral") ||
		m.includes("devstral") ||
		m.includes("pixtral") ||
		m.includes("magistral")
	) {
		return "mistral";
	}
	if (m.includes("grok") || m.includes("xai") || m.includes("x-ai")) {
		return "xai";
	}
	if (
		m.includes("glm") ||
		m.includes("zhipu") ||
		m.includes("chatglm") ||
		m.includes("z-ai") ||
		m.includes("zai/")
	) {
		return "zai";
	}
	if (m.includes("kimi") || m.includes("moonshot")) {
		return "kimi";
	}
	if (m.includes("minimax") || m.includes("abab")) {
		return "minimax";
	}
	if (m.includes("cohere") || /\bcommand[-_]?[ar]/u.test(m)) {
		return "cohere";
	}
	if (m.includes("nvidia") || m.includes("nemotron")) {
		return "nvidia";
	}
	if (m.includes("stepfun") || /(?:^|\/)step[-_\d]/u.test(m)) {
		return "stepfun";
	}
	if (m.includes("tencent") || m.includes("hunyuan")) {
		return "tencent";
	}
	if (m.includes("xiaomi") || /\bmimo(?:[-_]|$)/u.test(m)) {
		return "xiaomi";
	}
	if (m.includes("ibm") || m.includes("granite")) {
		return "ibm";
	}
	if (m.includes("liquid") || /\blfm[-_\d]/u.test(m)) {
		return "liquidai";
	}
	if (m.includes("upstage") || /\bsolar[-_]/u.test(m)) {
		return "upstage";
	}
	if (
		m.includes("inclusion") ||
		/\bling[-_]/u.test(m) ||
		/\bring[-_]/u.test(m)
	) {
		return "inclusionai";
	}
	return "other";
}

const BRAND_LOGO: Record<
	Exclude<ModelBrand, "other">,
	ComponentType<LogoProps>
> = {
	openai: OpenaiLogo,
	anthropic: AnthropicLogo,
	google: GoogleLogo,
	deepseek: DeepseekLogo,
	alibaba: AlibabaLogo,
	meta: MetaLogo,
	mistral: MistralLogo,
	xai: XaiLogo,
	zai: ZaiLogo,
	kimi: KimiLogo,
	minimax: MinimaxLogo,
	cohere: CohereLogo,
	nvidia: NvidiaLogo,
	stepfun: StepfunLogo,
	tencent: TencentLogo,
	xiaomi: XiaomiLogo,
	ibm: IbmLogo,
	liquidai: LiquidaiLogo,
	upstage: UpstageLogo,
	inclusionai: InclusionaiLogo,
};

const MONOCHROME_BRANDS = new Set<ModelBrand>([
	"openai",
	"anthropic",
	"xai",
	"zai",
	"ibm",
	"liquidai",
]);

export function ModelBrandIcon({
	model,
	brand: explicitBrand,
	colored = true,
	className,
}: {
	model?: string | null;
	brand?: ModelBrand;
	colored?: boolean;
	className?: string;
}) {
	const brand = explicitBrand ?? getModelBrand(model);
	if (brand === "other") {
		return (
			<svg
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinecap="round"
				strokeLinejoin="round"
				className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
				aria-hidden="true"
			>
				<circle cx="8" cy="8" r="4.8" />
				<circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
			</svg>
		);
	}

	const Logo = BRAND_LOGO[brand];
	const tone = MONOCHROME_BRANDS.has(brand)
		? colored
			? "text-foreground"
			: "text-muted-foreground"
		: undefined;

	return <Logo className={cn("size-3.5 shrink-0", tone, className)} />;
}
