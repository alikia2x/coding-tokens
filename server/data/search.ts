import { modelProvider } from "@shared/models";
import {
	type BodyTermHint,
	canSessionMatchWithBodyHints,
	evaluateSessionMetadataState,
	isEmptySearch,
	matchesSessionQuery,
	matchesTextQuery,
	normalizeSearchText,
	type ParsedSearch,
	parseSearchQuery,
	type SearchableSession,
	scoreSessionQuery,
} from "@shared/search";
import type {
	HarnessName,
	SearchPayload,
	SearchSessionResult,
	SessionSummary,
	SessionsSearchPayload,
	UsageRecord,
} from "@shared/types";
import { HARNESS_LABELS } from "@shared/types";
import { defaultHarnessRegistry } from "../../src/providers/registry";
import { store } from "./store";
import { projectName, summarizeRecords, totalTokens } from "./totals";

export interface SearchDataSource {
	allRecords(): readonly UsageRecord[];
	sessionSummaries(range: {
		from: number | null;
		until: number | null;
	}): SessionSummary[];
	searchTextKeysFts(ftsQuery: string, limit?: number): Set<string> | null;
	sessionTextsByKeys(keys: readonly string[]): Map<string, string>;
	searchTextKeysBySubstring?(terms: readonly string[]): Set<string>;
	searchTextsBySubstring(terms: readonly string[]): Map<string, string>;
	harnessIds?(): HarnessName[];
	harnessLabel?(harness: HarnessName): string;
}

const defaultSearchSource: SearchDataSource = {
	allRecords: () => store.allRecords(),
	sessionSummaries: (range) => store.sessionSummaries(range),
	searchTextKeysFts: (ftsQuery, limit) =>
		store.searchTextKeysFts(ftsQuery, limit),
	sessionTextsByKeys: (keys) => store.sessionTextsByKeys(keys),
	searchTextKeysBySubstring: (terms) => store.searchTextKeysBySubstring(terms),
	searchTextsBySubstring: (terms) => store.searchTextsBySubstring(terms),
};

interface TermBodyLookup {
	keys: Set<string>;
	exact: boolean;
}

function buildTrigramFtsQuery(term: string): {
	ftsQuery: string | null;
	exact: boolean;
} {
	const trimmed = term.trim();
	if (!trimmed) return { ftsQuery: null, exact: false };
	const segments = trimmed.split(/\s+/u).filter(Boolean);
	if (segments.length === 0) return { ftsQuery: null, exact: false };
	const trigramSegments = segments.filter((seg) => Array.from(seg).length >= 3);
	if (trigramSegments.length === 0) {
		return { ftsQuery: null, exact: false };
	}
	const ftsQuery = trigramSegments
		.map((seg) => `"${seg.replaceAll(/"/gu, '""')}"`)
		.join(" ");
	const exact = segments.length === 1 && trigramSegments.length === 1;
	return { ftsQuery, exact };
}

function lookupBodyHitsForTerm(
	term: string,
	source: SearchDataSource,
	preloadedBodies: Map<string, string>,
): TermBodyLookup {
	const trimmed = term.trim();
	if (!trimmed) return { keys: new Set(), exact: true };

	const { ftsQuery, exact: ftsExact } = buildTrigramFtsQuery(trimmed);
	if (ftsQuery) {
		const ftsHits = source.searchTextKeysFts(ftsQuery);
		if (ftsHits !== null) {
			return { keys: ftsHits, exact: ftsExact };
		}
	}

	// Short terms (< 3 chars, e.g. 2-char CJK like "搜索") or FTS unavailable:
	// use key-only substring scan when supported to avoid allocating full bodies.
	const hasWhitespace = /\s/u.test(trimmed);
	const lookupTerms = hasWhitespace
		? trimmed.split(/\s+/u).filter(Boolean)
		: [trimmed];
	if (source.searchTextKeysBySubstring) {
		const keys = hasWhitespace
			? intersectSubstringKeys(lookupTerms, source)
			: source.searchTextKeysBySubstring(lookupTerms);
		return { keys, exact: !hasWhitespace };
	}

	const matches = source.searchTextsBySubstring(lookupTerms);
	for (const [key, body] of matches) {
		preloadedBodies.set(key, body);
	}
	return { keys: new Set(matches.keys()), exact: !hasWhitespace };
}

function intersectSubstringKeys(
	segments: readonly string[],
	source: SearchDataSource,
): Set<string> {
	if (!source.searchTextKeysBySubstring || segments.length === 0) {
		return new Set();
	}
	let current = source.searchTextKeysBySubstring([segments[0] ?? ""]);
	for (let i = 1; i < segments.length && current.size > 0; i++) {
		const next = source.searchTextKeysBySubstring([segments[i] ?? ""]);
		const intersected = new Set<string>();
		for (const key of current) {
			if (next.has(key)) intersected.add(key);
		}
		current = intersected;
	}
	return current;
}

function selectCandidateSessions(
	sessions: readonly SessionSummary[],
	query: ParsedSearch,
	source: SearchDataSource,
): { candidates: SessionSummary[]; bodies: Map<string, string> } {
	const bodies = new Map<string, string>();
	if (isEmptySearch(query)) {
		return { candidates: [...sessions], bodies };
	}

	const matchedByMeta: SessionSummary[] = [];
	const needsBody: SessionSummary[] = [];

	for (const session of sessions) {
		const state = evaluateSessionMetadataState(
			sessionSearchable(session),
			query,
		);
		if (state === "match") {
			matchedByMeta.push(session);
		} else if (state === "needs_body") {
			needsBody.push(session);
		}
	}

	if (query.terms.length === 0 && query.negativeTerms.length === 0) {
		return { candidates: matchedByMeta, bodies };
	}

	const candidates: SessionSummary[] = [...matchedByMeta];
	const keysToFetch = new Set<string>();

	// Metadata-matched sessions already satisfy the query; load their bodies
	// only when positive terms exist so snippets and body scoring stay accurate.
	if (query.terms.length > 0) {
		for (const session of matchedByMeta) {
			keysToFetch.add(session.key);
		}
	}

	if (needsBody.length > 0) {
		const termLookups = new Map<string, TermBodyLookup>();
		const getTermLookup = (term: string): TermBodyLookup => {
			let lookup = termLookups.get(term);
			if (!lookup) {
				lookup = lookupBodyHitsForTerm(term, source, bodies);
				termLookups.set(term, lookup);
			}
			return lookup;
		};

		// Populate hits for every positive term upfront (one fast index lookup per unique term).
		for (const term of query.terms) {
			getTermLookup(term);
		}

		// For negative terms, also query index hits so negative-only queries (e.g. "-test")
		// don't load every session body, while keeping exactness checks sound.
		for (const term of query.negativeTerms) {
			getTermLookup(term);
		}

		for (const session of needsBody) {
			const searchable = sessionSearchable(session);
			const canMatch = canSessionMatchWithBodyHints(
				searchable,
				query,
				(term): BodyTermHint => {
					const lookup = termLookups.get(term);
					if (!lookup) return { matches: false, exact: false };
					return {
						matches: lookup.keys.has(session.key),
						exact: lookup.exact,
					};
				},
			);
			if (!canMatch) continue;
			candidates.push(session);
			// Only load body if we need it for exact verification or snippet/scoring.
			// If every term in the query is negative and exact, non-hits don't need body.
			const needsBodyForVerificationOrSnippet =
				query.terms.length > 0 ||
				query.negativeTerms.some((term) => {
					const lookup = termLookups.get(term);
					return !lookup?.exact || lookup.keys.has(session.key);
				});
			if (needsBodyForVerificationOrSnippet) {
				keysToFetch.add(session.key);
			}
		}
	}

	const missingKeys: string[] = [];
	for (const key of keysToFetch) {
		if (!bodies.has(key)) {
			missingKeys.push(key);
		}
	}
	if (missingKeys.length > 0) {
		for (const [key, body] of source.sessionTextsByKeys(missingKeys)) {
			bodies.set(key, body);
		}
	}
	return { candidates, bodies };
}

function sessionSearchable(
	session: SessionSummary,
	body?: string,
): SearchableSession {
	return {
		key: session.key,
		title: session.title,
		projectName: session.projectName,
		cwd: session.cwd,
		harness: `${session.harness} ${HARNESS_LABELS[session.harness]}`,
		models: session.models,
		sessionId: session.sessionId,
		isSubagent: session.isSubagent,
		hasTranscript: session.hasTranscript,
		costUsd:
			session.isSubagent || session.isReview
				? session.totals.costUsd
				: (session.combinedTotals?.costUsd ?? session.totals.costUsd),
		body,
		lastActivityAt: session.lastActivityAt,
	};
}

export interface SessionIdResolveResult {
	query: string;
	exact: SessionSummary | null;
	matches: SessionSummary[];
}

export function resolveSessionById(
	raw: string,
	source: SearchDataSource = defaultSearchSource,
): SessionIdResolveResult {
	const trimmed = raw.trim();
	const stripped = trimmed.toLowerCase().startsWith("id:")
		? trimmed.slice(3).trim()
		: trimmed;
	const needle = stripped.toLowerCase();
	if (!needle) return { query: raw, exact: null, matches: [] };

	const sessions = source.sessionSummaries({ from: null, until: null });
	const byRecent = (left: SessionSummary, right: SessionSummary) =>
		(right.lastActivityAt ?? right.startedAt ?? 0) -
		(left.lastActivityAt ?? left.startedAt ?? 0);

	const exactMatches = sessions
		.filter(
			(s) =>
				s.key.toLowerCase() === needle || s.sessionId.toLowerCase() === needle,
		)
		.sort(byRecent);
	if (exactMatches.length === 1) {
		return {
			query: raw,
			exact: exactMatches[0] ?? null,
			matches: exactMatches,
		};
	}
	if (exactMatches.length > 1) {
		return { query: raw, exact: null, matches: exactMatches.slice(0, 10) };
	}

	const prefixMatches = sessions
		.filter(
			(s) =>
				s.sessionId.toLowerCase().startsWith(needle) ||
				s.key.toLowerCase().startsWith(needle),
		)
		.sort(byRecent);
	if (prefixMatches.length > 0) {
		return {
			query: raw,
			exact:
				prefixMatches.length === 1 && needle.length >= 6
					? (prefixMatches[0] ?? null)
					: null,
			matches: prefixMatches.slice(0, 10),
		};
	}

	if (needle.length >= 6) {
		const substringMatches = sessions
			.filter(
				(s) =>
					s.sessionId.toLowerCase().includes(needle) ||
					s.key.toLowerCase().includes(needle),
			)
			.sort(byRecent);
		return {
			query: raw,
			exact:
				substringMatches.length === 1 ? (substringMatches[0] ?? null) : null,
			matches: substringMatches.slice(0, 10),
		};
	}

	return { query: raw, exact: null, matches: [] };
}

export function extractSnippet(
	body: string | undefined,
	terms: readonly string[],
	maxLength = 140,
): string | null {
	if (!body || !terms.length) return null;
	const findInText = (
		sourceText: string,
		haystack: string,
		needles: readonly string[],
	): string | null => {
		let bestIndex = -1;
		let bestLen = 0;
		for (const term of needles) {
			if (!term) continue;
			const index = haystack.indexOf(term);
			if (index >= 0 && (bestIndex === -1 || index < bestIndex)) {
				bestIndex = index;
				bestLen = term.length;
			}
		}
		if (bestIndex < 0) return null;
		const lead = Math.min(36, Math.floor((maxLength - bestLen) / 3));
		const start = Math.max(0, bestIndex - lead);
		const end = Math.min(sourceText.length, start + maxLength);
		const slice = sourceText.slice(start, end).replaceAll(/\s+/gu, " ").trim();
		if (!slice) return null;
		return `${start > 0 ? "…" : ""}${slice}${end < sourceText.length ? "…" : ""}`;
	};

	const lowerTerms = terms.map((term) => term.toLowerCase()).filter(Boolean);
	const direct = findInText(body, body.toLowerCase(), lowerTerms);
	if (direct) return direct;

	// Fallback for phrases spanning newlines/extra whitespace or diacritics (e.g. café vs cafe).
	const normalizedBody = normalizeSearchText(body);
	const normalizedTerms = terms.map(normalizeSearchText).filter(Boolean);
	return findInText(normalizedBody, normalizedBody, normalizedTerms);
}

function toSearchSession(
	session: SessionSummary,
	score: number,
	snippet: string | null,
): SearchSessionResult {
	return {
		key: session.key,
		harness: session.harness,
		sessionId: session.sessionId,
		title: session.title,
		projectName: session.projectName,
		cwd: session.cwd,
		models: session.models,
		lastActivityAt: session.lastActivityAt,
		costUsd:
			session.isSubagent || session.isReview
				? session.totals.costUsd
				: (session.combinedTotals?.costUsd ?? session.totals.costUsd),
		score,
		snippet,
	};
}

export interface SearchOptions {
	includeInternal?: boolean;
}

export function sessionSearchMatches(
	raw: string,
	range: { from: number | null; until: number | null } = {
		from: null,
		until: null,
	},
	source: SearchDataSource = defaultSearchSource,
	options: SearchOptions = {},
): SessionsSearchPayload {
	const query = parseSearchQuery(raw);
	const allSessions = source.sessionSummaries(range);
	const includeInternal = options.includeInternal === true;
	const sessions = includeInternal
		? allSessions
		: allSessions.filter((session) => !session.isSubagent && !session.isReview);
	if (isEmptySearch(query)) {
		return {
			query: raw,
			keys: sessions.map((session) => session.key),
			snippets: {},
		};
	}
	const { candidates, bodies: candidateBodies } = selectCandidateSessions(
		sessions,
		query,
		source,
	);
	const keys: string[] = [];
	const snippets: Record<string, string> = {};
	const hasTextTerms = query.terms.length > 0;
	for (const session of candidates) {
		const body = candidateBodies.get(session.key);
		if (!matchesSessionQuery(sessionSearchable(session, body), query)) continue;
		keys.push(session.key);
		if (hasTextTerms) {
			const snippet = extractSnippet(body, query.terms);
			if (snippet) snippets[session.key] = snippet;
		}
	}
	return { query: raw, keys, snippets };
}

function scoreEntityRelevance(
	query: ParsedSearch,
	primary: string,
	secondary?: string,
): number {
	const p = normalizeSearchText(primary);
	const s = secondary ? normalizeSearchText(secondary) : "";
	const raw = normalizeSearchText(query.raw);
	let score = 0;
	if (raw) {
		if (p === raw) score += 100;
		else if (p.startsWith(raw)) score += 50;
		else if (p.includes(raw)) score += 25;
		else if (s?.includes(raw)) score += 10;
	}
	for (const term of query.terms) {
		if (p === term) score += 40;
		else if (p.startsWith(term)) score += 20;
		else if (p.includes(term)) score += 10;
		else if (s?.includes(term)) score += 5;
	}
	return score;
}

export function searchPayload(
	raw: string,
	limit = 8,
	source: SearchDataSource = defaultSearchSource,
	options: SearchOptions = {},
): SearchPayload {
	const query = parseSearchQuery(raw);
	const records = source.allRecords();
	const allSessions = source.sessionSummaries({ from: null, until: null });
	const includeInternal = options.includeInternal === true;
	const sessions = includeInternal
		? allSessions
		: allSessions.filter((session) => !session.isSubagent && !session.isReview);
	const { candidates, bodies: candidateBodies } = selectCandidateSessions(
		sessions,
		query,
		source,
	);
	const matchedSessions = candidates
		.map((session) => {
			const body = candidateBodies.get(session.key);
			const searchable = sessionSearchable(session, body);
			if (!matchesSessionQuery(searchable, query)) return null;
			return toSearchSession(
				session,
				scoreSessionQuery(searchable, query),
				extractSnippet(body, query.terms),
			);
		})
		.filter((session): session is SearchSessionResult => session !== null)
		.sort(
			(left, right) =>
				right.score - left.score ||
				(right.lastActivityAt ?? 0) - (left.lastActivityAt ?? 0),
		)
		.slice(0, limit);

	const projectGroups = new Map<string, UsageRecord[]>();
	const modelGroups = new Map<string, UsageRecord[]>();
	const harnessGroups = new Map<HarnessName, UsageRecord[]>();
	for (const record of records) {
		const projectKey = record.cwd ?? "";
		const pList = projectGroups.get(projectKey) ?? [];
		pList.push(record);
		projectGroups.set(projectKey, pList);

		const mList = modelGroups.get(record.model) ?? [];
		mList.push(record);
		modelGroups.set(record.model, mList);

		const hList = harnessGroups.get(record.harness) ?? [];
		hList.push(record);
		harnessGroups.set(record.harness, hList);
	}

	const projects = [...projectGroups.entries()]
		.map(([cwd, groupRecords]) => {
			const name = projectName(cwd || null);
			const totals = summarizeRecords(groupRecords);
			const score = scoreEntityRelevance(query, name, cwd || "");
			return {
				cwd: cwd || null,
				name,
				sessions: totals.sessions,
				costUsd: totals.costUsd,
				tokens: totalTokens(totals),
				score,
			};
		})
		.filter((project) =>
			matchesTextQuery(query, [project.name, project.cwd ?? ""], {
				project: [project.name, project.cwd ?? ""],
			}),
		)
		.sort(
			(left, right) => right.score - left.score || right.costUsd - left.costUsd,
		)
		.slice(0, limit / 2);

	const models = [...modelGroups.entries()]
		.map(([model, groupRecords]) => {
			const totals = summarizeRecords(groupRecords);
			const provider = modelProvider(model) ?? "";
			const score = scoreEntityRelevance(query, model, provider);
			return {
				model,
				provider,
				costUsd: totals.costUsd,
				requests: groupRecords.length,
				tokens: totalTokens(totals),
				score,
			};
		})
		.filter((model) =>
			matchesTextQuery(query, [model.model, model.provider], {
				model: [model.model],
			}),
		)
		.sort(
			(left, right) => right.score - left.score || right.costUsd - left.costUsd,
		)
		.slice(0, limit / 2);

	const allHarnesses =
		source.harnessIds?.() ??
		defaultHarnessRegistry.getAll().map((p) => p.metadata.id);
	const harnesses = allHarnesses
		.map((harness) => {
			const harnessRecords = harnessGroups.get(harness) ?? [];
			const totals = summarizeRecords(harnessRecords);
			const provider = defaultHarnessRegistry.get(harness);
			const label =
				source.harnessLabel?.(harness) ??
				HARNESS_LABELS[harness] ??
				provider?.metadata.displayName ??
				harness;
			const score = scoreEntityRelevance(query, label, harness);
			return {
				harness,
				label,
				sessions: totals.sessions,
				costUsd: totals.costUsd,
				score,
			};
		})
		.filter(
			(row) =>
				isEmptySearch(query) ||
				matchesTextQuery(query, [row.label, row.harness], {
					harness: [row.label, row.harness],
				}),
		)
		.sort(
			(left, right) => right.score - left.score || right.costUsd - left.costUsd,
		)
		.map(({ label: _label, score: _score, ...row }) => row);

	return {
		query: raw,
		sessions: matchedSessions,
		projects: projects.map(({ tokens: _tokens, ...project }) => project),
		models: models.map(
			({ tokens: _tokens, provider: _provider, ...model }) => model,
		),
		harnesses,
	};
}
