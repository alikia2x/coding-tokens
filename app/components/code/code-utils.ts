import type { ToolSearchMatch } from "@shared/types";
import { Prism, type PrismTheme } from "prism-react-renderer";

let languagesRegistered = false;

export function ensurePrismLanguages(): void {
	if (languagesRegistered) return;
	languagesRegistered = true;

	const langs = Prism.languages as Record<string, unknown>;

	if (!langs.bash) {
		const bash = {
			comment: {
				pattern: /(^|[^"{\\$])#.*/,
				lookbehind: true,
			},
			string: [
				{
					pattern: /"(?:\\[\s\S]|\$\([^)]+\)|\$(?!\()|`[^`]+`|[^"\\`$])*"/,
					greedy: true,
				},
				{
					pattern: /'[^']*'/,
					greedy: true,
				},
			],
			variable: /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[@*#?$!0-9_-]/,
			keyword:
				/\b(?:if|then|else|elif|fi|for|while|until|do|done|in|case|esac|function|select|return|exit|export|local|readonly|unset|cd|echo|printf|set|source|eval|exec|true|false)\b/,
			builtin:
				/\b(?:bun|npm|pnpm|yarn|node|git|rg|grep|fd|find|sed|awk|cat|head|tail|ls|mkdir|rm|cp|mv|chmod|curl|python|python3|cargo|rustc|go|make|docker|kubectl|sqlite3|tsc|biome|vite)\b/,
			operator: /&&|\|\||>>|<<|2>&1|[|&;<>!=]+/,
			number: /\b\d+(?:\.\d+)?\b/,
			punctuation: /[()[\]{}]/,
		};
		langs.bash = bash;
		langs.sh = bash;
		langs.shell = bash;
		langs.zsh = bash;
	}

	if (!langs.toml) {
		const toml = {
			comment: /#.*/,
			table: {
				pattern: /^\s*\[+[^\]]+\]+/m,
				alias: "class-name",
			},
			string: {
				pattern:
					/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^\\"\r\n])*"|'[^'\r\n]*'/,
				greedy: true,
			},
			key: {
				pattern:
					/(^\s*|[{\s,]\s*)(?:[A-Za-z0-9_-]+|"[^"\r\n]*"|'[^'\r\n]*')(?=\s*=)/m,
				lookbehind: true,
				alias: "property",
			},
			boolean: /\b(?:true|false)\b/,
			number:
				/\b(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|[+-]?\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?)\b/,
			punctuation: /[=[\]{},.]/,
		};
		langs.toml = toml;
		langs.ini = toml;
	}

	if (!langs.diff) {
		langs.diff = {
			coord: [/^(?:\*{3}|-{3}|\+{3}|@@).+/m, /^diff --git .+/m],
			deleted: /^-.+/m,
			inserted: /^\+.+/m,
		};
	}
}

ensurePrismLanguages();

export const APP_PRISM_THEME: PrismTheme = {
	plain: {
		color: "var(--foreground)",
		backgroundColor: "transparent",
	},
	styles: [
		{
			types: ["comment", "prolog", "doctype", "cdata"],
			style: { color: "var(--syntax-comment)", fontStyle: "italic" },
		},
		{
			types: ["punctuation", "operator"],
			style: { color: "var(--syntax-punctuation)" },
		},
		{
			types: [
				"property",
				"tag",
				"boolean",
				"number",
				"constant",
				"symbol",
				"deleted",
			],
			style: { color: "var(--syntax-number)" },
		},
		{
			types: ["selector", "attr-name", "string", "char", "builtin", "inserted"],
			style: { color: "var(--syntax-string)" },
		},
		{
			types: ["url", "variable", "attr-value"],
			style: { color: "var(--syntax-attr)" },
		},
		{
			types: ["atrule", "keyword", "important"],
			style: { color: "var(--syntax-keyword)" },
		},
		{
			types: ["function", "method"],
			style: { color: "var(--syntax-function)" },
		},
		{
			types: ["class-name", "type-definition", "namespace"],
			style: { color: "var(--syntax-type)" },
		},
	],
};

const EXT_TO_LANG: Record<string, string> = {
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	tsx: "tsx",
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	jsx: "jsx",
	json: "json",
	jsonc: "json",
	jsonl: "json",
	py: "python",
	pyi: "python",
	rs: "rust",
	go: "go",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	css: "css",
	scss: "css",
	html: "html",
	htm: "html",
	xml: "xml",
	svg: "svg",
	yaml: "yaml",
	yml: "yaml",
	sql: "sql",
	md: "markdown",
	mdx: "markdown",
	sh: "bash",
	bash: "bash",
	zsh: "bash",
	toml: "toml",
	ini: "ini",
	conf: "ini",
	swift: "swift",
	kt: "kotlin",
	kts: "kotlin",
	diff: "diff",
	patch: "diff",
	graphql: "graphql",
	gql: "graphql",
	m: "objectivec",
	mm: "objectivec",
};

const LANG_ALIASES: Record<string, string> = {
	ts: "typescript",
	js: "javascript",
	py: "python",
	rs: "rust",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	shellscript: "bash",
	yml: "yaml",
	md: "markdown",
	txt: "plain",
	text: "plain",
	plaintext: "plain",
	jsonl: "json",
	jsonc: "json",
};

export function inferCodeLanguage(
	filePath?: string | null,
	explicitLanguage?: string | null,
): string {
	ensurePrismLanguages();
	if (explicitLanguage) {
		const normalized = explicitLanguage.trim().toLowerCase();
		const mapped = LANG_ALIASES[normalized] ?? normalized;
		if (mapped in Prism.languages) return mapped;
	}
	if (filePath) {
		const base = filePath.split(/[\\/]/u).pop() ?? "";
		const lower = base.toLowerCase();
		if (lower === "dockerfile") return "bash";
		if (lower === "makefile") return "bash";
		const dotIndex = lower.lastIndexOf(".");
		if (dotIndex >= 0) {
			const ext = lower.slice(dotIndex + 1);
			const mapped = EXT_TO_LANG[ext];
			if (mapped && mapped in Prism.languages) return mapped;
		}
	}
	return "plain";
}

export function parseStartLineFromRange(
	lineRange?: string | null,
): number | null {
	if (!lineRange) return null;
	const match = lineRange.match(/(\d+)/u);
	if (!match?.[1]) return null;
	const num = Number(match[1]);
	return Number.isFinite(num) && num > 0 ? num : null;
}

export interface StrippedCodeResult {
	code: string;
	lines: string[];
	startLine: number;
	strippedPrefixes: boolean;
}

const LINE_PREFIX_RE = /^\s*(\d+)(?::\s|\t|→| \| )(.*)$/u;
const WRAPPER_HEADER_RE =
	/^(?:File Path:|Total Lines:|Total Bytes:|Showing lines \d+|Read file .+, lines \d+|<\/?(?:file|content)>|\[Showing lines |\[Output truncated)/iu;
const SHOWING_LINES_START_RE = /Showing lines\s+(\d+)/iu;

export function stripLineNumberPrefixes(
	raw: string,
	hintStartLine?: number | null,
	lineRange?: string | null,
): StrippedCodeResult {
	const normalized = raw.replace(/\r\n/gu, "\n");
	let rawLines = normalized.split("\n");
	let detectedStart =
		hintStartLine ?? parseStartLineFromRange(lineRange) ?? null;

	// Trim leading/trailing metadata wrapper lines if present
	while (rawLines.length > 0 && WRAPPER_HEADER_RE.test(rawLines[0] ?? "")) {
		const first = rawLines[0] ?? "";
		const rangeMatch = first.match(SHOWING_LINES_START_RE);
		if (rangeMatch?.[1] && detectedStart === null) {
			detectedStart = Number(rangeMatch[1]);
		}
		rawLines.shift();
	}
	while (
		rawLines.length > 0 &&
		WRAPPER_HEADER_RE.test(rawLines[rawLines.length - 1] ?? "")
	) {
		rawLines.pop();
	}

	// Trim single trailing empty line from final newline
	if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
		rawLines = rawLines.slice(0, -1);
	}

	const nonEmpty = rawLines.filter((line) => line.trim().length > 0);
	let matchedCount = 0;
	let firstNum: number | null = null;
	let prevNum = -1;
	let monotonic = true;

	for (const line of nonEmpty) {
		const match = line.match(LINE_PREFIX_RE);
		if (!match) continue;
		matchedCount += 1;
		const num = Number(match[1]);
		if (firstNum === null) firstNum = num;
		if (num < prevNum) monotonic = false;
		prevNum = num;
	}

	const shouldStrip =
		nonEmpty.length > 0 &&
		matchedCount >= Math.ceil(nonEmpty.length * 0.6) &&
		monotonic;

	if (shouldStrip) {
		const cleaned = rawLines.map((line) => {
			const match = line.match(LINE_PREFIX_RE);
			if (match) return match[2] ?? "";
			return line;
		});
		return {
			code: cleaned.join("\n"),
			lines: cleaned,
			startLine: detectedStart ?? firstNum ?? 1,
			strippedPrefixes: true,
		};
	}

	return {
		code: rawLines.join("\n"),
		lines: rawLines,
		startLine: detectedStart ?? 1,
		strippedPrefixes: false,
	};
}

export function stripAnsiCodes(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ANSI escape sequence stripping
	return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/gu, "");
}

export function parseSearchMatchesFallback(raw: string): ToolSearchMatch[] {
	const lines = raw.replace(/\r\n/gu, "\n").split("\n");
	const matches: ToolSearchMatch[] = [];
	let currentFile: string | null = null;

	for (const line of lines) {
		if (!line.trim()) continue;
		// Format 1: OpenCode grouped: "/path/to/file.ts:" followed by "  Line 42: text"
		const groupedFile = line.match(/^([^:\s][^:]*\.[a-zA-Z0-9]+):$/u);
		if (groupedFile?.[1]) {
			currentFile = groupedFile[1];
			continue;
		}
		const groupedLine = line.match(/^\s+Line\s+(\d+):\s*(.*)$/iu);
		if (groupedLine && currentFile) {
			matches.push({
				filePath: currentFile,
				line: Number(groupedLine[1]),
				text: groupedLine[2] ?? "",
			});
			continue;
		}
		// Format 2: ripgrep / grep: "path/to/file.ts:42: snippet"
		const rgMatch = line.match(/^(.+?):(\d+):(.*)$/u);
		if (rgMatch?.[1] && rgMatch[2]) {
			matches.push({
				filePath: rgMatch[1],
				line: Number(rgMatch[2]),
				text: rgMatch[3] ?? "",
			});
			currentFile = rgMatch[1];
			continue;
		}
		// Format 3: file-only line (glob/find)
		if (!line.startsWith(" ") && (line.includes("/") || line.includes("."))) {
			matches.push({ filePath: line.trim(), text: "" });
		}
	}

	return matches;
}
