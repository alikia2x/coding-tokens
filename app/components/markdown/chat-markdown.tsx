import type { HarnessName, LinkedSessionSummary } from "@shared/types";
import { cn } from "cn";
import { useMemo } from "react";
import ReactMarkdown, {
	type Components,
	defaultUrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeViewer } from "~/components/code/code-viewer";
import { useInspectorPushHistory } from "~/components/sessions/inspector-context";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useAppStore } from "~/lib/store";
import { type ParsedChatLink, parseChatLinkHref } from "./parse-link";

export { type ParsedChatLink, parseChatLinkHref };
export const REMARK_PLUGINS = [remarkGfm];

function chatUrlTransform(url: string): string {
	const trimmed = url.trim();
	const parsed = parseChatLinkHref(trimmed, "/");
	if (parsed?.kind === "file" || parsed?.kind === "subagent") {
		return trimmed;
	}
	return defaultUrlTransform(url);
}

function buildFallbackChildSession(
	sessionId: string,
	harness?: HarnessName,
): LinkedSessionSummary {
	const resolvedHarness = harness ?? "codex";
	return {
		key: `${resolvedHarness}:${sessionId}`,
		harness: resolvedHarness,
		sessionId,
		title: sessionId,
		isSubagent: true,
		isReview: false,
		startedAt: null,
		lastActivityAt: null,
		totals: {
			sessions: 1,
			messages: 0,
			requests: 0,
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
			costUsd: 0,
			estimatedRequests: 0,
			unpricedRequests: 0,
		},
		hasTranscript: true,
	};
}

export function ChatMarkdown({
	content,
	sessionCwd,
	childSessions,
	harness,
	className,
	codeMaxHeightClass = "max-h-80",
}: {
	content: string;
	sessionCwd?: string | null;
	childSessions?: LinkedSessionSummary[];
	harness?: HarnessName;
	className?: string;
	codeMaxHeightClass?: string | null;
}) {
	const openInspector = useAppStore((state) => state.openInspector);
	const pushHistory = useInspectorPushHistory();

	const components = useMemo<Components>(
		() => ({
			pre: ({ node: _node, children }) => <>{children}</>,
			code: ({ node: _node, className: codeClass, children, ...props }) => {
				const match = /language-([^\s]+)/u.exec(codeClass ?? "");
				const text = String(children ?? "").replace(/\n$/u, "");
				if (match || text.includes("\n")) {
					return (
						<CodeViewer
							code={text}
							language={match?.[1] ?? "plain"}
							showLineNumbers={false}
							stripPrefixes={false}
							showHeader={Boolean(match?.[1])}
							maxHeightClass={codeMaxHeightClass}
							className="my-2.5"
						/>
					);
				}
				return (
					<code className={codeClass} {...props}>
						{children}
					</code>
				);
			},
			table: ({ node: _node, className: tableClass, ...props }) => (
				<ScrollArea
					className="chat-markdown-table"
					overflow="x"
					contentClassName="pb-2.5"
				>
					<table className={tableClass} {...props} />
				</ScrollArea>
			),
			a: ({ node: _node, href, children, ...props }) => {
				const parsed = parseChatLinkHref(href, sessionCwd);
				if (parsed?.kind === "file") {
					return (
						<a
							href={href}
							onClick={(event) => {
								event.preventDefault();
								openInspector(
									{
										kind: "file",
										id: `file:${parsed.path}`,
										path: parsed.path,
										cwd: parsed.cwd,
										lineStart: parsed.lineStart,
										lineEnd: parsed.lineEnd,
									},
									"structured",
									{ pushHistory },
								);
							}}
							{...props}
						>
							{children}
						</a>
					);
				}
				if (parsed?.kind === "subagent") {
					return (
						<a
							href={href}
							onClick={(event) => {
								event.preventDefault();
								const matched = childSessions?.find(
									(child) =>
										child.sessionId === parsed.sessionId ||
										child.key === parsed.sessionId ||
										child.key.endsWith(`:${parsed.sessionId}`),
								);
								const childSession =
									matched ??
									buildFallbackChildSession(parsed.sessionId, harness);
								openInspector(
									{
										kind: "subagent",
										id: `subagent:${childSession.sessionId}`,
										harness: matched?.harness ?? harness,
										childSession,
										cwd: sessionCwd,
									},
									"structured",
									{ pushHistory },
								);
							}}
							{...props}
						>
							{children}
						</a>
					);
				}
				if (parsed?.kind === "external") {
					return (
						<a href={parsed.href} target="_blank" rel="noreferrer" {...props}>
							{children}
						</a>
					);
				}
				return (
					<a href={href} {...props}>
						{children}
					</a>
				);
			},
		}),
		[
			sessionCwd,
			childSessions,
			harness,
			codeMaxHeightClass,
			openInspector,
			pushHistory,
		],
	);

	return (
		<div className={cn("chat-markdown select-text", className)}>
			<ReactMarkdown
				remarkPlugins={REMARK_PLUGINS}
				urlTransform={chatUrlTransform}
				components={components}
			>
				{content}
			</ReactMarkdown>
		</div>
	);
}
