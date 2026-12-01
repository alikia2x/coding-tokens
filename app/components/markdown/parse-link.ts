export type ParsedChatLink =
	| { kind: "external"; href: string }
	| { kind: "subagent"; sessionId: string; href: string }
	| {
			kind: "file";
			path: string;
			cwd: string | null;
			lineStart?: number;
			lineEnd?: number;
			href: string;
	  };

function extractLineSuffix(input: string): {
	pathPart: string;
	lineStart?: number;
	lineEnd?: number;
} {
	const hashMatch = input.match(/#L?(\d+)(?:-L?(\d+))?$/iu);
	if (hashMatch && hashMatch.index !== undefined) {
		const start = Number(hashMatch[1]);
		const end = hashMatch[2] ? Number(hashMatch[2]) : undefined;
		return {
			pathPart: input.slice(0, hashMatch.index),
			lineStart: Number.isFinite(start) && start > 0 ? start : undefined,
			lineEnd: Number.isFinite(end) && end && end > 0 ? end : undefined,
		};
	}

	const colonMatch = input.match(/:(\d+)(?:-(\d+))?(?::\d+)?$/u);
	if (colonMatch && colonMatch.index !== undefined && colonMatch.index > 1) {
		const start = Number(colonMatch[1]);
		const end = colonMatch[2] ? Number(colonMatch[2]) : undefined;
		return {
			pathPart: input.slice(0, colonMatch.index),
			lineStart: Number.isFinite(start) && start > 0 ? start : undefined,
			lineEnd: Number.isFinite(end) && end && end > 0 ? end : undefined,
		};
	}

	return { pathPart: input };
}

function safeDecodeUri(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

function isLikelyRelativeFilePath(pathPart: string): boolean {
	if (!pathPart || pathPart.includes("..//") || /\s{2,}/u.test(pathPart)) {
		return false;
	}
	if (pathPart.startsWith("./") || pathPart.startsWith("../")) {
		return pathPart.length > 2;
	}
	if (pathPart.includes("/") && !pathPart.startsWith("//")) {
		return true;
	}
	return /^[A-Za-z0-9._-]+(?:\s[A-Za-z0-9._-]+)*\.[A-Za-z0-9]{1,10}$/u.test(
		pathPart,
	);
}

/**
 * Parse a markdown anchor href into an external URL, subagent conversation link,
 * or local workspace/absolute file link.
 */
export function parseChatLinkHref(
	href: string | undefined | null,
	sessionCwd?: string | null,
): ParsedChatLink | null {
	if (!href) return null;
	const raw = href.trim();
	if (!raw || raw.startsWith("#") || raw.startsWith("//")) {
		return null;
	}

	if (/^https?:\/\//iu.test(raw)) {
		return { kind: "external", href: raw };
	}

	const convMatch = raw.match(/^conversation:\/\/(.+)$/iu);
	if (convMatch?.[1]) {
		const idPart = convMatch[1].split(/[?#]/u)[0]?.replace(/\/+$/u, "") ?? "";
		const sessionId = safeDecodeUri(idPart).trim();
		if (!sessionId) return null;
		return { kind: "subagent", sessionId, href: raw };
	}

	const isFileUri = /^file:\/\//iu.test(raw);
	if (isFileUri) {
		let stripped = raw.replace(/^file:\/\/(?:localhost)?/iu, "");
		if (/^\/[a-zA-Z]:[/\\]/u.test(stripped)) {
			stripped = stripped.slice(1);
		}
		const { pathPart, lineStart, lineEnd } = extractLineSuffix(stripped);
		const decoded = safeDecodeUri(pathPart).trim();
		if (!decoded) return null;
		return {
			kind: "file",
			path: decoded,
			cwd: sessionCwd ?? null,
			lineStart,
			lineEnd,
			href: raw,
		};
	}

	const decodedRaw = safeDecodeUri(raw);
	if (
		/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(raw) ||
		/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(decodedRaw)
	) {
		return null;
	}
	if (
		/^(?:mailto|tel|sms|data|javascript|vbscript|about|blob):/iu.test(raw) ||
		/^(?:mailto|tel|sms|data|javascript|vbscript|about|blob):/iu.test(
			decodedRaw,
		)
	) {
		return null;
	}

	const { pathPart, lineStart, lineEnd } = extractLineSuffix(raw);
	const decoded = safeDecodeUri(pathPart).trim();
	if (!decoded) return null;

	const isWinAbs = /^[a-zA-Z]:[/\\]/u.test(decoded);
	if (!isWinAbs && decoded.includes(":")) {
		return null;
	}

	const isAbsPosix = decoded.startsWith("/") && !decoded.startsWith("//");
	const isHome =
		decoded === "~" || decoded.startsWith("~/") || decoded.startsWith("~\\");
	if (
		!isAbsPosix &&
		!isWinAbs &&
		!isHome &&
		!isLikelyRelativeFilePath(decoded)
	) {
		return null;
	}

	return {
		kind: "file",
		path: decoded,
		cwd: sessionCwd ?? null,
		lineStart,
		lineEnd,
		href: raw,
	};
}
