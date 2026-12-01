import type { ToolSearchMatch } from "../../shared/types";
import { objectOrEmpty, textOrNull } from "../util";
import {
	numField,
	parseOutputObject,
	type ToolResultLike,
	unwrapToolOutput,
} from "./pairing";

export function shortenDisplayPath(value: string): string {
	return value
		.replace(/^file:\/\//u, "")
		.replace(/^\/Users\/[^/]+\//u, "~/")
		.replace(/^\/home\/[^/]+\//u, "~/");
}

export function singleLinePreview(value: string, max = 140): string {
	const line =
		value
			.split(/\r?\n/u)
			.map((part) => part.trim())
			.find(Boolean) ?? "";
	if (line.length <= max) return line;
	return `${line.slice(0, max - 1)}…`;
}

export function truncatePreview(value: string, max: number): string {
	if (value.length <= max) return value;
	return `${value.slice(0, Math.max(0, max - 1))}…`;
}

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	tsx: "tsx",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	jsx: "jsx",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	pyw: "python",
	rs: "rust",
	go: "go",
	rb: "ruby",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	swift: "swift",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	cs: "csharp",
	php: "php",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	fish: "bash",
	ps1: "powershell",
	json: "json",
	jsonc: "json",
	jsonl: "json",
	yaml: "yaml",
	yml: "yaml",
	toml: "toml",
	md: "markdown",
	mdx: "markdown",
	css: "css",
	scss: "scss",
	less: "less",
	html: "markup",
	htm: "markup",
	xml: "markup",
	svg: "markup",
	sql: "sql",
	graphql: "graphql",
	gql: "graphql",
	proto: "protobuf",
	lua: "lua",
	r: "r",
	scala: "scala",
	ex: "elixir",
	exs: "elixir",
};

export function inferLanguageFromPath(
	filePath?: string | null,
): string | undefined {
	if (!filePath) return undefined;
	const clean = filePath.split(/[?#]/u)[0] ?? "";
	const base = clean.split(/[\\/]/u).pop() ?? "";
	if (!base) return undefined;
	const lower = base.toLowerCase();
	if (lower === "dockerfile" || lower.startsWith("dockerfile."))
		return "docker";
	if (lower === "makefile" || lower === "gnumakefile") return "makefile";
	const dot = lower.lastIndexOf(".");
	if (dot < 0 || dot === lower.length - 1) return undefined;
	return EXT_TO_LANG[lower.slice(dot + 1)];
}

export function formatLineMeta(
	obj: Record<string, unknown> | null,
	rawText: string | null,
): string | undefined {
	const startLine = numField(obj, rawText, [
		"StartLine",
		"startLine",
		"start_line",
		"offset",
	]);
	const endLine = numField(obj, rawText, ["EndLine", "endLine", "end_line"]);
	if (startLine !== null && endLine !== null) {
		return `#L${startLine}-${endLine}`;
	}
	if (startLine !== null) {
		const limit = numField(obj, rawText, ["limit"]);
		return limit !== null
			? `#L${startLine}-${startLine + limit}`
			: `#L${startLine}`;
	}
	return undefined;
}

export function formatLineRange(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	lineMeta: string | undefined,
): string | undefined {
	if (lineMeta) return lineMeta.replace(/^#/u, "");
	const limit = numField(obj, rawText, ["limit"]);
	if (limit !== null) return `L1-${limit}`;
	return undefined;
}

export function parseLineBoundsFromArgs(
	obj: Record<string, unknown> | null,
	rawText: string | null,
): { startLine?: number; endLine?: number } {
	const start = numField(obj, rawText, [
		"StartLine",
		"startLine",
		"start_line",
		"offset",
	]);
	const end = numField(obj, rawText, ["EndLine", "endLine", "end_line"]);
	const limit = numField(obj, rawText, ["limit"]);
	if (start !== null && end !== null) {
		return { startLine: start, endLine: end };
	}
	if (start !== null) {
		return limit !== null
			? { startLine: start, endLine: start + limit }
			: { startLine: start };
	}
	if (limit !== null) {
		return { startLine: 1, endLine: limit };
	}
	return {};
}

interface ParsedNumberedLine {
	lineNum: number;
	sep: "tab" | "arrow" | "colon" | "pipe";
	text: string;
}

function matchLineNumberPrefix(line: string): ParsedNumberedLine | null {
	const tabMatch = line.match(/^\s*(\d+)\t(.*)$/u);
	if (tabMatch?.[1]) {
		return {
			lineNum: Number(tabMatch[1]),
			sep: "tab",
			text: tabMatch[2] ?? "",
		};
	}
	const arrowMatch = line.match(/^\s*(\d+)→(.*)$/u);
	if (arrowMatch?.[1]) {
		return {
			lineNum: Number(arrowMatch[1]),
			sep: "arrow",
			text: arrowMatch[2] ?? "",
		};
	}
	const pipeMatch = line.match(/^\s*(\d+)\s*\|\s?(.*)$/u);
	if (pipeMatch?.[1]) {
		return {
			lineNum: Number(pipeMatch[1]),
			sep: "pipe",
			text: pipeMatch[2] ?? "",
		};
	}
	const colonMatch = line.match(/^\s*(\d+):(?:\s(.*)|())$/u);
	if (colonMatch?.[1]) {
		return {
			lineNum: Number(colonMatch[1]),
			sep: "colon",
			text: colonMatch[2] ?? "",
		};
	}
	return null;
}

/**
 * Strips line-number prefixes (`  42\tcode`, `  42→code`, `42: code`, `42 | code`)
 * only when the lines show a consistent numbered block so real code/YAML lines are preserved.
 */
export function stripLineNumbers(raw: string): {
	text: string;
	startLine?: number;
	endLine?: number;
} {
	const lines = raw.split(/\r?\n/u);
	const nonEmptyIndices: number[] = [];
	for (let i = 0; i < lines.length; i += 1) {
		if ((lines[i] ?? "").trim().length > 0) nonEmptyIndices.push(i);
	}
	if (nonEmptyIndices.length === 0) return { text: raw };

	const parsed = lines.map((line) => matchLineNumberPrefix(line));
	const matched = nonEmptyIndices
		.map((idx) => parsed[idx])
		.filter((entry): entry is ParsedNumberedLine => entry !== null);

	if (matched.length === 0) return { text: raw };
	if (matched.length / nonEmptyIndices.length < 0.7) {
		return { text: raw };
	}

	const firstSep = matched[0]?.sep;
	const sameSepRatio =
		matched.filter((m) => m.sep === firstSep).length / matched.length;
	if (sameSepRatio < 0.7) return { text: raw };

	if (matched.length === 1) {
		// Require strong delimiter on single-line output (`→`, `\t`, or `|`).
		if (firstSep === "colon") return { text: raw };
	} else {
		// Require consecutive +1 line increments when stripping `:` or `|` prefixes
		// so YAML/config snippets with arbitrary numeric keys are preserved.
		let sequentialCount = 0;
		for (let i = 1; i < matched.length; i += 1) {
			const prev = matched[i - 1];
			const curr = matched[i];
			if (prev && curr && curr.lineNum === prev.lineNum + 1) {
				sequentialCount += 1;
			}
		}
		if (sequentialCount < matched.length - 1) {
			return { text: raw };
		}
	}

	const strippedLines = lines.map((line, i) => {
		const hit = parsed[i];
		if (hit) return hit.text;
		return line;
	});

	return {
		text: strippedLines.join("\n"),
		startLine: matched[0]?.lineNum,
		endLine: matched[matched.length - 1]?.lineNum,
	};
}

export function cleanFileReadResult(
	result: ToolResultLike | undefined,
	errorBadge?: string,
	argStartLine?: number,
	argEndLine?: number,
): {
	contentPreview?: string;
	startLine?: number;
	endLine?: number;
	lineRange?: string;
} {
	if (!result || errorBadge) {
		return { startLine: argStartLine, endLine: argEndLine };
	}
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) {
		return { startLine: argStartLine, endLine: argEndLine };
	}

	let startLine = argStartLine;
	let endLine = argEndLine;

	const headerRangeMatch = unwrapped.match(
		/(?:Showing lines|Read file[^,\n]*,\s*lines)\s+(\d+)(?:-| to )(\d+)/iu,
	);
	if (headerRangeMatch?.[1] && headerRangeMatch[2]) {
		startLine ??= Number(headerRangeMatch[1]);
		endLine ??= Number(headerRangeMatch[2]);
	}

	let cleaned = unwrapped
		.replace(
			/^(?:Created At:[^\n]*\n)?(?:Completed At:[^\n]*\n)?(?:File Path:[^\n]*\n)?(?:Total Lines:\s*\d+\n)?(?:Total Bytes:\s*\d+\n)?(?:Showing lines \d+(?:-| to )\d+[^:\n]*:?\n)?/iu,
			"",
		)
		.replace(
			/^(?:<path>[^\n]*<\/path>\r?\n)?(?:<type>[^\n]*<\/type>\r?\n)?/iu,
			"",
		)
		.replace(/^<(?:file|content)>\r?\n?/iu, "")
		.replace(/\r?\n?\(End of file[^)]*\)\s*/giu, "")
		.replace(/\r?\n?\(Output truncated[^)]*\)\s*/giu, "")
		.replace(/\r?\n?<\/(?:file|content)>\s*$/iu, "");
	cleaned = cleaned.replace(/^\n+|\n+$/gu, "");

	const stripped = stripLineNumbers(cleaned);
	cleaned = stripped.text.replace(/^\n+|\n+$/gu, "");
	startLine ??= stripped.startLine;
	endLine ??= stripped.endLine;

	const lineRange =
		startLine !== undefined && endLine !== undefined
			? `L${startLine}-${endLine}`
			: startLine !== undefined
				? `L${startLine}`
				: undefined;

	if (!cleaned.trim()) {
		return { startLine, endLine, lineRange };
	}
	return {
		contentPreview: truncatePreview(cleaned, 2000),
		startLine,
		endLine,
		lineRange,
	};
}

export function cleanCommandOutputBody(raw: string): string {
	let cleaned = raw.replace(/\n\[exit code:\s*\d+\]\s*$/u, "").trim();
	const codexOutputMatch = cleaned.match(
		/^Chunk ID:[^\n]*\nWall time:[^\n]*\nProcess exited with code \d+\n(?:Original token count:[^\n]*\n)?Output:\n([\s\S]*)$/u,
	);
	if (codexOutputMatch?.[1] !== undefined) {
		cleaned = codexOutputMatch[1].trim();
	}
	return cleaned;
}

export function cleanCommandOutputPreview(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	const cleaned = cleanCommandOutputBody(unwrapped);
	if (!cleaned) return undefined;
	return truncatePreview(cleaned, 2000);
}

export function cleanSearchMatchSummary(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	const trimmed = unwrapped.trim();
	if (!trimmed) return undefined;
	return truncatePreview(trimmed, 1000);
}

export function parseSearchMatches(
	result: ToolResultLike | undefined,
	limit = 50,
): ToolSearchMatch[] | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;

	const matches: ToolSearchMatch[] = [];
	const pushMatch = (
		filePath: string,
		line: number | undefined,
		text: string,
	) => {
		if (matches.length >= limit) return;
		const cleanFile = shortenDisplayPath(filePath.trim());
		if (!cleanFile) return;
		matches.push({
			filePath: cleanFile,
			...(line !== undefined && Number.isFinite(line) ? { line } : {}),
			text: singleLinePreview(text, 240),
		});
	};

	// Format 1: JSON array / { matches | results }
	const parsedObj =
		parseOutputObject(unwrapped) ?? parseOutputObject(result.output);
	if (parsedObj) {
		const arr = Array.isArray(parsedObj.matches)
			? parsedObj.matches
			: Array.isArray(parsedObj.results)
				? parsedObj.results
				: null;
		if (arr) {
			for (const entry of arr) {
				const rec = objectOrEmpty(entry);
				const file = textOrNull(rec.filePath ?? rec.file ?? rec.path);
				if (!file) continue;
				const lineVal = rec.line ?? rec.lineNumber ?? rec.line_number;
				const line =
					typeof lineVal === "number" && Number.isFinite(lineVal)
						? lineVal
						: undefined;
				const snippet =
					textOrNull(
						rec.text ?? rec.lineContent ?? rec.snippet ?? rec.content,
					) ?? "";
				pushMatch(file, line, snippet);
			}
			return matches.length > 0 ? matches : undefined;
		}
	}

	const lines = cleanCommandOutputBody(unwrapped).split(/\r?\n/u);
	let currentOpenCodeFile: string | null = null;

	for (const line of lines) {
		if (matches.length >= limit) break;
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (/^Found \d+ match/iu.test(trimmed)) continue;

		// OpenCode grep format: `/path/to/file.ts:` followed by `  Line 42: text`
		const openCodeLineMatch = line.match(/^\s+Line\s+(\d+):\s*(.*)$/iu);
		if (openCodeLineMatch?.[1] && currentOpenCodeFile) {
			pushMatch(
				currentOpenCodeFile,
				Number(openCodeLineMatch[1]),
				openCodeLineMatch[2] ?? "",
			);
			continue;
		}
		if (
			!line.startsWith(" ") &&
			!line.startsWith("\t") &&
			trimmed.endsWith(":") &&
			!/^https?:/iu.test(trimmed) &&
			(trimmed.includes("/") ||
				trimmed.includes("\\") ||
				/\.[a-z0-9]{1,8}:$/iu.test(trimmed))
		) {
			currentOpenCodeFile = trimmed.slice(0, -1);
			continue;
		}

		// Standard rg/grep: `path/to/file.ts:42:snippet` or `path/to/file.ts:42`
		const grepMatch = trimmed.match(
			/^((?:[A-Za-z]:[\\/])?[^:\s][^:\n]*):(\d+)(?::(.*))?$/u,
		);
		if (
			grepMatch?.[1] &&
			grepMatch[2] &&
			!/^https?:\/\//iu.test(grepMatch[1])
		) {
			pushMatch(grepMatch[1], Number(grepMatch[2]), grepMatch[3] ?? "");
		}
	}

	return matches.length > 0 ? matches : undefined;
}

export function cleanResultOutputPreview(
	result: ToolResultLike | undefined,
): string | undefined {
	if (!result) return undefined;
	const unwrapped = unwrapToolOutput(result.output, result.text);
	if (!unwrapped) return undefined;
	const trimmed = unwrapped.trim();
	if (!trimmed) return undefined;
	return truncatePreview(trimmed, 2000);
}
