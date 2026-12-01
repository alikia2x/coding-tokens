import { cn } from "cn";
import { Highlight } from "prism-react-renderer";
import { useMemo } from "react";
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
	className?: string;
}) {
	const t = useT();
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
							? "m-0 w-full py-3 font-mono text-[12px] leading-[1.65]"
							: "m-0 min-w-full w-max py-3 font-mono text-[12px] leading-[1.65]",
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
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: static code line order
								key={index}
								{...lineProps}
								className={cn(
									lineProps.className,
									"flex items-start px-3.5 hover:bg-hover/40",
								)}
							>
								{showLineNumbers ? (
									<span
										aria-hidden="true"
										className="mr-3 shrink-0 select-none text-right text-[10.5px] text-muted-foreground/55 tabular"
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
						"flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]",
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
							<span className="shrink-0 rounded-md bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular">
								{lineRange}
							</span>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{resolvedLanguage !== "plain" ? (
							<span className="rounded-md bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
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
