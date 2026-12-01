import { AlertTriangle, FolderOpen } from "lucide-react";
import { CodeViewer } from "~/components/code/code-viewer";
import { EmptyState } from "~/components/empty-state";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/lib/api";
import { formatNumber } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useFilePreview } from "~/lib/queries";
import type { InspectedTarget } from "~/lib/store";

function formatFileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatLineRangeLabel(
	lineStart?: number,
	lineEnd?: number,
): string | null {
	if (!lineStart || lineStart <= 0) return null;
	if (lineEnd && lineEnd > lineStart) {
		return `L${lineStart}-L${lineEnd}`;
	}
	return `L${lineStart}`;
}

export function InspectorFileView({
	target,
}: {
	target: Extract<InspectedTarget, { kind: "file" }>;
}) {
	const t = useT();
	const preview = useFilePreview(target.path, target.cwd);
	const lineRangeLabel = formatLineRangeLabel(target.lineStart, target.lineEnd);

	if (preview.isLoading && !preview.data) {
		return (
			<div className="space-y-3 px-3.5 py-3">
				<Skeleton className="h-6 w-48 rounded-md" />
				<Skeleton className="h-4 w-full rounded-md" />
				<Skeleton className="h-4 w-5/6 rounded-md" />
				<Skeleton className="h-4 w-4/6 rounded-md" />
			</div>
		);
	}

	if (preview.isError) {
		return (
			<div className="px-3.5 py-4">
				<EmptyState
					title={t("inspector.fileLoadError")}
					description={preview.error.message}
					descriptionClassName="select-text"
				/>
			</div>
		);
	}

	const data = preview.data;
	if (!data) return null;

	const highlightLines = target.lineStart
		? { start: target.lineStart, end: target.lineEnd }
		: null;

	return (
		<div className="flex flex-col">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle/60 px-3.5 py-2 text-[11px] text-muted-foreground">
				<div className="flex min-w-0 flex-wrap items-center gap-2 tabular">
					{!data.binary ? (
						<span>
							{t("inspector.lines", {
								formatted: formatNumber(data.lineCount),
							})}
						</span>
					) : null}
					<span>{formatFileSize(data.sizeBytes)}</span>
					{lineRangeLabel ? (
						<span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-foreground">
							{lineRangeLabel}
						</span>
					) : null}
				</div>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					onClick={() => void api.revealPath(data.resolvedPath).catch(() => {})}
					className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
				>
					<FolderOpen className="size-3" />
					<span>{t("inspector.revealInFinder")}</span>
				</Button>
			</div>

			{data.truncated ? (
				<div className="flex items-center gap-2 border-b border-border-subtle/60 bg-warning-surface px-3.5 py-1.5 text-[11px] text-warning">
					<AlertTriangle className="size-3.5 shrink-0" />
					<span>{t("inspector.fileTruncated")}</span>
				</div>
			) : null}

			{data.binary ? (
				<div className="px-3.5 py-8">
					<EmptyState
						title={t("inspector.fileBinary")}
						description={data.resolvedPath}
						descriptionClassName="select-text"
					/>
				</div>
			) : (
				<CodeViewer
					code={data.content}
					filePath={data.resolvedPath}
					showLineNumbers
					stripPrefixes={false}
					maxHeightClass={null}
					variant="flush"
					highlightLines={highlightLines}
					scrollToLine={target.lineStart ?? null}
				/>
			)}
		</div>
	);
}
