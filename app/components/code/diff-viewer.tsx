import type { ToolDiffInfo } from "@shared/types";
import { cn } from "cn";
import { diffLines, diffWordsWithSpace, parsePatch } from "diff";
import { Highlight } from "prism-react-renderer";
import { useMemo, useState } from "react";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";
import { useAppStore } from "~/lib/store";
import { APP_PRISM_THEME, inferCodeLanguage } from "./code-utils";

interface DiffRow {
	type: "context" | "add" | "del" | "hunk";
	oldLine: number | null;
	newLine: number | null;
	text: string;
	inlineHighlight?: Array<{ text: string; changed: boolean }>;
}

interface SplitRow {
	left: DiffRow | null;
	right: DiffRow | null;
}

function buildInlineChanges(
	oldText: string,
	newText: string,
): {
	oldParts: Array<{ text: string; changed: boolean }>;
	newParts: Array<{ text: string; changed: boolean }>;
} {
	const changes = diffWordsWithSpace(oldText, newText);
	const oldParts: Array<{ text: string; changed: boolean }> = [];
	const newParts: Array<{ text: string; changed: boolean }> = [];
	for (const part of changes) {
		if (part.removed) {
			oldParts.push({ text: part.value, changed: true });
		} else if (part.added) {
			newParts.push({ text: part.value, changed: true });
		} else {
			oldParts.push({ text: part.value, changed: false });
			newParts.push({ text: part.value, changed: false });
		}
	}
	return { oldParts, newParts };
}

function buildRowsFromUnified(unifiedDiff: string): DiffRow[] {
	try {
		const patches = parsePatch(unifiedDiff);
		if (patches.length > 0) {
			const rows: DiffRow[] = [];
			for (const patch of patches) {
				for (const hunk of patch.hunks) {
					rows.push({
						type: "hunk",
						oldLine: null,
						newLine: null,
						text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
					});
					let oldCursor = hunk.oldStart;
					let newCursor = hunk.newStart;
					for (const rawLine of hunk.lines) {
						const prefix = rawLine[0];
						const content = rawLine.slice(1);
						if (prefix === "+") {
							rows.push({
								type: "add",
								oldLine: null,
								newLine: newCursor,
								text: content,
							});
							newCursor += 1;
						} else if (prefix === "-") {
							rows.push({
								type: "del",
								oldLine: oldCursor,
								newLine: null,
								text: content,
							});
							oldCursor += 1;
						} else if (prefix === " ") {
							rows.push({
								type: "context",
								oldLine: oldCursor,
								newLine: newCursor,
								text: content,
							});
							oldCursor += 1;
							newCursor += 1;
						}
					}
				}
			}
			if (rows.length > 0) return annotateInlinePairs(rows);
		}
	} catch {}

	// Fallback line parser for headerless unified diff chunks
	const rows: DiffRow[] = [];
	let oldLine = 1;
	let newLine = 1;
	for (const line of unifiedDiff.replace(/\r\n/gu, "\n").split("\n")) {
		if (line.startsWith("@@")) {
			const match = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u);
			if (match?.[1] && match[2]) {
				oldLine = Number(match[1]);
				newLine = Number(match[2]);
			}
			rows.push({ type: "hunk", oldLine: null, newLine: null, text: line });
		} else if (line.startsWith("+++") || line.startsWith("---")) {
			// skip file header lines
		} else if (line.startsWith("+")) {
			rows.push({ type: "add", oldLine: null, newLine, text: line.slice(1) });
			newLine += 1;
		} else if (line.startsWith("-")) {
			rows.push({ type: "del", oldLine, newLine: null, text: line.slice(1) });
			oldLine += 1;
		} else {
			const content = line.startsWith(" ") ? line.slice(1) : line;
			rows.push({ type: "context", oldLine, newLine, text: content });
			oldLine += 1;
			newLine += 1;
		}
	}
	return annotateInlinePairs(rows);
}

function buildRowsFromBeforeAfter(before: string, after: string): DiffRow[] {
	const changes = diffLines(
		before.replace(/\r\n/gu, "\n"),
		after.replace(/\r\n/gu, "\n"),
	);
	const rows: DiffRow[] = [];
	let oldCursor = 1;
	let newCursor = 1;

	for (const change of changes) {
		const rawLines = change.value.split("\n");
		if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
			rawLines.pop();
		}
		for (const line of rawLines) {
			if (change.removed) {
				rows.push({
					type: "del",
					oldLine: oldCursor,
					newLine: null,
					text: line,
				});
				oldCursor += 1;
			} else if (change.added) {
				rows.push({
					type: "add",
					oldLine: null,
					newLine: newCursor,
					text: line,
				});
				newCursor += 1;
			} else {
				rows.push({
					type: "context",
					oldLine: oldCursor,
					newLine: newCursor,
					text: line,
				});
				oldCursor += 1;
				newCursor += 1;
			}
		}
	}
	return annotateInlinePairs(rows);
}

function annotateInlinePairs(rows: DiffRow[]): DiffRow[] {
	const result = [...rows];
	let i = 0;
	while (i < result.length) {
		const dels: number[] = [];
		const adds: number[] = [];
		while (i < result.length && result[i]?.type === "del") {
			dels.push(i);
			i += 1;
		}
		while (i < result.length && result[i]?.type === "add") {
			adds.push(i);
			i += 1;
		}
		if (dels.length > 0 && dels.length === adds.length) {
			for (let idx = 0; idx < dels.length; idx += 1) {
				const delIndex = dels[idx];
				const addIndex = adds[idx];
				if (delIndex === undefined || addIndex === undefined) continue;
				const delRow = result[delIndex];
				const addRow = result[addIndex];
				if (!delRow || !addRow) continue;
				if (delRow.text.length + addRow.text.length > 600) continue;
				const { oldParts, newParts } = buildInlineChanges(
					delRow.text,
					addRow.text,
				);
				result[delIndex] = { ...delRow, inlineHighlight: oldParts };
				result[addIndex] = { ...addRow, inlineHighlight: newParts };
			}
		}
		if (dels.length === 0 && adds.length === 0) i += 1;
	}
	return result;
}

function toSplitRows(rows: DiffRow[]): SplitRow[] {
	const split: SplitRow[] = [];
	let i = 0;
	while (i < rows.length) {
		const row = rows[i];
		if (!row) break;
		if (row.type === "hunk") {
			split.push({ left: row, right: row });
			i += 1;
			continue;
		}
		if (row.type === "context") {
			split.push({ left: row, right: row });
			i += 1;
			continue;
		}
		const dels: DiffRow[] = [];
		const adds: DiffRow[] = [];
		while (i < rows.length && rows[i]?.type === "del") {
			const item = rows[i];
			if (item) dels.push(item);
			i += 1;
		}
		while (i < rows.length && rows[i]?.type === "add") {
			const item = rows[i];
			if (item) adds.push(item);
			i += 1;
		}
		const maxLen = Math.max(dels.length, adds.length);
		for (let idx = 0; idx < maxLen; idx += 1) {
			split.push({
				left: dels[idx] ?? null,
				right: adds[idx] ?? null,
			});
		}
	}
	return split;
}

function HighlightedDiffLine({
	text,
	language,
	inlineHighlight,
	type,
	wrap,
}: {
	text: string;
	language: string;
	inlineHighlight?: Array<{ text: string; changed: boolean }>;
	type: DiffRow["type"];
	wrap: boolean;
}) {
	const wrapClass = cn(
		"select-text",
		wrap
			? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
			: "whitespace-pre",
	);
	if (inlineHighlight && inlineHighlight.length > 0) {
		return (
			<span className={wrapClass}>
				{inlineHighlight.map((part, idx) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: static diff segment
						key={idx}
						style={
							part.changed
								? {
										backgroundColor:
											type === "add"
												? "var(--diff-add-word-bg)"
												: "var(--diff-del-word-bg)",
									}
								: undefined
						}
						className={part.changed ? "rounded-[2px]" : undefined}
					>
						{part.text}
					</span>
				))}
			</span>
		);
	}

	return (
		<Highlight theme={APP_PRISM_THEME} code={text || " "} language={language}>
			{({ tokens, getTokenProps }) => {
				const lineTokens = tokens[0] ?? [];
				return (
					<span className={wrapClass}>
						{text.length === 0
							? ""
							: lineTokens.map((token, idx) => {
									const props = getTokenProps({ token });
									return (
										<span
											// biome-ignore lint/suspicious/noArrayIndexKey: token index
											key={idx}
											{...props}
										/>
									);
								})}
					</span>
				);
			}}
		</Highlight>
	);
}

export function DiffViewer({
	diff,
	filePath,
	language,
	allowSplit = true,
	defaultMode = "unified",
	mode: controlledMode,
	onModeChange,
	hideHeader = false,
	maxHeightClass = "max-h-72",
	wrap,
	variant = "contained",
	className,
}: {
	diff: ToolDiffInfo;
	filePath?: string | null;
	language?: string | null;
	allowSplit?: boolean;
	defaultMode?: "unified" | "split";
	mode?: "unified" | "split";
	onModeChange?: (mode: "unified" | "split") => void;
	hideHeader?: boolean;
	maxHeightClass?: string | null;
	wrap?: boolean;
	variant?: "contained" | "flush";
	className?: string;
}) {
	const t = useT();
	const storeCodeWrap = useAppStore((state) => state.sessionWorkspace.codeWrap);
	const effectiveWrap = wrap ?? storeCodeWrap;
	const [internalMode, setInternalMode] = useState<"unified" | "split">(
		defaultMode,
	);
	const mode = controlledMode ?? internalMode;
	const setMode = (next: "unified" | "split") => {
		if (controlledMode === undefined) setInternalMode(next);
		onModeChange?.(next);
	};
	const resolvedLanguage = useMemo(
		() => inferCodeLanguage(filePath, language),
		[filePath, language],
	);

	const rows = useMemo<DiffRow[]>(() => {
		if (diff.unifiedDiff?.trim()) {
			return buildRowsFromUnified(diff.unifiedDiff);
		}
		const before = diff.targetPreview ?? "";
		const after = diff.replacementPreview ?? "";
		if (!before && !after) return [];
		return buildRowsFromBeforeAfter(before, after);
	}, [diff.unifiedDiff, diff.targetPreview, diff.replacementPreview]);

	const splitRows = useMemo(
		() => (mode === "split" ? toSplitRows(rows) : []),
		[mode, rows],
	);

	if (rows.length === 0) return null;

	const content =
		mode === "split" ? (
			<div
				className={cn(
					"py-3 font-mono text-[11.5px] leading-[1.65]",
					effectiveWrap ? "w-full" : "min-w-full w-max",
				)}
			>
				{splitRows.map((pair, idx) => {
					if (pair.left?.type === "hunk") {
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: hunk header row
								key={idx}
								className="select-none bg-muted/60 px-3 py-1 text-[10px] text-muted-foreground"
							>
								{pair.left.text}
							</div>
						);
					}
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: split diff row
							key={idx}
							className={cn(
								"grid divide-x divide-border/50",
								effectiveWrap
									? "grid-cols-2"
									: "grid-cols-[minmax(280px,1fr)_minmax(280px,1fr)]",
							)}
						>
							<div
								className="flex min-w-0 items-start px-2"
								style={
									pair.left?.type === "del"
										? { backgroundColor: "var(--diff-del-bg)" }
										: undefined
								}
							>
								<span className="mr-2 w-8 shrink-0 select-none text-right text-[10px] text-muted-foreground/75 tabular">
									{pair.left?.oldLine ?? ""}
								</span>
								<span className="mr-1.5 w-3 shrink-0 select-none text-destructive">
									{pair.left?.type === "del" ? "-" : " "}
								</span>
								{pair.left ? (
									<HighlightedDiffLine
										text={pair.left.text}
										language={resolvedLanguage}
										inlineHighlight={pair.left.inlineHighlight}
										type={pair.left.type}
										wrap={effectiveWrap}
									/>
								) : null}
							</div>
							<div
								className="flex min-w-0 items-start px-2"
								style={
									pair.right?.type === "add"
										? { backgroundColor: "var(--diff-add-bg)" }
										: undefined
								}
							>
								<span className="mr-2 w-8 shrink-0 select-none text-right text-[10px] text-muted-foreground/75 tabular">
									{pair.right?.newLine ?? ""}
								</span>
								<span className="mr-1.5 w-3 shrink-0 select-none text-success">
									{pair.right?.type === "add" ? "+" : " "}
								</span>
								{pair.right ? (
									<HighlightedDiffLine
										text={pair.right.text}
										language={resolvedLanguage}
										inlineHighlight={pair.right.inlineHighlight}
										type={pair.right.type}
										wrap={effectiveWrap}
									/>
								) : null}
							</div>
						</div>
					);
				})}
			</div>
		) : (
			<div
				className={cn(
					"select-text py-3 font-mono text-[11.5px] leading-[1.65]",
					effectiveWrap ? "w-full" : "min-w-full w-max",
				)}
			>
				{rows.map((row, idx) => {
					if (row.type === "hunk") {
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: diff hunk row
								key={idx}
								className="select-none bg-muted/60 px-3 py-1 text-[10px] text-muted-foreground"
							>
								{row.text}
							</div>
						);
					}
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: diff row
							key={idx}
							className="flex items-start px-2"
							style={
								row.type === "add"
									? { backgroundColor: "var(--diff-add-bg)" }
									: row.type === "del"
										? { backgroundColor: "var(--diff-del-bg)" }
										: undefined
							}
						>
							<span className="mr-1.5 w-7 shrink-0 select-none text-right text-[10px] text-muted-foreground/75 tabular">
								{row.oldLine ?? ""}
							</span>
							<span className="mr-2 w-7 shrink-0 select-none text-right text-[10px] text-muted-foreground/75 tabular">
								{row.newLine ?? ""}
							</span>
							<span
								className={cn(
									"mr-1.5 w-3 shrink-0 select-none font-medium",
									row.type === "add"
										? "text-success"
										: row.type === "del"
											? "text-destructive"
											: "text-transparent",
								)}
							>
								{row.type === "add" ? "+" : row.type === "del" ? "-" : " "}
							</span>
							<HighlightedDiffLine
								text={row.text}
								language={resolvedLanguage}
								inlineHighlight={row.inlineHighlight}
								type={row.type}
								wrap={effectiveWrap}
							/>
						</div>
					);
				})}
			</div>
		);

	const isFlush = variant === "flush";

	return (
		<div
			className={cn(
				isFlush
					? "overflow-hidden bg-transparent"
					: "overflow-hidden rounded-xl bg-surface/65",
				className,
			)}
		>
			{!hideHeader ? (
				<div
					className={cn(
						"flex select-none items-center justify-between gap-2 text-[11px]",
						isFlush
							? "border-b border-border-subtle px-3 py-1.5"
							: "bg-surface px-3 py-1.5",
					)}
				>
					<div className="flex min-w-0 items-center gap-2">
						{filePath ? (
							<span
								className="truncate font-mono text-foreground/90"
								title={filePath}
							>
								{filePath}
							</span>
						) : null}
						{diff.movePath ? (
							<span className="truncate font-mono text-[10px] text-muted-foreground">
								-&gt; {diff.movePath}
							</span>
						) : null}
						<span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tabular">
							{diff.added > 0 ? (
								<span className="text-success">+{diff.added}</span>
							) : null}
							{diff.removed > 0 ? (
								<span className="text-destructive">-{diff.removed}</span>
							) : null}
						</span>
					</div>
					{allowSplit ? (
						<div className="inline-flex shrink-0 items-center rounded-lg bg-surface p-0.5 text-[10px]">
							<button
								type="button"
								onClick={() => setMode("unified")}
								className={cn(
									"rounded-md px-2 py-0.5 transition-colors",
									mode === "unified"
										? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{t("diff.unified")}
							</button>
							<button
								type="button"
								onClick={() => setMode("split")}
								className={cn(
									"rounded-md px-2 py-0.5 transition-colors",
									mode === "split"
										? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{t("diff.split")}
							</button>
						</div>
					) : null}
				</div>
			) : null}
			{maxHeightClass ? (
				<ScrollArea
					className={maxHeightClass}
					overflow={effectiveWrap ? "y" : "both"}
				>
					{content}
				</ScrollArea>
			) : (
				<div
					className={cn(
						"w-full",
						effectiveWrap ? "overflow-x-hidden" : "overflow-x-auto",
					)}
				>
					{content}
				</div>
			)}
		</div>
	);
}
