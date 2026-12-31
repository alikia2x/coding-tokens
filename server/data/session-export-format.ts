import path from "node:path";
import type {
	BatchExportOrganization,
	SessionDetailLevel,
	UsageRecord,
} from "@shared/types";
import { renderSessionMarkdown } from "../../src/exporter";
import type { TranscriptSession } from "../../src/types";
import { cleanSessionTitle, type SessionMeta } from "./catalog";
import { projectName } from "./totals";

export interface ExportWorkerItem {
	key: string;
	meta: SessionMeta;
	records: UsageRecord[];
}

export interface BatchExportWorkerRequest {
	mode?: "batch";
	items: ExportWorkerItem[];
	detail: SessionDetailLevel;
	includeTimestamps: boolean;
	includeTokenStats: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	organization: BatchExportOrganization;
	pathTemplate?: string;
}

export interface SingleExportWorkerRequest {
	mode: "single";
	parent: ExportWorkerItem;
	subagents: ExportWorkerItem[];
	detail: SessionDetailLevel;
	includeTimestamps: boolean;
	includeTokenStats: boolean;
	includeReasoning?: boolean;
	includeAgentMessages?: boolean;
	scopeSubagentsToRange: boolean;
	turnStart?: number;
	turnEnd?: number;
	buildZip?: boolean;
}

export type ExportWorkerRequest =
	| BatchExportWorkerRequest
	| SingleExportWorkerRequest;

export type ExportWorkerEvent =
	| {
			type: "item";
			key: string;
			rawRelative: string;
			content: string;
			currentTitle?: string;
	  }
	| {
			type: "miss";
			key: string;
			warning: string;
			currentTitle?: string;
	  };

export type SingleExportWorkerEvent =
	| {
			type: "progress";
			completed: number;
			total: number;
			currentTitle?: string;
	  }
	| {
			type: "result";
			filename: string;
			markdown: string;
			subagents: Array<{ filename: string; markdown: string }>;
			zipBase64?: string;
			zipBytesLength?: number;
	  }
	| {
			type: "error";
			error: string;
	  };

export interface TimestampWindow {
	min: number;
	max: number;
}

export function sessionTimestampWindow(
	session: Pick<TranscriptSession, "items" | "startedAt">,
	records: readonly UsageRecord[],
	metaStartedAt?: number | null,
): TimestampWindow | null {
	let min = Infinity;
	let max = -Infinity;
	const consider = (ts: number | null | undefined) => {
		if (ts !== null && ts !== undefined && Number.isFinite(ts)) {
			if (ts < min) min = ts;
			if (ts > max) max = ts;
		}
	};
	consider(session.startedAt);
	consider(metaStartedAt);
	for (const item of session.items) {
		consider(item.timestamp);
	}
	for (const record of records) {
		consider(record.timestamp);
	}
	return min <= max ? { min, max } : null;
}

export function timestampWindowsOverlap(
	a: TimestampWindow | null,
	b: TimestampWindow | null,
): boolean {
	if (!a || !b) return true;
	return a.max >= b.min && a.min <= b.max;
}

export function exportProjectName(cwd: string | null): string {
	return projectName(cwd);
}

export function safeFilename(value: string): string {
	const normalized = value
		.normalize("NFKD")
		.replaceAll(/[<>:"/\\|?*\p{Cc}]+/gu, "-")
		.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-")
		.replaceAll(/-+/gu, "-")
		.replaceAll(/^-+|-+$/gu, "")
		.slice(0, 72);
	return normalized || "session";
}

export function uniqueRelativePath(
	usedPaths: Set<string>,
	rawRelative: string,
): string {
	const cleaned = rawRelative.replace(/\.md$/iu, "");
	let candidate = `${cleaned}.md`;
	let index = 2;
	while (usedPaths.has(candidate)) {
		candidate = `${cleaned}-${index}.md`;
		index += 1;
	}
	usedPaths.add(candidate);
	return candidate;
}

export function sanitizeSegment(value: string, fallback = "item"): string {
	const cleaned = value
		.normalize("NFKD")
		.replaceAll(/[<>:"|?*\\/\p{Cc}]+/gu, "-")
		.replaceAll(/\.+/gu, ".")
		.replaceAll(/-+/gu, "-")
		.replaceAll(/^[-.]+|[-.]+$/gu, "")
		.slice(0, 72);
	if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
	return cleaned;
}

export function formatTemplateRelativePath(
	organization: BatchExportOrganization,
	pathTemplate: string | undefined,
	tokens: {
		harness: string;
		project: string;
		year: string;
		month: string;
		day: string;
		date: string;
		title: string;
		id: string;
	},
): string {
	let template = "{title}-{id}.md";
	if (organization === "harness") {
		template = "{harness}/{title}-{id}.md";
	} else if (organization === "date") {
		template = "{year}/{month}/{day}/{title}-{id}.md";
	} else if (organization === "project") {
		template = "{project}/{title}-{id}.md";
	} else if (organization === "custom" && pathTemplate?.trim()) {
		template = pathTemplate.trim();
	}

	const replaced = template
		.replaceAll("{harness}", tokens.harness)
		.replaceAll("{project}", tokens.project)
		.replaceAll("{year}", tokens.year)
		.replaceAll("{month}", tokens.month)
		.replaceAll("{day}", tokens.day)
		.replaceAll("{date}", tokens.date)
		.replaceAll("{title}", tokens.title)
		.replaceAll("{id}", tokens.id);

	const segments = replaced
		.split(/[/\\]+/u)
		.map((part) => part.trim())
		.filter((part) => part && part !== "." && part !== "..")
		.map((part, index, list) =>
			index === list.length - 1
				? sanitizeSegment(part.replace(/\.md$/iu, ""), "session")
				: sanitizeSegment(part, "unknown"),
		);

	return segments.length
		? `${segments.join("/")}.md`
		: `${tokens.title}-${tokens.id}.md`;
}

export function resolveExportTitle(
	metaTitle: string,
	rawTitle: string | undefined,
	harness: Parameters<typeof cleanSessionTitle>[1],
): string {
	const raw =
		metaTitle && metaTitle !== "Untitled session"
			? metaTitle
			: (rawTitle ?? metaTitle);
	return cleanSessionTitle(raw, harness);
}

/** Index exportable `isSubagent` (non-`isReview`) children by parent session key. */
export function buildSubagentChildrenMap(
	catalog: ReadonlyMap<string, SessionMeta>,
): Map<string, SessionMeta[]> {
	const childrenByParent = new Map<string, SessionMeta[]>();
	for (const candidate of catalog.values()) {
		if (
			!candidate.isSubagent ||
			candidate.isReview ||
			!candidate.parentSessionId
		) {
			continue;
		}
		const parentKey = `${candidate.harness}:${candidate.parentSessionId}`;
		const list = childrenByParent.get(parentKey) ?? [];
		list.push(candidate);
		childrenByParent.set(parentKey, list);
	}
	for (const list of childrenByParent.values()) {
		list.sort(
			(a, b) =>
				(a.startedAt ?? 0) - (b.startedAt ?? 0) || a.key.localeCompare(b.key),
		);
	}
	return childrenByParent;
}

/** Recursively collect `isSubagent` (non-`isReview`) descendant keys with cycle guarding. */
export function collectDescendantSubagentKeys(
	rootKey: string,
	catalog: ReadonlyMap<string, SessionMeta>,
	childrenByParent: ReadonlyMap<
		string,
		SessionMeta[]
	> = buildSubagentChildrenMap(catalog),
): string[] {
	const descendants: string[] = [];
	const visited = new Set<string>([rootKey]);
	const queue: string[] = [rootKey];
	while (queue.length > 0) {
		const currentKey = queue.shift();
		if (!currentKey) continue;
		const children = childrenByParent.get(currentKey);
		if (!children?.length) continue;
		for (const child of children) {
			if (visited.has(child.key)) continue;
			visited.add(child.key);
			descendants.push(child.key);
			queue.push(child.key);
		}
	}
	return descendants;
}

export interface BatchExportPlanItem {
	key: string;
	parentRootKey: string | null;
}

/**
 * Expand, deduplicate, and assign parent ownership for batch session export keys.
 * Subagent descendants are grouped under their owning root session in the batch.
 */
export function planBatchExportKeys(
	keys: readonly string[],
	catalog: ReadonlyMap<string, SessionMeta>,
	includeSubagents: boolean,
): BatchExportPlanItem[] {
	const uniqueKeys = [
		...new Set(keys.map((key) => key.trim()).filter(Boolean)),
	];
	if (!includeSubagents || uniqueKeys.length === 0) {
		return uniqueKeys.map((key) => ({ key, parentRootKey: null }));
	}

	const childrenByParent = buildSubagentChildrenMap(catalog);
	const descendantsByKey = new Map<string, string[]>();
	const descendantSetByKey = new Map<string, Set<string>>();
	const keyIndex = new Map<string, number>();

	for (const [idx, key] of uniqueKeys.entries()) {
		keyIndex.set(key, idx);
		const desc = collectDescendantSubagentKeys(key, catalog, childrenByParent);
		descendantsByKey.set(key, desc);
		descendantSetByKey.set(key, new Set(desc));
	}

	const rootKeys = uniqueKeys.filter((candidate) => {
		const candidateDesc = descendantSetByKey.get(candidate);
		const candidateIdx = keyIndex.get(candidate) ?? 0;
		return !uniqueKeys.some((other) => {
			if (other === candidate) return false;
			const otherDesc = descendantSetByKey.get(other);
			if (!otherDesc?.has(candidate)) return false;
			if (candidateDesc?.has(other)) {
				return (keyIndex.get(other) ?? 0) < candidateIdx;
			}
			return true;
		});
	});

	const plan: BatchExportPlanItem[] = [];
	const claimed = new Set<string>();

	for (const rootKey of rootKeys) {
		if (claimed.has(rootKey)) continue;
		claimed.add(rootKey);
		plan.push({ key: rootKey, parentRootKey: null });
		for (const descKey of descendantsByKey.get(rootKey) ?? []) {
			if (claimed.has(descKey)) continue;
			claimed.add(descKey);
			plan.push({ key: descKey, parentRootKey: rootKey });
		}
	}

	return plan;
}

/** Compute the template-formatted relative `.md` path from session metadata and usage records. */
export function computeExportRelativePath(
	meta: SessionMeta,
	records: readonly UsageRecord[],
	options: {
		organization: BatchExportOrganization;
		pathTemplate?: string;
		title?: string;
		startedAt?: number | null;
	},
): string {
	const title =
		options.title ?? resolveExportTitle(meta.title, undefined, meta.harness);
	const ts =
		records.at(-1)?.timestamp ??
		meta.startedAt ??
		options.startedAt ??
		Date.now();
	const dt = new Date(ts);
	const pad = (value: number) => String(value).padStart(2, "0");
	const year = String(dt.getFullYear());
	const month = pad(dt.getMonth() + 1);
	const day = pad(dt.getDate());
	return formatTemplateRelativePath(
		options.organization,
		options.pathTemplate,
		{
			harness: sanitizeSegment(meta.harness, "harness"),
			project: sanitizeSegment(exportProjectName(meta.cwd), "unknown-project"),
			year,
			month,
			day,
			date: `${year}-${month}-${day}`,
			title: safeFilename(title || meta.sessionId),
			id: safeFilename(meta.sessionId).slice(-8) || "session",
		},
	);
}

/** Place a descendant subagent `.md` file under `subagents/` next to its parent `.md`. */
export function groupSubagentRelativePath(
	parentDir: string,
	childRawRelative: string,
): string {
	const fileName = path.posix.basename(childRawRelative);
	if (!parentDir || parentDir === ".") {
		return path.posix.join("subagents", fileName);
	}
	return path.posix.join(parentDir, "subagents", fileName);
}

/** Format a parsed transcript session into a relative export path and markdown body. */
export function renderExportSessionItem(
	item: ExportWorkerItem,
	session: TranscriptSession,
	options: {
		detail: SessionDetailLevel;
		includeTimestamps: boolean;
		includeTokenStats: boolean;
		includeReasoning?: boolean;
		includeAgentMessages?: boolean;
		organization: BatchExportOrganization;
		pathTemplate?: string;
	},
): { rawRelative: string; content: string | null; currentTitle: string } {
	session.usageRecords = item.records;
	session.isSubagent = session.isSubagent || item.meta.isSubagent;
	session.isReview = session.isReview || item.meta.isReview;
	session.parentSessionId ??= item.meta.parentSessionId ?? null;
	session.title = resolveExportTitle(
		item.meta.title,
		session.title,
		session.harness,
	);
	const currentTitle = session.title.replace(/\s+/gu, " ").trim().slice(0, 80);
	const markdown = renderSessionMarkdown(session, {
		detail: options.detail,
		includeTimestamps: options.includeTimestamps,
		includeTokenStats: options.includeTokenStats,
		includeReasoning: options.includeReasoning,
		includeAgentMessages: options.includeAgentMessages,
	});
	if (!markdown) {
		return { rawRelative: "", content: null, currentTitle };
	}
	const rawRelative = computeExportRelativePath(item.meta, item.records, {
		organization: options.organization,
		pathTemplate: options.pathTemplate,
		title: session.title,
		startedAt: session.startedAt,
	});
	return { rawRelative, content: markdown, currentTitle };
}
