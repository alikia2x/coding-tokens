import { parseArgs } from "node:util";
import type {
	DetailItem,
	SessionDetailLevel,
	SessionDetailPayload,
	SessionSummary,
} from "@shared/types";
import { sessionSearchMatches } from "../../../server/data/search";
import { sessionDetailPayload } from "../../../server/data/session-detail";
import { renderSingleSessionExport } from "../../../server/data/session-export";
import {
	allHarnessIds,
	CLI_NAME,
	CliUsageError,
	EXPORT_DETAIL_LEVELS,
	getHarnessLabel,
	parseList,
	parseMultiList,
	parseNonNegativeInt,
	parsePositiveInt,
	parseTurnRange,
	resolveProjectPaths,
	resolveTimeWindow,
	type TurnRangeSpec,
} from "../args";
import { printWarnings, resolveSessionKey, withCliStore } from "../data";
import {
	createStyle,
	formatCost,
	formatDuration,
	formatNumber,
	formatRelativeTime,
	formatTimestamp,
	formatTokens,
	renderTable,
	shortenHome,
} from "../terminal";

const SORT_KEYS = ["recent", "cost", "tokens", "requests", "title"] as const;
type SessionSortKey = (typeof SORT_KEYS)[number];

export const SHOW_ONLY_FILTERS = [
	"user",
	"assistant",
	"tools",
	"errors",
	"reasoning",
] as const;
export type ShowOnlyFilter = (typeof SHOW_ONLY_FILTERS)[number];

export interface ShowFilterOptions {
	turns?: TurnRangeSpec;
	tail?: number;
	only?: readonly ShowOnlyFilter[];
	match?: string;
	context?: number;
	maxChars?: number;
}

export interface ShowFilterResult {
	items: DetailItem[];
	totalAfterFilter: number;
	omittedByBudget: number;
}

const ERROR_TEXT_RE = /\b(error|failed|exception|traceback)\b/iu;

function matchesOnlyFilter(item: DetailItem, only: ShowOnlyFilter): boolean {
	switch (only) {
		case "user":
			return item.role === "user" && item.kind === "message";
		case "assistant":
			return item.role === "assistant" && item.kind === "message";
		case "tools":
			return item.kind === "tool_call" || item.kind === "tool_result";
		case "errors":
			return (
				item.status === "error" ||
				item.status === "failed" ||
				(item.kind === "tool_result" &&
					ERROR_TEXT_RE.test(item.outputText ?? ""))
			);
		case "reasoning":
			return item.kind === "reasoning";
	}
}

function itemCharLength(item: DetailItem): number {
	return Math.max(
		1,
		(item.text?.length ?? 0) +
			(item.inputText?.length ?? 0) +
			(item.outputText?.length ?? 0),
	);
}

function truncateField(
	value: string | null,
	remainingBudget: number,
): { text: string | null; used: number } {
	if (!value) return { text: value, used: 0 };
	if (value.length <= remainingBudget) {
		return { text: value, used: value.length };
	}
	const marker = "...[truncated]";
	if (remainingBudget <= marker.length) {
		const clipped = marker.slice(0, Math.max(1, remainingBudget));
		return { text: clipped, used: clipped.length };
	}
	const clipped = `${value.slice(0, remainingBudget - marker.length)}${marker}`;
	return { text: clipped, used: clipped.length };
}

function truncateItemToBudget(item: DetailItem, maxChars: number): DetailItem {
	let remaining = Math.max(1, maxChars);
	const textRes = truncateField(item.text, remaining);
	remaining = Math.max(0, remaining - textRes.used);
	const inputRes = truncateField(item.inputText, remaining);
	remaining = Math.max(0, remaining - inputRes.used);
	const outputRes = truncateField(item.outputText, remaining);
	return {
		...item,
		text: textRes.text,
		inputText: inputRes.text,
		outputText: outputRes.text,
		truncated: true,
	};
}

export function filterShowItems(
	payload: SessionDetailPayload,
	options: ShowFilterOptions,
): ShowFilterResult {
	let items: DetailItem[] = [...payload.items];

	const turnNumberById = new Map<string, number>();
	if (payload.turns.length > 0) {
		for (let i = 0; i < payload.turns.length; i += 1) {
			const turn = payload.turns[i];
			if (turn) {
				turnNumberById.set(turn.id, i + 1);
			}
		}
	} else {
		let nextTurn = 1;
		for (const item of items) {
			if (item.turnId && !turnNumberById.has(item.turnId)) {
				turnNumberById.set(item.turnId, nextTurn);
				nextTurn += 1;
			}
		}
	}

	const maxTurn =
		payload.turns.length > 0 ? payload.turns.length : turnNumberById.size;

	if (options.turns) {
		const { start, end } = options.turns;
		if (maxTurn > 0) {
			items = items.filter((item) => {
				const turnNumber = item.turnId
					? turnNumberById.get(item.turnId)
					: undefined;
				if (turnNumber === undefined) return false;
				if (start !== null && turnNumber < start) return false;
				if (end !== null && turnNumber > end) return false;
				return true;
			});
		} else {
			items = [];
		}
	} else if (options.tail !== undefined) {
		if (maxTurn > 0) {
			const minTurn = Math.max(1, maxTurn - options.tail + 1);
			items = items.filter((item) => {
				const turnNumber = item.turnId
					? turnNumberById.get(item.turnId)
					: undefined;
				return turnNumber !== undefined && turnNumber >= minTurn;
			});
		} else {
			items = items.slice(-options.tail);
		}
	}

	if (options.only && options.only.length > 0) {
		const filters = options.only;
		items = items.filter((item) =>
			filters.some((kind) => matchesOnlyFilter(item, kind)),
		);
	}

	const matchNeedle = options.match?.trim().toLowerCase() ?? "";
	if (matchNeedle) {
		const contextCount = options.context ?? 0;
		const keepIndices = new Set<number>();
		for (let i = 0; i < items.length; i += 1) {
			const item = items[i];
			if (!item) continue;
			const haystack = [item.text, item.inputText, item.outputText, item.name]
				.filter((part): part is string => Boolean(part))
				.join("\n")
				.toLowerCase();
			if (haystack.includes(matchNeedle)) {
				const low = Math.max(0, i - contextCount);
				const high = Math.min(items.length - 1, i + contextCount);
				for (let j = low; j <= high; j += 1) {
					keepIndices.add(j);
				}
			}
		}
		items = items.filter((_, idx) => keepIndices.has(idx));
	}

	const totalAfterFilter = items.length;
	let omittedByBudget = 0;

	if (options.maxChars !== undefined && items.length > 0) {
		const maxChars = options.maxChars;
		const kept: DetailItem[] = [];
		let usedChars = 0;
		for (const item of items) {
			const len = itemCharLength(item);
			if (kept.length === 0) {
				kept.push(len > maxChars ? truncateItemToBudget(item, maxChars) : item);
				usedChars += Math.min(len, maxChars);
				continue;
			}
			if (usedChars + len > maxChars) {
				break;
			}
			kept.push(item);
			usedChars += len;
		}
		omittedByBudget = items.length - kept.length;
		items = kept;
	}

	return {
		items,
		totalAfterFilter,
		omittedByBudget,
	};
}

export function printSessionsHelp(): void {
	console.log(`Usage: ${CLI_NAME} sessions [query] [options]
       ${CLI_NAME} search <query> [options]
       ${CLI_NAME} sessions show <session-id> [options]

List, search, and inspect AI coding sessions using the local FTS5 index.

Subactions:
  sessions [query]       List sessions or run boolean/full-text search
  sessions show <id>     Inspect messages, tool calls, and metrics for a session

Search & Filter Options:
  -q, --query <text>     Search query (supports AND, OR, -exclude, "phrases", harness:)
  --harness <names>      Filter by harness (${allHarnessIds().join(", ")})
  --model <names>        Filter by model name
  --project <path>       Filter by project directory (repeatable)
  -r, --range <preset>   Time range: today, yesterday, 7d, 30d, 90d, 1y, all, <N>h/d/w
  --date <YYYY-MM-DD>    Filter to one local date
  --since <datetime>     Range start, inclusive
  --until <datetime>     Range end, inclusive
  --include-internal     Include subagent and internal review sessions

Display Options:
  --sort <key>           Sort by: recent, cost, tokens, requests, title (default: recent)
  --limit <n>            Max sessions to display in table mode (default: 20)
  --offset <n>           Skip the first N matching sessions (default: 0)
  -f, --format <fmt>     Output format: table or json (default: table)
  --fresh                Re-sync local index before querying
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  --quiet                Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} sessions --range 7d --sort cost
  ${CLI_NAME} sessions --offset 20 --limit 20 --format json
  ${CLI_NAME} search "authentication OR oauth" --harness claude
  ${CLI_NAME} sessions show <session-id> --stats`);
}

export function printShowHelp(): void {
	console.log(`Usage: ${CLI_NAME} show <session-id> [options]
       ${CLI_NAME} sessions show <session-id> [options]

Inspect a single session transcript, subagent lineage, and generation metrics.

Options:
  --detail <level>       Detail level: ${EXPORT_DETAIL_LEVELS.join(", ")}
                         (default: chat_compact)
  --turns <spec>         Slice by 1-based turn range (N, N..M, N.., ..M)
  --tail <n>             Show only the last N turns
  --only <filters>       Comma-separated filter: user, assistant, tools, errors, reasoning
  --match <keyword>      Filter items containing keyword (case-insensitive)
  --context <n>          Include N neighboring items around each --match hit
  --max-chars <n>        Cap output transcript budget in characters
  --stats                Show generation performance metrics (TTFT, throughput, durations)
  -f, --format <fmt>     Output format: text, markdown, or json (default: text)
  --db <path>            Override local SQLite database path
  --no-color             Disable colored terminal output
  --quiet                Suppress warnings and progress spinners
  -h, --help             Show this help message

Examples:
  ${CLI_NAME} show abc12345
  ${CLI_NAME} show abc12345 --tail 3 --detail chat_tools
  ${CLI_NAME} show abc12345 --detail agent --only errors --match timeout --context 1
  ${CLI_NAME} show abc12345 --turns 1..4 --max-chars 8000 --format json`);
}

function totalTokens(s: SessionSummary): number {
	return (
		s.totals.inputTokens +
		s.totals.outputTokens +
		s.totals.cacheReadTokens +
		s.totals.cacheWriteTokens
	);
}

function shortKey(key: string): string {
	const sep = key.indexOf(":");
	const id = sep > 0 ? key.slice(sep + 1) : key;
	if (id.length <= 14) return key;
	const prefix = sep > 0 ? `${key.slice(0, sep)}:` : "";
	return `${prefix}${id.slice(0, 12)}`;
}

export async function runShowCommand(args: string[]): Promise<void> {
	let values: ReturnType<typeof parseArgs>["values"];
	let positionals: string[];
	try {
		({ values, positionals } = parseArgs({
			args,
			allowPositionals: true,
			options: {
				detail: { type: "string" },
				turns: { type: "string" },
				tail: { type: "string" },
				only: { type: "string" },
				match: { type: "string" },
				context: { type: "string" },
				"max-chars": { type: "string" },
				stats: { type: "boolean" },
				format: { type: "string", short: "f" },
				db: { type: "string" },
				"no-color": { type: "boolean" },
				quiet: { type: "boolean", short: "q" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		throw new CliUsageError(
			error instanceof Error ? error.message : String(error),
			{ hint: `Run "${CLI_NAME} show --help" for usage` },
		);
	}

	if (values.help) {
		printShowHelp();
		return;
	}

	const targetId = positionals[0];
	if (!targetId) {
		throw new CliUsageError("Missing session ID", {
			hint: `Run "${CLI_NAME} sessions" to find a session ID, then pass "${CLI_NAME} show <id>"`,
		});
	}

	const detailList = parseList(
		values.detail as string | undefined,
		EXPORT_DETAIL_LEVELS,
		"--detail",
	);
	if (detailList && detailList.length !== 1) {
		throw new CliUsageError("--detail accepts exactly one level");
	}
	const level: SessionDetailLevel = detailList?.[0] ?? "chat_compact";

	const turns = parseTurnRange(values.turns as string | undefined);
	const tail = parsePositiveInt(values.tail as string | undefined, "--tail");
	if (turns && tail !== undefined) {
		throw new CliUsageError("--turns cannot be combined with --tail");
	}
	const only = parseList(
		values.only as string | undefined,
		SHOW_ONLY_FILTERS,
		"--only",
	);
	const match = values.match as string | undefined;
	const context =
		parseNonNegativeInt(values.context as string | undefined, "--context") ?? 0;
	const maxChars = parsePositiveInt(
		values["max-chars"] as string | undefined,
		"--max-chars",
	);
	const filterOptions: ShowFilterOptions = {
		turns,
		tail,
		only,
		match,
		context,
		maxChars,
	};

	const format = (values.format as string | undefined) ?? "text";
	if (format !== "text" && format !== "markdown" && format !== "json") {
		throw new CliUsageError("--format accepts text, markdown, or json");
	}

	const showStats = Boolean(values.stats);
	const noColor = Boolean(values["no-color"]);
	const quiet = Boolean(values.quiet);
	const style = createStyle({ noColor });

	await withCliStore(
		{
			dbPath: values.db as string | undefined,
			quiet,
			json: format === "json",
			noColor,
		},
		async (s) => {
			const key = resolveSessionKey(s, targetId);

			if (format === "markdown") {
				const exported = await renderSingleSessionExport(key, level);
				process.stdout.write(exported.markdown);
				return;
			}

			const payload = await sessionDetailPayload(key, level);
			const filtered = filterShowItems(payload, filterOptions);
			if (format === "json") {
				console.log(
					JSON.stringify(
						{
							...payload,
							items: filtered.items,
							totalItems: payload.items.length,
							filteredItems: filtered.totalAfterFilter,
							omittedItems: filtered.omittedByBudget,
							truncated: payload.truncated || filtered.omittedByBudget > 0,
						},
						null,
						2,
					),
				);
				printWarnings(payload.warnings, style, quiet);
				return;
			}

			const { summary, stats } = payload;
			const items = filtered.items;
			const cost = formatCost(
				summary.totals.costUsd,
				summary.totals.estimatedRequests > 0 ||
					summary.totals.unpricedRequests > 0,
				summary.totals.unpricedRequests === summary.totals.requests &&
					summary.totals.requests > 0,
			);

			console.log(style.bold(summary.title));
			console.log(
				`${style.dim("Key:")} ${summary.key}   ${style.dim("Harness:")} ${getHarnessLabel(summary.harness)}   ${style.dim("Project:")} ${shortenHome(summary.cwd)}`,
			);
			console.log(
				`${style.dim("Started:")} ${formatTimestamp(summary.startedAt)}   ${style.dim("Duration:")} ${formatDuration(summary.durationMs)}   ${style.dim("Models:")} ${summary.models.join(", ") || "-"}`,
			);
			console.log(
				`${style.dim("Usage:")} ${formatNumber(summary.totals.requests)} requests, ${formatTokens(totalTokens(summary))} tokens, ${style.green(cost)}`,
			);
			if (payload.parentSession) {
				console.log(
					`${style.dim("Parent:")} ${shortKey(payload.parentSession.key)} (${payload.parentSession.title})`,
				);
			}
			if (payload.childSessions && payload.childSessions.length > 0) {
				console.log(
					`${style.dim(`Subagents (${payload.childSessions.length}):`)}`,
				);
				for (const child of payload.childSessions.slice(0, 5)) {
					const roleTag =
						child.subagentRole || child.subagentType || "subagent";
					console.log(
						`  ${style.cyan(shortKey(child.key))}  [${roleTag}]  ${child.title}`,
					);
				}
				if (payload.childSessions.length > 5) {
					console.log(
						style.dim(
							`  ...and ${payload.childSessions.length - 5} more subagent(s)`,
						),
					);
				}
			}

			if (showStats && stats.metrics) {
				const m = stats.metrics;
				console.log("");
				console.log(style.bold("Generation Metrics"));
				console.log(
					`  Turns: ${formatNumber(stats.turns)} (measured ${formatNumber(m.measuredTurns)}), Tool calls: ${formatNumber(stats.toolCalls)}`,
				);
				console.log(
					`  TTFT avg: ${formatDuration(m.avgTtftMs)}, p50: ${formatDuration(m.p50TtftMs)}, Throughput: ${m.tokensPerSecond !== null ? `${m.tokensPerSecond.toFixed(1)} tok/s` : "-"}`,
				);
				console.log(
					`  Model time: ${formatDuration(m.modelDurationMs)}, Tool time: ${formatDuration(m.toolDurationMs)}`,
				);
			}

			console.log("");
			console.log(style.dim("-".repeat(72)));

			if (items.length === 0) {
				console.log(
					style.yellow(
						`No transcript items available at detail level "${level}".`,
					),
				);
				console.log(
					style.dim(
						`Try passing "--detail agent" or inspect the full list with "${CLI_NAME} sessions".`,
					),
				);
			} else {
				for (const item of items) {
					const ts = item.timestamp
						? style.dim(` (${formatTimestamp(item.timestamp)})`)
						: "";
					if (item.kind === "tool_call") {
						const name = item.name ?? "tool";
						console.log(
							`\n${style.magenta(`[TOOL ${name}]`)}${ts}${item.status ? ` ${style.dim(item.status)}` : ""}`,
						);
						if (item.inputText) {
							console.log(style.dim(item.inputText.trimEnd()));
						}
						continue;
					}
					if (item.kind === "tool_result") {
						const name = item.name ? ` ${item.name}` : "";
						console.log(
							`\n${style.yellow(`[RESULT${name}]`)}${ts}${item.status ? ` ${style.dim(item.status)}` : ""}`,
						);
						if (item.outputText) {
							console.log(style.dim(item.outputText.trimEnd()));
						}
						continue;
					}
					const roleBadge =
						item.role === "user"
							? style.cyan("[USER]")
							: item.role === "assistant"
								? style.green("[ASSISTANT]")
								: style.dim(`[${item.role.toUpperCase()}]`);
					console.log(`\n${roleBadge}${ts}`);
					if (item.text) {
						console.log(item.text.trimEnd());
					}
				}
			}

			if (filtered.omittedByBudget > 0 && maxChars !== undefined) {
				console.log("");
				console.log(
					style.dim(
						`Omitted ${filtered.omittedByBudget} item(s) due to --max-chars ${maxChars}. Narrow with --turns, --tail, or --only.`,
					),
				);
			}

			printWarnings(payload.warnings, style, quiet);
		},
	);
}

export async function runSessionsCommand(
	args: string[],
	requireQuery = false,
): Promise<void> {
	if (!requireQuery && args[0] === "show") {
		await runShowCommand(args.slice(1));
		return;
	}

	const harnesses = allHarnessIds();
	let values: ReturnType<typeof parseArgs>["values"];
	let positionals: string[];
	try {
		({ values, positionals } = parseArgs({
			args,
			allowPositionals: true,
			options: {
				query: { type: "string", short: "q" },
				harness: { type: "string" },
				model: { type: "string", multiple: true },
				project: { type: "string", multiple: true },
				range: { type: "string", short: "r" },
				date: { type: "string" },
				since: { type: "string" },
				until: { type: "string" },
				"include-internal": { type: "boolean" },
				sort: { type: "string" },
				limit: { type: "string" },
				offset: { type: "string" },
				format: { type: "string", short: "f" },
				fresh: { type: "boolean" },
				db: { type: "string" },
				"no-color": { type: "boolean" },
				quiet: { type: "boolean" },
				help: { type: "boolean", short: "h" },
			},
		}));
	} catch (error) {
		throw new CliUsageError(
			error instanceof Error ? error.message : String(error),
			{ hint: `Run "${CLI_NAME} sessions --help" for valid options` },
		);
	}

	if (values.help) {
		printSessionsHelp();
		return;
	}

	const format = (values.format as string | undefined) ?? "table";
	if (format !== "table" && format !== "json") {
		throw new CliUsageError("--format accepts table or json");
	}

	const queryText =
		(values.query as string | undefined) ??
		(positionals.length ? positionals.join(" ") : "");
	if (requireQuery && !queryText.trim()) {
		throw new CliUsageError("Search query is required", {
			hint: `Example: ${CLI_NAME} search "auth AND token"`,
		});
	}

	const window = resolveTimeWindow({
		date: values.date as string | undefined,
		since: values.since as string | undefined,
		until: values.until as string | undefined,
		range: values.range as string | undefined,
	});

	const selectedHarnesses = parseList(
		values.harness as string | undefined,
		harnesses,
		"--harness",
	);
	const selectedModels = parseMultiList(values.model as string[] | undefined);
	const projects = resolveProjectPaths(values.project as string[] | undefined);
	const includeInternal = Boolean(values["include-internal"]);
	const sortList = parseList(
		values.sort as string | undefined,
		SORT_KEYS,
		"--sort",
	);
	if (sortList && sortList.length !== 1) {
		throw new CliUsageError("--sort accepts exactly one value");
	}
	const sortBy: SessionSortKey | undefined = sortList?.[0];
	const limit = parsePositiveInt(values.limit as string | undefined, "--limit");
	const offset =
		parseNonNegativeInt(values.offset as string | undefined, "--offset") ?? 0;
	const noColor = Boolean(values["no-color"]);
	const quiet = Boolean(values.quiet);
	const style = createStyle({ noColor });

	await withCliStore(
		{
			dbPath: values.db as string | undefined,
			fresh: Boolean(values.fresh),
			quiet,
			json: format === "json",
			noColor,
		},
		async (s) => {
			const rangeArg = { from: window.fromMs, until: window.untilMs };
			const allSummaries = s.sessionSummaries(rangeArg);
			const summaryByKey = new Map(
				allSummaries.map((item) => [item.key, item]),
			);

			let ordered: SessionSummary[];
			let snippets: Record<string, string> = {};

			if (queryText.trim()) {
				const searchRes = sessionSearchMatches(queryText, rangeArg);
				snippets = searchRes.snippets;
				ordered = searchRes.keys
					.map((k) => summaryByKey.get(k))
					.filter((item): item is SessionSummary => Boolean(item));
			} else {
				ordered = allSummaries;
			}

			const harnessSet = selectedHarnesses ? new Set(selectedHarnesses) : null;
			const projectSet = projects ? new Set(projects) : null;
			const modelSet = selectedModels
				? new Set(selectedModels.map((m) => m.toLowerCase()))
				: null;

			const filtered = ordered.filter((session) => {
				if (!includeInternal && (session.isSubagent || session.isReview)) {
					return false;
				}
				if (harnessSet && !harnessSet.has(session.harness)) return false;
				if (projectSet && (!session.cwd || !projectSet.has(session.cwd))) {
					return false;
				}
				if (
					modelSet &&
					!session.models.some((m) => modelSet.has(m.toLowerCase()))
				) {
					return false;
				}
				return true;
			});

			if (sortBy) {
				filtered.sort((a, b) => {
					if (sortBy === "cost") {
						return b.totals.costUsd - a.totals.costUsd;
					}
					if (sortBy === "tokens") {
						return totalTokens(b) - totalTokens(a);
					}
					if (sortBy === "requests") {
						return b.totals.requests - a.totals.requests;
					}
					if (sortBy === "title") {
						return a.title.localeCompare(b.title);
					}
					return (
						(b.lastActivityAt ?? b.startedAt ?? 0) -
						(a.lastActivityAt ?? a.startedAt ?? 0)
					);
				});
			}

			const effectiveLimit =
				limit ?? (format === "table" ? 20 : filtered.length);
			const visible = filtered.slice(offset, offset + effectiveLimit);

			if (format === "json") {
				console.log(
					JSON.stringify(
						{
							query: queryText.trim() || null,
							total: filtered.length,
							offset,
							limit: effectiveLimit,
							returned: visible.length,
							hasMore: offset + visible.length < filtered.length,
							sessions: visible.map((session) => ({
								...session,
								...(snippets[session.key]
									? { snippet: snippets[session.key] }
									: {}),
							})),
						},
						null,
						2,
					),
				);
				printWarnings(s.warningList(), style, quiet);
				return;
			}

			if (visible.length === 0) {
				if (filtered.length > 0 && offset >= filtered.length) {
					console.log(
						style.yellow(
							`No sessions at offset ${offset} (${filtered.length} total matching session(s)).`,
						),
					);
					console.log(
						style.dim(
							`Pass a smaller "--offset" (for example "--offset 0 --limit ${effectiveLimit}").`,
						),
					);
				} else {
					console.log(style.yellow("No matching sessions found."));
					console.log(
						style.dim(
							queryText.trim()
								? `Try simplifying your search terms or widening "--range all".`
								: `Try "--range all", "--include-internal", or run "${CLI_NAME} doctor".`,
						),
					);
				}
				printWarnings(s.warningList(), style, quiet);
				return;
			}

			const rows = visible.map((session) => ({
				id: shortKey(session.key),
				title: session.title,
				harness: getHarnessLabel(session.harness),
				project: shortenHome(session.cwd),
				tokens: formatTokens(totalTokens(session)),
				cost: formatCost(
					session.totals.costUsd,
					session.totals.estimatedRequests > 0 ||
						session.totals.unpricedRequests > 0,
					session.totals.unpricedRequests === session.totals.requests &&
						session.totals.requests > 0,
				),
				updated: formatRelativeTime(
					session.lastActivityAt ?? session.startedAt,
				),
			}));

			console.log(
				renderTable({
					columns: [
						{ key: "id", header: "Session", minWidth: 14, maxWidth: 24 },
						{
							key: "title",
							header: "Title",
							minWidth: 16,
							maxWidth: 38,
							shrinkPriority: 3,
						},
						{ key: "harness", header: "Harness", minWidth: 8, maxWidth: 14 },
						{
							key: "project",
							header: "Project",
							minWidth: 12,
							maxWidth: 26,
							shrinkPriority: 2,
						},
						{ key: "tokens", header: "Tokens", align: "right" },
						{ key: "cost", header: "Cost", align: "right" },
						{ key: "updated", header: "Updated", align: "right" },
					],
					rows,
					style,
				}),
			);

			if (queryText.trim()) {
				const matchedSnippets = visible
					.map((sess) => ({
						key: shortKey(sess.key),
						snippet: snippets[sess.key],
					}))
					.filter((entry) => Boolean(entry.snippet));
				if (matchedSnippets.length > 0) {
					console.log("");
					console.log(style.dim("Matched snippets:"));
					for (const entry of matchedSnippets.slice(0, 8)) {
						console.log(
							`  ${style.cyan(entry.key)}  ${style.dim(entry.snippet ?? "")}`,
						);
					}
				}
			}

			console.log("");
			const startIdx = offset + 1;
			const endIdx = offset + visible.length;
			const hiddenNote =
				endIdx < filtered.length
					? `Showing ${startIdx}-${endIdx} of ${filtered.length} sessions (next page: --offset ${endIdx} --limit ${effectiveLimit}). `
					: offset > 0
						? `Showing ${startIdx}-${endIdx} of ${filtered.length} sessions. `
						: `Total: ${filtered.length} session(s). `;
			console.log(
				style.dim(
					`${hiddenNote}Inspect a session with "${CLI_NAME} show <session-id>".`,
				),
			);
			printWarnings(s.warningList(), style, quiet);
		},
	);
}
