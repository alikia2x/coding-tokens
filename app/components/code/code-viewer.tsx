import { cn } from "cn";
import { Highlight } from "prism-react-renderer";
import { useEffect, useMemo, useRef } from "react";
import { CopyButton } from "~/components/copy-button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";
import { useAppStore } from "~/lib/store";
import {
	APP_PRISM_THEME,
	inferCodeLanguage,
	stripLineNumberPrefixes,
} from "./code-utils";

export function CodeViewer({
	code,
	language,
	filePath,
	startLine,
	lineRange,
	showLineNumbers = true,
	stripPrefixes = true,
	maxHeightClass = "max-h-72",
	showHeader = false,
	hideHeader = false,
	wrap,
	variant = "contained",
	highlightLines,
	scrollToLine,
	className,
}: {
	code: string;
	language?: string | null;
	filePath?: string | null;
	startLine?: number | null;
	lineRange?: string | null;
	showLineNumbers?: boolean;
	stripPrefixes?: boolean;
	maxHeightClass?: string | null;
	showHeader?: boolean;
	hideHeader?: boolean;
	wrap?: boolean;
	variant?: "contained" | "flush";
	highlightLines?: { start: number; end?: number } | null;
	scrollToLine?: number | null;
	className?: string;
}) {
	const t = useT();
	const containerRef = useRef<HTMLDivElement>(null);
	const storeCodeWrap = useAppStore((state) => state.sessionWorkspace.codeWrap);
	const effectiveWrap = wrap ?? storeCodeWrap;
	const resolvedLanguage = useMemo(
		() => inferCodeLanguage(filePath, language),
		[filePath, language],
	);
	const prepared = useMemo(
		() =>
			stripPrefixes
				? stripLineNumberPrefixes(code, startLine, lineRange)
				: {
						code: code.replace(/\r\n/gu, "\n"),
						lines: code.replace(/\r\n/gu, "\n").split("\n"),
						startLine: startLine ?? 1,
						strippedPrefixes: false,
					},
		[code, stripPrefixes, startLine, lineRange],
	);

	const lineDigits = String(
		prepared.startLine + Math.max(0, prepared.lines.length - 1),
	).length;
	const gutterMinWidth = Math.max(2, lineDigits);

	useEffect(() => {
		if (!scrollToLine || scrollToLine <= 0) return;
		const container = containerRef.current;
		if (!container) return;
		const lineEl = container.querySelector<HTMLElement>(
			`[data-line-number="${scrollToLine}"]`,
		);
		lineEl?.scrollIntoView?.({ block: "center" });
	}, [scrollToLine]);

	const body = (
		<Highlight
			theme={APP_PRISM_THEME}
			code={prepared.code}
			language={resolvedLanguage}
		>
			{({
				className: prismClass,
				style,
				tokens,
				getLineProps,
				getTokenProps,
			}) => (
				<pre
					className={cn(
						prismClass,
						effectiveWrap
							? "m-0 w-full select-text py-3 font-mono text-[12px] leading-[1.65]"
							: "m-0 min-w-full w-max select-text py-3 font-mono text-[12px] leading-[1.65]",
					)}
					style={style}
				>
					{tokens.map((line, index) => {
						const lineProps = getLineProps({ line });
						const lineNumber = prepared.startLine + index;
						const isSingleEmptyTrailing =
							index === tokens.length - 1 &&
							line.length === 1 &&
							line[0]?.empty;
						if (
							isSingleEmptyTrailing &&
							prepared.lines.length < tokens.length
						) {
							return null;
						}
						const isHighlighted = Boolean(
							highlightLines &&
								lineNumber >= highlightLines.start &&
								lineNumber <= (highlightLines.end ?? highlightLines.start),
						);
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: static code line order
								key={index}
								data-line-number={lineNumber}
								{...lineProps}
								className={cn(
									lineProps.className,
									"flex items-start px-3.5 hover:bg-hover/40",
									isHighlighted &&
										"border-l-2 border-info bg-info-surface/80 pl-[12px]",
								)}
							>
								{showLineNumbers ? (
									<span
										aria-hidden="true"
										className="mr-3 shrink-0 select-none text-right text-[10.5px] text-muted-foreground/75 tabular"
										style={{ minWidth: `${gutterMinWidth}ch` }}
									>
										{lineNumber}
									</span>
								) : null}
								<span
									className={
										effectiveWrap
											? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
											: "whitespace-pre"
									}
								>
									{line.map((token, tokenIdx) => {
										const tokenProps = getTokenProps({ token });
										return (
											<span
												// biome-ignore lint/suspicious/noArrayIndexKey: token index within line
												key={tokenIdx}
												{...tokenProps}
											/>
										);
									})}
								</span>
							</div>
						);
					})}
				</pre>
			)}
		</Highlight>
	);

	const isFlush = variant === "flush";

	return (
		<div
			ref={containerRef}
			className={cn(
				isFlush
					? "overflow-hidden bg-transparent"
					: "overflow-hidden rounded-xl bg-surface/70",
				className,
			)}
		>
			{showHeader && !hideHeader ? (
				<div
					className={cn(
						"flex select-none items-center justify-between gap-2 px-3 py-1.5 text-[11px]",
						isFlush ? "border-b border-border-subtle" : "bg-surface",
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
						{lineRange ? (
							<span className="shrink-0 font-mono text-[10.5px] text-muted-foreground tabular">
								{lineRange}
							</span>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{resolvedLanguage !== "plain" ? (
							<span className="font-mono text-[10.5px] text-muted-foreground">
								{resolvedLanguage}
							</span>
						) : null}
						<CopyButton value={prepared.code} label={t("common.copy")} />
					</div>
				</div>
			) : null}
			{maxHeightClass ? (
				<ScrollArea
					className={maxHeightClass}
					overflow={effectiveWrap ? "y" : "both"}
				>
					{body}
				</ScrollArea>
			) : (
				<div
					className={cn(
						"w-full",
						effectiveWrap ? "overflow-x-hidden" : "overflow-x-auto",
					)}
				>
					{body}
				</div>
			)}
		</div>
	);
}
