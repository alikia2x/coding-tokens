import type { ToolSearchMatch } from "@shared/types";
import { FileText } from "lucide-react";
import { useMemo } from "react";
import { Highlight } from "~/components/highlight";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";
import { parseSearchMatchesFallback } from "./code-utils";

export function SearchMatchesViewer({
	matches,
	outputPreview,
	query,
	scope,
	matchSummary,
	maxHeightClass = "max-h-64",
	variant = "contained",
}: {
	matches?: ToolSearchMatch[];
	outputPreview?: string;
	query?: string;
	scope?: string;
	matchSummary?: string;
	maxHeightClass?: string | null;
	variant?: "contained" | "flush";
}) {
	const t = useT();
	const resolvedMatches = useMemo(() => {
		if (matches && matches.length > 0) return matches;
		if (outputPreview) return parseSearchMatchesFallback(outputPreview);
		return [];
	}, [matches, outputPreview]);

	const grouped = useMemo(() => {
		const map = new Map<string, ToolSearchMatch[]>();
		for (const item of resolvedMatches) {
			const list = map.get(item.filePath) ?? [];
			list.push(item);
			map.set(item.filePath, list);
		}
		return [...map.entries()];
	}, [resolvedMatches]);

	const terms = useMemo(
		() =>
			query
				? query
						.split(/[\s|]+/u)
						.map((term) => term.trim())
						.filter((term) => term.length >= 2)
				: [],
		[query],
	);

	const header = (
		<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
			{query ? (
				<div className="flex items-baseline gap-1.5">
					<span className="select-none text-[10px] text-muted-foreground">
						{t("tool.query")}
					</span>
					<span className="select-text font-mono text-foreground">{query}</span>
				</div>
			) : null}
			{scope ? (
				<div className="flex items-baseline gap-1.5">
					<span className="select-none text-[10px] text-muted-foreground">
						{t("tool.scope")}
					</span>
					<span className="select-text font-mono text-muted-foreground">
						{scope}
					</span>
				</div>
			) : null}
			{matchSummary ? (
				<div className="flex items-baseline gap-1.5">
					<span className="select-none text-[10px] text-muted-foreground">
						{t("tool.matches")}
					</span>
					<span className="select-text font-mono text-foreground/85">
						{matchSummary}
					</span>
				</div>
			) : null}
		</div>
	);

	const isFlush = variant === "flush";

	if (grouped.length === 0) {
		return (
			<div className="space-y-1.5">
				{header}
				{outputPreview ? (
					<div
						className={
							isFlush
								? "overflow-hidden bg-transparent"
								: "overflow-hidden rounded-xl bg-surface/70"
						}
					>
						<ScrollArea className={maxHeightClass ?? undefined} overflow="both">
							<pre className="m-0 select-text whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-[1.5] text-muted-foreground">
								{outputPreview}
							</pre>
						</ScrollArea>
					</div>
				) : null}
			</div>
		);
	}

	const listBody = (
		<div className="space-y-2 p-1">
			{grouped.map(([filePath, items]) => (
				<div key={filePath} className="rounded-lg py-1">
					<div className="flex items-center gap-1.5 px-2 py-0.5 font-mono text-[11px] font-medium text-foreground/90">
						<FileText className="size-3 shrink-0 text-muted-foreground" />
						<span className="select-text truncate" title={filePath}>
							{filePath}
						</span>
						<span className="ml-auto shrink-0 select-none text-[10px] text-muted-foreground tabular">
							{items.length}
						</span>
					</div>
					{items.some((item) => item.text || item.line !== undefined) ? (
						<div className="mt-0.5 space-y-0.5">
							{items.map((item, idx) =>
								item.text || item.line !== undefined ? (
									<div
										key={`${filePath}-${item.line ?? idx}`}
										className="flex items-start gap-2 rounded-md px-2 py-0.5 font-mono text-[11px] leading-[1.45] hover:bg-hover/60"
									>
										{item.line !== undefined ? (
											<span className="w-8 shrink-0 select-none text-right text-[10px] text-muted-foreground/65 tabular">
												{item.line}
											</span>
										) : null}
										<span className="min-w-0 flex-1 select-text break-all text-foreground/80">
											{terms.length > 0 ? (
												<Highlight text={item.text} terms={terms} />
											) : (
												item.text
											)}
										</span>
									</div>
								) : null,
							)}
						</div>
					) : null}
				</div>
			))}
		</div>
	);

	return (
		<div className="space-y-2">
			{header}
			<div
				className={
					isFlush
						? "overflow-hidden bg-transparent"
						: "overflow-hidden rounded-xl bg-surface/65"
				}
			>
				{maxHeightClass ? (
					<ScrollArea className={maxHeightClass} overflow="y">
						{listBody}
					</ScrollArea>
				) : (
					listBody
				)}
			</div>
		</div>
	);
}
