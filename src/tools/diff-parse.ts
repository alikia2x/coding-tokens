import { createTwoFilesPatch } from "diff";
import type { ToolDiffInfo, ToolOperation } from "../../shared/types";
import { objectOrEmpty } from "../util";
import {
	inferLanguageFromPath,
	shortenDisplayPath,
	truncatePreview,
} from "./content-clean";
import { numField, optionalStrField } from "./pairing";

const MAX_UNIFIED_DIFF_CHARS = 16_000;

export function splitDiffLines(value: string): string[] {
	if (!value) return [];
	const normalized = value.replaceAll("\r\n", "\n");
	const trimmed = normalized.endsWith("\n")
		? normalized.slice(0, -1)
		: normalized;
	if (trimmed.length === 0) return normalized.length > 0 ? [""] : [];
	return trimmed.split("\n");
}

export function countTextLines(value: string): number {
	return splitDiffLines(value).length;
}

export function computeLineDiffCounts(
	oldText: string,
	newText: string,
): { added: number; removed: number } {
	const oldLines = splitDiffLines(oldText);
	const newLines = splitDiffLines(newText);

	let prefix = 0;
	const minLen = Math.min(oldLines.length, newLines.length);
	while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
		prefix += 1;
	}

	let suffix = 0;
	while (
		suffix < minLen - prefix &&
		oldLines[oldLines.length - 1 - suffix] ===
			newLines[newLines.length - 1 - suffix]
	) {
		suffix += 1;
	}

	const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
	const newMid = newLines.slice(prefix, newLines.length - suffix);
	const m = oldMid.length;
	const n = newMid.length;

	if (m === 0) return { added: n, removed: 0 };
	if (n === 0) return { added: 0, removed: m };
	if (m * n > 250_000) return { added: n, removed: m };

	let prev = new Int32Array(n + 1);
	let curr = new Int32Array(n + 1);
	for (let i = 0; i < m; i += 1) {
		const lineA = oldMid[i];
		for (let j = 0; j < n; j += 1) {
			if (lineA === newMid[j]) {
				curr[j + 1] = (prev[j] ?? 0) + 1;
			} else {
				const up = prev[j + 1] ?? 0;
				const left = curr[j] ?? 0;
				curr[j + 1] = Math.max(up, left);
			}
		}
		[prev, curr] = [curr, prev];
		curr.fill(0);
	}
	const lcs = prev[n] ?? 0;
	return { added: n - lcs, removed: m - lcs };
}

export function synthesizeUnifiedDiff(
	filePath: string,
	oldText: string,
	newText: string,
	newFilePath?: string,
): string | undefined {
	if (oldText === newText) return undefined;
	const aName = filePath || "file";
	const bName = newFilePath || aName;
	try {
		const patch = createTwoFilesPatch(
			`a/${aName}`,
			`b/${bName}`,
			oldText,
			newText,
			undefined,
			undefined,
			{ context: 3 },
		);
		const trimmed = patch.trim();
		if (!trimmed) return undefined;
		return truncatePreview(trimmed, MAX_UNIFIED_DIFF_CHARS);
	} catch {
		return undefined;
	}
}

export interface SearchReplaceChunk {
	oldStr: string;
	newStr: string;
}

/**
 * Parses Cline `replace_in_file` / Aider SEARCH-REPLACE diff blocks:
 * `------- SEARCH` / `=======` / `+++++++ REPLACE` (or `<<<<<<< SEARCH` / `>>>>>>> REPLACE`).
 */
export function parseSearchReplaceBlocks(
	rawDiff: string,
): SearchReplaceChunk[] {
	const chunks: SearchReplaceChunk[] = [];
	const re =
		/^(?:-{5,}|<{5,})\s*SEARCH[^\n]*\r?\n([\s\S]*?)^={5,}[^\n]*\r?\n([\s\S]*?)^(?:\+{5,}|>{5,})\s*REPLACE[^\n]*$/gmu;
	for (const match of rawDiff.matchAll(re)) {
		chunks.push({
			oldStr: (match[1] ?? "").replace(/\r?\n$/u, ""),
			newStr: (match[2] ?? "").replace(/\r?\n$/u, ""),
		});
	}
	return chunks;
}

function buildUnifiedDiffFromCodexHunks(
	file: string,
	moveTo: string | null,
	action: "Add" | "Update" | "Delete",
	rawHunkLines: string[],
	addedLines: string[],
	removedLines: string[],
): string | undefined {
	if (action === "Add") {
		return synthesizeUnifiedDiff(file, "", addedLines.join("\n"));
	}
	if (action === "Delete") {
		return synthesizeUnifiedDiff(file, removedLines.join("\n"), "");
	}
	const out: string[] = [`--- a/${file}`, `+++ b/${moveTo ?? file}`];
	let inHunk = false;
	for (const line of rawHunkLines) {
		if (line.startsWith("@@")) {
			out.push(line === "@@" ? "@@ -1 +1 @@" : line);
			inHunk = true;
			continue;
		}
		if (!inHunk) {
			out.push("@@ -1 +1 @@");
			inHunk = true;
		}
		out.push(line);
	}
	if (out.length <= 2) return undefined;
	return truncatePreview(out.join("\n"), MAX_UNIFIED_DIFF_CHARS);
}

export function patchOperations(
	patchText: string,
	rawName: string,
	errorBadge?: string,
): ToolOperation[] {
	const ops: ToolOperation[] = [];
	const lines = patchText.split(/\r?\n/u);

	type PatchSection = {
		action: "Add" | "Update" | "Delete";
		file: string;
		moveTo: string | null;
		addedLines: string[];
		removedLines: string[];
		rawHunkLines: string[];
	};

	const flushSection = (section: PatchSection | null) => {
		if (!section) return;
		const shortPath = shortenDisplayPath(section.file);
		const language = inferLanguageFromPath(section.moveTo ?? section.file);
		const movePath = section.moveTo
			? shortenDisplayPath(section.moveTo)
			: undefined;

		if (section.action === "Add") {
			const content = section.addedLines.join("\n");
			const unifiedDiff = buildUnifiedDiffFromCodexHunks(
				shortPath,
				null,
				"Add",
				section.rawHunkLines,
				section.addedLines,
				section.removedLines,
			);
			ops.push({
				verb: "write",
				rawName,
				target: shortPath,
				fullTarget: section.file,
				meta: undefined,
				errorBadge,
				detailKind: "file_write",
				filePath: shortPath,
				...(language ? { language } : {}),
				diff: {
					added: section.addedLines.length,
					removed: 0,
					...(unifiedDiff ? { unifiedDiff } : {}),
				},
				...(content.trim()
					? { contentPreview: truncatePreview(content, 2000) }
					: {}),
			});
			return;
		}

		const targetBody = section.removedLines.join("\n");
		const replacementBody = section.addedLines.join("\n");
		const unifiedDiff = buildUnifiedDiffFromCodexHunks(
			shortPath,
			movePath ?? null,
			section.action,
			section.rawHunkLines,
			section.addedLines,
			section.removedLines,
		);
		ops.push({
			verb: "edit",
			rawName,
			target: shortPath,
			fullTarget: section.file,
			meta: section.action === "Delete" ? "delete" : undefined,
			errorBadge,
			detailKind: "file_edit",
			filePath: shortPath,
			...(language ? { language } : {}),
			diff: {
				added: section.addedLines.length,
				removed: section.removedLines.length,
				...(targetBody.trim()
					? { targetPreview: truncatePreview(targetBody, 800) }
					: {}),
				...(replacementBody.trim()
					? { replacementPreview: truncatePreview(replacementBody, 800) }
					: {}),
				...(unifiedDiff ? { unifiedDiff } : {}),
				...(movePath ? { movePath } : {}),
			},
		});
	};

	let current: PatchSection | null = null;
	for (const line of lines) {
		const headerMatch = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/u);
		if (headerMatch?.[1] && headerMatch[2]?.trim()) {
			flushSection(current);
			current = {
				action: headerMatch[1] as "Add" | "Update" | "Delete",
				file: headerMatch[2].trim(),
				moveTo: null,
				addedLines: [],
				removedLines: [],
				rawHunkLines: [],
			};
			continue;
		}
		if (!current) continue;
		if (line.startsWith("*** Move to:")) {
			const dest = line.slice("*** Move to:".length).trim();
			if (dest) current.moveTo = dest;
			continue;
		}
		if (line.startsWith("*** End Patch")) {
			flushSection(current);
			current = null;
			break;
		}
		if (line.startsWith("*** ")) continue;
		if (current.action === "Add") {
			if (line.startsWith("+")) {
				current.addedLines.push(line.slice(1));
				current.rawHunkLines.push(line);
			}
		} else {
			if (line.startsWith("+") && !line.startsWith("+++")) {
				current.addedLines.push(line.slice(1));
				current.rawHunkLines.push(line);
			} else if (line.startsWith("-") && !line.startsWith("---")) {
				current.removedLines.push(line.slice(1));
				current.rawHunkLines.push(line);
			} else if (line.startsWith("@@") || line.startsWith(" ")) {
				current.rawHunkLines.push(line);
			}
		}
	}
	flushSection(current);
	if (ops.length > 0) return ops;

	let unifiedFile: string | null = null;
	let unifiedMoveFrom: string | null = null;
	let unifiedMoveTo: string | null = null;
	let unifiedAdded: string[] = [];
	let unifiedRemoved: string[] = [];
	let unifiedRawLines: string[] = [];

	const flushUnified = () => {
		if (!unifiedFile || unifiedFile === "/dev/null") return;
		const shortPath = shortenDisplayPath(unifiedMoveFrom ?? unifiedFile);
		const movePath =
			unifiedMoveTo && unifiedMoveTo !== unifiedMoveFrom
				? shortenDisplayPath(unifiedMoveTo)
				: undefined;
		const targetBody = unifiedRemoved.join("\n");
		const replacementBody = unifiedAdded.join("\n");
		const language = inferLanguageFromPath(unifiedMoveTo ?? unifiedFile);
		const rawDiffBody =
			unifiedRawLines.length > 0
				? truncatePreview(unifiedRawLines.join("\n"), MAX_UNIFIED_DIFF_CHARS)
				: undefined;
		ops.push({
			verb: "edit",
			rawName,
			target: shortPath,
			fullTarget: unifiedFile,
			errorBadge,
			detailKind: "file_edit",
			filePath: shortPath,
			...(language ? { language } : {}),
			diff: {
				added: unifiedAdded.length,
				removed: unifiedRemoved.length,
				...(targetBody.trim()
					? { targetPreview: truncatePreview(targetBody, 800) }
					: {}),
				...(replacementBody.trim()
					? { replacementPreview: truncatePreview(replacementBody, 800) }
					: {}),
				...(rawDiffBody ? { unifiedDiff: rawDiffBody } : {}),
				...(movePath ? { movePath } : {}),
			},
		});
	};

	for (const line of lines) {
		if (line.startsWith("diff --git ")) {
			flushUnified();
			unifiedFile = null;
			unifiedMoveFrom = null;
			unifiedMoveTo = null;
			unifiedAdded = [];
			unifiedRemoved = [];
			unifiedRawLines = [line];
			continue;
		}
		if (line.startsWith("rename from ")) {
			unifiedMoveFrom = line.slice("rename from ".length).trim();
			unifiedRawLines.push(line);
			continue;
		}
		if (line.startsWith("rename to ")) {
			unifiedMoveTo = line.slice("rename to ".length).trim();
			unifiedRawLines.push(line);
			continue;
		}
		const plusHeader = line.match(/^\+\+\+ (?:b\/)?(.+)$/u);
		if (plusHeader?.[1]) {
			if (unifiedFile) {
				flushUnified();
				unifiedMoveFrom = null;
				unifiedMoveTo = null;
				unifiedAdded = [];
				unifiedRemoved = [];
				unifiedRawLines = [];
			}
			unifiedFile = plusHeader[1].trim();
			unifiedRawLines.push(line);
			continue;
		}
		if (line.startsWith("--- ")) {
			unifiedRawLines.push(line);
			continue;
		}
		if (!unifiedFile) continue;
		unifiedRawLines.push(line);
		if (line.startsWith("+")) unifiedAdded.push(line.slice(1));
		else if (line.startsWith("-")) unifiedRemoved.push(line.slice(1));
	}
	flushUnified();
	return ops;
}

export function buildEditDiff(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	filePath?: string,
): ToolDiffInfo | undefined {
	const searchReplaceText = optionalStrField(obj, rawText, ["diff"]);
	const searchReplaceChunks = searchReplaceText
		? parseSearchReplaceBlocks(searchReplaceText)
		: [];

	const rawChunks = Array.isArray(obj?.ReplacementChunks)
		? obj.ReplacementChunks
		: Array.isArray(obj?.edits)
			? obj.edits
			: null;

	const chunks: SearchReplaceChunk[] = [];
	if (rawChunks && rawChunks.length > 0) {
		for (const chunk of rawChunks) {
			const rec = objectOrEmpty(chunk);
			chunks.push({
				oldStr:
					optionalStrField(rec, null, [
						"TargetContent",
						"targetContent",
						"old_string",
						"oldString",
						"old_str",
						"old_text",
						"before",
						"Target",
						"target",
						"search",
					]) ?? "",
				newStr:
					optionalStrField(rec, null, [
						"ReplacementContent",
						"replacementContent",
						"new_string",
						"newString",
						"new_str",
						"new_text",
						"after",
						"Replacement",
						"replacement",
						"replace",
					]) ?? "",
			});
		}
	} else if (searchReplaceChunks.length > 0) {
		chunks.push(...searchReplaceChunks);
	}

	if (chunks.length > 0) {
		let added = 0;
		let removed = 0;
		const targetParts: string[] = [];
		const replacementParts: string[] = [];
		const patchParts: string[] = [];
		for (const chunk of chunks) {
			const counts = computeLineDiffCounts(chunk.oldStr, chunk.newStr);
			added += counts.added;
			removed += counts.removed;
			if (chunk.oldStr.trim()) targetParts.push(chunk.oldStr);
			if (chunk.newStr.trim()) replacementParts.push(chunk.newStr);
			const piece = synthesizeUnifiedDiff(
				filePath ?? "file",
				chunk.oldStr,
				chunk.newStr,
			);
			if (piece) patchParts.push(piece);
		}
		const targetJoined = targetParts.join("\n---\n");
		const replacementJoined = replacementParts.join("\n---\n");
		const unifiedJoined = patchParts.join("\n");
		return {
			added,
			removed,
			...(targetJoined.trim()
				? { targetPreview: truncatePreview(targetJoined, 800) }
				: {}),
			...(replacementJoined.trim()
				? { replacementPreview: truncatePreview(replacementJoined, 800) }
				: {}),
			...(unifiedJoined.trim()
				? {
						unifiedDiff: truncatePreview(unifiedJoined, MAX_UNIFIED_DIFF_CHARS),
					}
				: {}),
		};
	}

	const oldStr = optionalStrField(obj, rawText, [
		"TargetContent",
		"targetContent",
		"old_string",
		"oldString",
		"old_str",
		"old_text",
		"before",
		"Target",
		"target",
		"search",
	]);
	const newStr = optionalStrField(obj, rawText, [
		"ReplacementContent",
		"replacementContent",
		"new_string",
		"newString",
		"new_str",
		"new_text",
		"after",
		"Replacement",
		"replacement",
		"replace",
	]);
	if (oldStr !== undefined || newStr !== undefined) {
		const oldVal = oldStr ?? "";
		const newVal = newStr ?? "";
		const counts = computeLineDiffCounts(oldVal, newVal);
		const unifiedDiff = synthesizeUnifiedDiff(
			filePath ?? "file",
			oldVal,
			newVal,
		);
		return {
			added: counts.added,
			removed: counts.removed,
			...(oldStr?.trim()
				? { targetPreview: truncatePreview(oldStr, 800) }
				: {}),
			...(newStr?.trim()
				? { replacementPreview: truncatePreview(newStr, 800) }
				: {}),
			...(unifiedDiff ? { unifiedDiff } : {}),
		};
	}

	const addedLines = numField(obj, rawText, ["addedLines"]);
	const removedLines = numField(obj, rawText, ["removedLines"]);
	if (addedLines !== null || removedLines !== null) {
		return {
			added: addedLines ?? 0,
			removed: removedLines ?? 0,
		};
	}

	return undefined;
}
