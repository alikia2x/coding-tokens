import type {
	HarnessName,
	LinkedSessionSummary,
	MessageQuote,
} from "@shared/types";
import { cn } from "cn";
import {
	ChevronDown,
	ChevronUp,
	FileText,
	MessageSquareQuote,
} from "lucide-react";
import { memo, useState } from "react";
import { inferCodeLanguage } from "~/components/code/code-utils";
import { CodeViewer } from "~/components/code/code-viewer";
import { ChatMarkdown } from "~/components/markdown/chat-markdown";
import { useInspectorPushHistory } from "~/components/sessions/inspector-context";
import { useT } from "~/lib/i18n";
import { useAppStore } from "~/lib/store";

function shortenPath(value: string): string {
	return value
		.replace(/^file:\/\//u, "")
		.replace(/^\/Users\/[^/]+\//u, "~/")
		.replace(/^\/home\/[^/]+\//u, "~/");
}

function formatLineLabel(startLine?: number, endLine?: number): string | null {
	if (!startLine || startLine <= 0) return null;
	if (endLine && endLine > startLine) {
		return `L${startLine}-${endLine}`;
	}
	return `L${startLine}`;
}

export const MessageQuoteBlock = memo(function MessageQuoteBlock({
	quote,
	sessionCwd,
	childSessions,
	harness,
}: {
	quote: MessageQuote;
	sessionCwd?: string | null;
	childSessions?: LinkedSessionSummary[];
	harness?: HarnessName;
}) {
	const t = useT();
	const [expanded, setExpanded] = useState(false);
	const openInspector = useAppStore((state) => state.openInspector);
	const pushHistory = useInspectorPushHistory();

	const lineLabel = formatLineLabel(quote.startLine, quote.endLine);
	const displayPath = quote.filePath ? shortenPath(quote.filePath) : null;
	const language = quote.filePath ? inferCodeLanguage(quote.filePath) : "plain";
	const isCodeSnippet = Boolean(
		(quote.kind === "file" || quote.kind === "review") &&
			quote.filePath &&
			language !== "plain" &&
			language !== "markdown",
	);
	const rawText = quote.text ?? "";
	const isLongText =
		!isCodeSnippet &&
		(rawText.split(/\r?\n/u).length > 6 || rawText.length > 360);

	const showHeader = Boolean(
		quote.filePath ||
			lineLabel ||
			quote.kind === "review" ||
			quote.kind === "file" ||
			quote.kind === "side_question" ||
			quote.label,
	);

	const kindLabel =
		quote.kind === "review"
			? t("session.review")
			: quote.kind === "file"
				? t("session.quoteFile")
				: quote.kind === "side_question"
					? (quote.label ?? t("session.quoteSideQuestion"))
					: (quote.label ?? t("session.quote"));

	const HeaderIcon =
		quote.kind === "review"
			? MessageSquareQuote
			: quote.kind === "file"
				? FileText
				: null;

	return (
		<div className="space-y-1.5">
			<div className="rounded-r-lg border-l-[3px] border-info/70 bg-background/45 px-3 py-2">
				{showHeader ? (
					<div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
						{HeaderIcon ? (
							<HeaderIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
						) : null}
						<span className="font-medium text-foreground/80">{kindLabel}</span>
						{quote.filePath && displayPath ? (
							<button
								type="button"
								onClick={() =>
									openInspector(
										{
											kind: "file",
											id: `file:${quote.filePath}`,
											path: quote.filePath as string,
											cwd: sessionCwd ?? null,
											lineStart: quote.startLine,
											lineEnd: quote.endLine,
										},
										"structured",
										{ pushHistory },
									)
								}
								title={displayPath}
								className="min-w-0 max-w-full cursor-pointer truncate font-mono text-[11px] text-link underline-offset-2 hover:underline"
							>
								{displayPath}
							</button>
						) : null}
						{lineLabel ? (
							<span className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-foreground/85 tabular">
								{lineLabel}
							</span>
						) : null}
					</div>
				) : null}

				{rawText ? (
					isCodeSnippet ? (
						<CodeViewer
							code={rawText}
							filePath={quote.filePath}
							startLine={quote.startLine}
							showLineNumbers={Boolean(quote.startLine)}
							stripPrefixes={false}
							showHeader={false}
							maxHeightClass={expanded ? "max-h-[28rem]" : "max-h-40"}
						/>
					) : (
						<>
							<div
								className={cn(
									!expanded && isLongText && "max-h-36 overflow-hidden",
								)}
							>
								<ChatMarkdown
									content={rawText}
									sessionCwd={sessionCwd}
									childSessions={childSessions}
									harness={harness}
									className="chat-markdown-quote"
								/>
							</div>
							{isLongText ? (
								<button
									type="button"
									aria-expanded={expanded}
									onClick={() => setExpanded((value) => !value)}
									className="mt-1 inline-flex cursor-pointer select-none items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
								>
									{expanded ? (
										<>
											<ChevronUp className="size-3" />
											<span>{t("session.quoteShowLess")}</span>
										</>
									) : (
										<>
											<ChevronDown className="size-3" />
											<span>{t("session.quoteShowMore")}</span>
										</>
									)}
								</button>
							) : null}
						</>
					)
				) : null}
			</div>

			{quote.comment ? (
				<ChatMarkdown
					content={quote.comment}
					sessionCwd={sessionCwd}
					childSessions={childSessions}
					harness={harness}
				/>
			) : null}
		</div>
	);
});
