import type { MessageQuote, MessageSegment } from "../../shared/types";
import {
	inferLanguageFromPath,
	shortenDisplayPath,
} from "../tools/content-clean";
import { objectOrEmpty, textOrNull } from "../util";

/** Format 1-based line bounds into `L7` or `L40-68`. */
export function formatQuoteLineRange(
	startLine?: number,
	endLine?: number,
): string | undefined {
	if (!startLine || startLine <= 0) return undefined;
	if (endLine && endLine > startLine) {
		return `L${startLine}-${endLine}`;
	}
	return `L${startLine}`;
}

/** Decode a `file://` URI into a local filesystem path when applicable. */
export function decodeFileUriToPath(uri: string): string {
	const trimmed = uri.trim();
	if (!/^file:\/\//iu.test(trimmed)) return trimmed;
	let stripped = trimmed.replace(/^file:\/\/(?:localhost)?/iu, "");
	if (/^\/[a-zA-Z]:[/\\]/u.test(stripped)) {
		stripped = stripped.slice(1);
	}
	try {
		return decodeURIComponent(stripped);
	} catch {
		return stripped;
	}
}

function safeCodeFence(content: string, language?: string): string {
	const longestRun = Math.max(
		0,
		...(content.match(/`+/gu) ?? []).map((match) => match.length),
	);
	const fence = "`".repeat(Math.max(3, longestRun + 1));
	return `${fence}${language ?? ""}\n${content}\n${fence}`;
}

function toBlockquote(text: string): string {
	return text
		.replace(/\r\n/gu, "\n")
		.split("\n")
		.map((line) => (line.length > 0 ? `> ${line}` : ">"))
		.join("\n");
}

/**
 * Format a single structured quote into a unified Markdown blockquote block
 * shared across Markdown export and canonical `TranscriptItem.text`.
 */
export function formatQuoteMarkdown(quote: MessageQuote): string {
	let header: string | undefined;
	if (quote.filePath || quote.kind === "file" || quote.kind === "review") {
		const label = quote.kind === "review" ? "Review" : "File";
		const displayPath = quote.filePath
			? shortenDisplayPath(quote.filePath)
			: undefined;
		const lineRange = formatQuoteLineRange(quote.startLine, quote.endLine);
		const target = displayPath
			? `\`${displayPath}${lineRange ? `#${lineRange}` : ""}\``
			: lineRange
				? `\`${lineRange}\``
				: undefined;
		header = target ? `> **${label}** ${target}` : `> **${label}**`;
	} else if (quote.kind === "side_question") {
		header = quote.label ? `> **${quote.label}**` : "> **Side question**";
	} else if (quote.label) {
		header = `> **${quote.label}**`;
	}

	const rawText = quote.text?.replace(/^\r?\n+|\r?\n+$/gu, "");
	let body: string | undefined;
	if (rawText) {
		const language =
			(quote.kind === "file" || quote.kind === "review") && quote.filePath
				? inferLanguageFromPath(quote.filePath)
				: undefined;
		const formattedBody =
			language && language !== "markdown"
				? safeCodeFence(rawText.replace(/\r\n/gu, "\n"), language)
				: rawText;
		body = toBlockquote(formattedBody);
	}

	const blocks: string[] = [];
	if (header && body) {
		blocks.push(`${header}\n>\n${body}`);
	} else if (header) {
		blocks.push(header);
	} else if (body) {
		blocks.push(body);
	}

	const comment = quote.comment?.trim();
	if (comment) {
		blocks.push(comment);
	}
	return blocks.join("\n\n");
}

/** Merge adjacent text segments and drop empty segments. */
export function normalizeMessageSegments(
	segments: readonly MessageSegment[],
): MessageSegment[] {
	const merged: MessageSegment[] = [];
	for (const segment of segments) {
		if (segment.type === "text") {
			const trimmed = segment.text.trim();
			if (!trimmed) continue;
			const prev = merged.at(-1);
			if (prev?.type === "text") {
				prev.text = `${prev.text}\n\n${trimmed}`;
			} else {
				merged.push({ type: "text", text: trimmed });
			}
		} else {
			const hasContent = Boolean(
				segment.quote.text?.trim() ||
					segment.quote.comment?.trim() ||
					segment.quote.filePath?.trim(),
			);
			if (!hasContent) continue;
			merged.push({
				type: "quote",
				quote: {
					...segment.quote,
					text:
						segment.quote.text?.replace(/^\r?\n+|\r?\n+$/gu, "") || undefined,
					comment: segment.quote.comment?.trim() || undefined,
					filePath: segment.quote.filePath?.trim() || undefined,
					label: segment.quote.label?.trim() || undefined,
				},
			});
		}
	}
	return merged;
}

/** Render ordered message segments into unified Markdown text. */
export function formatSegmentsMarkdown(
	segments: readonly MessageSegment[],
): string {
	return segments
		.map((segment) =>
			segment.type === "text"
				? segment.text.trim()
				: formatQuoteMarkdown(segment.quote),
		)
		.filter(Boolean)
		.join("\n\n");
}

const T3_CITATION_LINK_RE = /\[([^\]]*)\]\((t3-citation:\/\/[^\s)]+)\)/giu;

/**
 * Parse `[Assistant quote](t3-citation://...)` links inside text into
 * structured quote and text segments. Returns `null` when no citation links exist.
 */
export function parseT3CitationSegments(
	value: string,
): MessageSegment[] | null {
	if (!value.includes("t3-citation://")) return null;
	const segments: MessageSegment[] = [];
	let lastIndex = 0;
	let matchedAny = false;

	for (const match of value.matchAll(T3_CITATION_LINK_RE)) {
		const href = match[2];
		const matchIndex = match.index ?? 0;
		if (!href) continue;
		let parsedUrl: URL;
		try {
			parsedUrl = new URL(href);
		} catch {
			continue;
		}
		const quotedText = parsedUrl.searchParams
			.get("text")
			?.replace(/^\r?\n+|\r?\n+$/gu, "");
		const comment = parsedUrl.searchParams.get("comment")?.trim();
		if (!quotedText && !comment) continue;

		matchedAny = true;
		const before = value.slice(lastIndex, matchIndex).trim();
		if (before) segments.push({ type: "text", text: before });
		segments.push({
			type: "quote",
			quote: {
				kind: "quote",
				...(quotedText ? { text: quotedText } : {}),
				...(comment ? { comment } : {}),
			},
		});
		lastIndex = matchIndex + match[0].length;
	}

	if (!matchedAny) return null;
	const tail = value.slice(lastIndex).trim();
	if (tail) segments.push({ type: "text", text: tail });
	return normalizeMessageSegments(segments);
}

/**
 * Parse Codex `<response-annotations>` JSON blocks into structured quote segments.
 * Returns `null` when no valid `<response-annotations>` block is present.
 */
export function parseCodexAnnotationSegments(
	value: string,
): MessageSegment[] | null {
	const block =
		/<response-annotations>\s*([\s\S]*?)\s*<\/response-annotations>/iu.exec(
			value,
		);
	if (!block?.[1]) return null;
	try {
		const parsed: unknown = JSON.parse(block[1]);
		if (!Array.isArray(parsed)) return null;
		const segments: MessageSegment[] = [];
		for (const entry of parsed) {
			const record = objectOrEmpty(entry);
			const selected = textOrNull(record.text)?.replace(
				/^\r?\n+|\r?\n+$/gu,
				"",
			);
			const comment = textOrNull(record.annotation)?.trim();
			if (!selected && !comment) continue;
			if (!selected && comment) {
				segments.push({ type: "text", text: comment });
				continue;
			}
			segments.push({
				type: "quote",
				quote: {
					kind: "quote",
					...(selected ? { text: selected } : {}),
					...(comment ? { comment } : {}),
				},
			});
		}
		return segments.length ? normalizeMessageSegments(segments) : null;
	} catch {
		return null;
	}
}
