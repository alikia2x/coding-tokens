import { AlertTriangle, RotateCw } from "lucide-react";
import { Button } from "~/components/ui/button";
import { type TranslationKey, useT } from "~/lib/i18n";

const STATIC_PHASE_KEYS: Record<string, TranslationKey> = {
	Starting: "status.starting",
	Indexing: "status.indexing",
	"Opening local index": "status.openingIndex",
	"Matching model prices": "status.matchingPrices",
	"Saving local index": "status.savingIndex",
	"Building session index": "status.buildingCatalog",
	Ready: "status.ready",
	Failed: "status.failed",
};

function translatePhase(
	phase: string,
	t: (key: TranslationKey, options?: Record<string, unknown>) => string,
): string {
	const staticKey = STATIC_PHASE_KEYS[phase];
	if (staticKey) return t(staticKey);
	if (phase.startsWith("Loading ")) {
		return t("status.loadingTarget", {
			target: phase.slice("Loading ".length),
		});
	}
	if (phase.startsWith("Reading ")) {
		return t("status.readingTarget", {
			target: phase.slice("Reading ".length),
		});
	}
	return t("status.indexing");
}

export function LoadingScreen({
	phase,
	progress,
	error,
	onRetry,
}: {
	phase: string;
	progress: { completed: number; total: number };
	error?: string | null;
	onRetry?: () => void;
}) {
	const t = useT();
	const percent =
		progress.total > 0
			? Math.min(100, Math.round((progress.completed / progress.total) * 100))
			: 0;
	return (
		<div className="flex min-h-screen items-center justify-center bg-background px-6">
			<div className="w-full max-w-xs rounded-2xl bg-surface/65 p-6">
				<div className="font-display mb-5 text-[15px] font-semibold tracking-[-0.02em] text-foreground">
					Coding Tokens
				</div>
				{error ? (
					<>
						<div className="flex items-start gap-2.5 text-[13px]">
							<AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
							<div className="min-w-0">
								<p className="font-medium text-foreground">
									{t("error.localData")}
								</p>
								<p className="mt-1 select-text break-words text-[12px] text-muted-foreground">
									{error}
								</p>
							</div>
						</div>
						{onRetry ? (
							<Button
								className="mt-4"
								variant="subtle"
								size="sm"
								onClick={onRetry}
							>
								<RotateCw />
								{t("common.tryAgain")}
							</Button>
						) : null}
					</>
				) : (
					<>
						<div className="flex items-baseline justify-between gap-3 text-[12px]">
							<span className="truncate text-muted-foreground">
								{translatePhase(phase, t)}
							</span>
							<span className="shrink-0 text-muted-foreground tabular">
								{progress.completed} / {progress.total}
							</span>
						</div>
						<div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-hover">
							<div
								className="h-full rounded-full bg-foreground transition-[width] duration-300"
								style={{ width: `${Math.max(6, percent)}%` }}
							/>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
