import type {
	HarnessName,
	ToolOperation,
	ToolTodoItem,
	ToolVerb,
} from "../../shared/types";
import type { ToolCategory } from "../transcripts/shared";
import { objectOrEmpty, textOrNull } from "../util";
import { extractAgentMessage, isAgentMessageToolName } from "./agent-message";
import { embeddedJsOperations } from "./code-mode";
import {
	cleanCommandOutputPreview,
	cleanFileReadResult,
	cleanResultOutputPreview,
	cleanSearchMatchSummary,
	formatLineMeta,
	formatLineRange,
	inferLanguageFromPath,
	parseLineBoundsFromArgs,
	parseSearchMatches,
	shortenDisplayPath,
	singleLinePreview,
	stripLineNumbers,
	truncatePreview,
} from "./content-clean";
import {
	buildEditDiff,
	countTextLines,
	patchOperations,
	synthesizeUnifiedDiff,
} from "./diff-parse";
import {
	extractErrorBadge,
	extractExitCode,
	extractSubagentResultNickname,
	extractSubagentSessionId,
	firstStringFromArray,
	numField,
	optionalStrField,
	type PairedTool,
	pairToolItems,
	parseInput,
	strField,
	type ToolCallLike,
	type ToolResultLike,
	unwrapToolOutput,
} from "./pairing";
import {
	analyzeShellCommand,
	commandString,
	resolveCommandTarget,
	splitShellStatements,
} from "./shell-parse";

export {
	extractAgentMessage,
	extractErrorBadge,
	isAgentMessageToolName,
	type PairedTool,
	pairToolItems,
	shortenDisplayPath,
	singleLinePreview,
	type ToolCallLike,
	type ToolResultLike,
	unwrapToolOutput,
};

export interface ToolNormalizeContext {
	harness?: HarnessName;
	cwd?: string | null;
	depth?: number;
}

export function verbForTool(
	name: string,
	category?: ToolCategory | null,
): ToolVerb {
	const lower = name.toLowerCase();
	if (
		/^(?:activate_|use_|load_)?skills?$|^skill_manage$|_skills?$/u.test(lower)
	) {
		return "skill";
	}
	if (/^(?:launch|read|write|kill)-process$/u.test(lower)) {
		return "command";
	}
	if (
		/search[_-]?web|websearch|web[_-]?search|google_web_search/u.test(lower)
	) {
		return "webSearch";
	}
	if (
		/read_url|read_web_page|webfetch|web[_-]?fetch|fetch[_-]?url|fetch_webpage|web_extract|net_fetch|^fetch$/u.test(
			lower,
		)
	) {
		return "fetchUrl";
	}
	if (/open_page|^browser$/u.test(lower)) return "openPage";
	if (
		/grep|search_content|ripgrep|codesearch|find_in_page|codebase[_-]retrieval|^finder$|search/u.test(
			lower,
		)
	) {
		return "search";
	}
	if (/find_by_name|glob|find_file|find_path|^find$/u.test(lower)) {
		return "find";
	}
	if (
		/list_dir|list_directory|read_directory|list_files|^tree$|^ls$|^list$/u.test(
			lower,
		)
	) {
		return "list";
	}
	if (
		/view_file|read_files?|read_image|^read$|view_code|view_outline|view_image|fs_read|file_read|read_?file|read_many_files|read_?media_?file|get_file_contents|^view$|^open$/u.test(
			lower,
		)
	) {
		return "read";
	}
	if (
		/replace_file|multi_replace|replace_in_file|^replace$|str_?replace|str-replace-editor|change_file|search_replace|multiedit|edit|apply_patch|patch|delete_path|fs_remove|remove-files/u.test(
			lower,
		)
	) {
		return "edit";
	}
	if (
		/write_to_file|write_?file|^write$|create_file|fs_write|file_write|^create$|create_new_file|^save$|save-file|^append$|create_directory/u.test(
			lower,
		)
	) {
		return "write";
	}
	if (
		/run_commands?|exec_command|shell_command|execute_command|execute_bash|executecommand|run_terminal_command|bash|powershell|shell|terminal|write_stdin|command_status|send_command_input|job_|code_execution|execute_code|^python$|^ipython$|^run_code$|^execute$|^exec$|^wait$|^sleep$|^js$|background_/u.test(
			lower,
		)
	) {
		return "command";
	}
	if (
		isAgentMessageToolName(name) ||
		/subagent|delegate_task|spawn_agent|invoke_agent|sessions_spawn|agent_report|workflow_run|send_input|close_agent|resume_agent|wait_agent|list_agents|interrupt_agent|followup_task|send_message|new_task|^swarm$|^agent$|^task$|agent_output/u.test(
			lower,
		)
	) {
		return "subagent";
	}
	if (
		/todo_write|todowrite|todoread|write_todos|settodolist|^todo$|^task_(?:create|update|list)$/u.test(
			lower,
		)
	) {
		return "todo";
	}
	if (
		/ask_user_question|ask_question|ask_followup_question|request_user_input|^ask_user$|^followup$|^question$/u.test(
			lower,
		)
	) {
		return "question";
	}
	if (
		/update_plan|plan_mode|proposed_plan|create_goal|update_goal|get_goal/u.test(
			lower,
		)
	) {
		return "plan";
	}
	if (
		/mcp_tool|call_mcp|mcp__|mcp_resource|list_resources|read_resource/u.test(
			lower,
		)
	) {
		return "mcp";
	}
	if (category === "command") return "command";
	if (category === "read") return "read";
	if (category === "write") return "edit";
	return "other";
}

function normalizeWebSearch(
	rawName: string,
	obj: Record<string, unknown> | null,
	rawText: string | null,
	errorBadge?: string,
	result?: ToolResultLike,
): ToolOperation {
	if (Array.isArray(obj?.open) && obj.open.length > 0) {
		const first = objectOrEmpty(obj.open[0]);
		const target =
			textOrNull(first.url) ??
			textOrNull(first.ref_id) ??
			textOrNull(first.id) ??
			"";
		const outputPreview = cleanResultOutputPreview(result);
		return {
			verb: "openPage",
			rawName,
			target: singleLinePreview(target, 140),
			fullTarget: target || undefined,
			meta: obj.open.length > 1 ? `+${obj.open.length - 1}` : undefined,
			errorBadge,
			detailKind: "web",
			...(outputPreview ? { outputPreview } : {}),
		};
	}

	if (Array.isArray(obj?.find) && obj.find.length > 0) {
		const first = objectOrEmpty(obj.find[0]);
		const pattern =
			textOrNull(first.pattern) ??
			textOrNull(first.q) ??
			textOrNull(first.query) ??
			"";
		const refId = textOrNull(first.ref_id) ?? undefined;
		const target = pattern || refId || "";
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "search",
			rawName,
			target: singleLinePreview(target, 120),
			fullTarget: target || undefined,
			meta:
				pattern && refId
					? singleLinePreview(refId, 48)
					: obj.find.length > 1
						? `+${obj.find.length - 1}`
						: undefined,
			errorBadge,
			detailKind: "search",
			...(pattern ? { query: pattern } : {}),
			...(refId ? { scope: refId } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const searchItems = Array.isArray(obj?.search_query)
		? obj.search_query
		: Array.isArray(obj?.image_query)
			? obj.image_query
			: null;
	if (searchItems && searchItems.length > 0) {
		const first = objectOrEmpty(searchItems[0]);
		const q = textOrNull(first.q) ?? textOrNull(first.query) ?? "";
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "webSearch",
			rawName,
			target: q ? singleLinePreview(q, 120) : "",
			fullTarget: q || undefined,
			meta: searchItems.length > 1 ? `+${searchItems.length - 1}` : undefined,
			errorBadge,
			detailKind: "search",
			...(q ? { query: q } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const action = obj?.action ? objectOrEmpty(obj.action) : null;
	const actionType = action ? textOrNull(action.type) : null;
	if (actionType === "open_page") {
		const url = textOrNull(action?.url) ?? "";
		const outputPreview = cleanResultOutputPreview(result);
		return {
			verb: "openPage",
			rawName,
			target: singleLinePreview(url, 140),
			fullTarget: url || undefined,
			errorBadge,
			detailKind: "web",
			...(outputPreview ? { outputPreview } : {}),
		};
	}
	if (actionType === "find_in_page") {
		const pattern = textOrNull(action?.pattern) ?? "";
		const url = textOrNull(action?.url) ?? undefined;
		const matchSummary = cleanSearchMatchSummary(result);
		return {
			verb: "search",
			rawName,
			target: singleLinePreview(pattern, 120),
			fullTarget: url ?? (pattern || undefined),
			meta: url ? singleLinePreview(url, 48) : undefined,
			errorBadge,
			detailKind: "search",
			...(pattern ? { query: pattern } : {}),
			...(url ? { scope: url } : {}),
			...(matchSummary ? { matchSummary } : {}),
		};
	}

	const actionQueries = firstStringFromArray(action?.queries);
	const rootQueries = firstStringFromArray(obj?.queries);
	const query =
		textOrNull(action?.query) ??
		actionQueries.first ??
		strField(obj, rawText, ["query", "Query", "q"]) ??
		rootQueries.first ??
		"";
	const extra = actionQueries.first
		? actionQueries.extraCount
		: rootQueries.extraCount;
	const matchSummary = cleanSearchMatchSummary(result);
	return {
		verb: "webSearch",
		rawName,
		target: query ? singleLinePreview(query, 120) : "",
		fullTarget: query || undefined,
		meta: extra > 0 ? `+${extra}` : undefined,
		errorBadge,
		detailKind: "search",
		...(query ? { query } : {}),
		...(matchSummary ? { matchSummary } : {}),
	};
}

function normalizeTodoStatus(raw: string): ToolTodoItem["status"] {
	const lower = raw.toLowerCase();
	if (lower === "completed" || lower === "done") return "completed";
	if (
		lower === "in_progress" ||
		lower === "in-progress" ||
		lower === "active"
	) {
		return "in_progress";
	}
	if (lower === "cancelled" || lower === "canceled") return "cancelled";
	return "pending";
}

function summarizeTodos(
	obj: Record<string, unknown> | null,
	rawText: string | null,
	rawName: string,
	errorBadge?: string,
): ToolOperation {
	const rawItems = Array.isArray(obj?.todos)
		? obj.todos
		: Array.isArray(obj?.plan)
			? obj.plan
			: [];
	let completed = 0;
	let firstLabel = "";
	const todos: ToolTodoItem[] = [];

	for (const entry of rawItems) {
		const rec = objectOrEmpty(entry);
		const rawStatus = textOrNull(rec.status) ?? "pending";
		const status = normalizeTodoStatus(rawStatus);
		if (status === "completed") completed += 1;
		const content =
			textOrNull(rec.content) ??
			textOrNull(rec.step) ??
			textOrNull(rec.title) ??
			"";
		if (!firstLabel && content) {
			firstLabel = content;
		}
		if (content) {
			const id = textOrNull(rec.id) ?? undefined;
			const priority = textOrNull(rec.priority) ?? undefined;
			todos.push({
				...(id ? { id } : {}),
				content,
				status,
				...(priority ? { priority } : {}),
			});
		}
	}

	const countMeta =
		rawItems.length > 0 ? `${completed}/${rawItems.length}` : undefined;
	const markdownPlan =
		typeof obj?.plan === "string"
			? singleLinePreview(obj.plan.replace(/^#+\s*/gmu, ""), 100)
			: "";
	const goalParts = [
		strField(obj, rawText, ["action"]),
		strField(obj, rawText, ["goal_id", "goalId"]),
	].filter(Boolean);
	const goalLabel =
		strField(obj, rawText, ["objective", "title", "toolSummary"]) ??
		(goalParts.length > 0 ? goalParts.join(" ") : null);
	const target = firstLabel
		? singleLinePreview(firstLabel, 100)
		: (textOrNull(obj?.explanation) ??
			(markdownPlan ||
				(goalLabel ? singleLinePreview(goalLabel, 120) : rawName)));
	return {
		verb: verbForTool(rawName),
		rawName,
		target,
		meta: countMeta,
		errorBadge,
		detailKind: "todo",
		...(todos.length > 0 ? { todos } : {}),
	};
}

function resolveDynamicVerb(
	rawName: string,
	category: ToolCategory | null | undefined,
	obj: Record<string, unknown> | null,
): ToolVerb {
	const lower = rawName.toLowerCase();
	if (
		lower === "str_replace_editor" ||
		lower === "str-replace-editor" ||
		lower === "text_editor"
	) {
		if (obj?.command === "view") return "read";
		if (obj?.command === "create" || obj?.command === "write") return "write";
		return "edit";
	}
	if (lower === "editor") {
		const action = textOrNull(obj?.action)?.toLowerCase();
		if (action === "view" || action === "read") return "read";
		if (action === "create" || action === "write") return "write";
		return "edit";
	}
	return verbForTool(rawName, category);
}

function buildCommandOperation(
	rawName: string,
	stmt: string,
	baseCwd: string | undefined,
	exitCode: number | undefined,
	outputPreview: string | undefined,
	result: ToolResultLike | undefined,
	errorBadge: string | undefined,
	meta: string | undefined,
	includeOutputs: boolean,
): ToolOperation {
	const semantics = analyzeShellCommand(stmt);
	const cwd = baseCwd ?? semantics.cwd;
	const matches =
		includeOutputs && semantics.commandKind === "search"
			? parseSearchMatches(result)
			: undefined;

	let contentPreview: string | undefined;
	if (includeOutputs && semantics.commandKind === "read" && outputPreview) {
		const stripped = stripLineNumbers(outputPreview);
		if (stripped.text.trim()) {
			contentPreview = truncatePreview(stripped.text.trim(), 2000);
		}
		if (stripped.startLine !== undefined && semantics.startLine === undefined) {
			semantics.startLine = stripped.startLine;
			semantics.endLine ??= stripped.endLine;
			semantics.lineRange ??=
				semantics.endLine !== undefined
					? `L${semantics.startLine}-${semantics.endLine}`
					: `L${semantics.startLine}`;
		}
	}

	return {
		verb: "command",
		rawName,
		target: singleLinePreview(stmt, 140),
		fullTarget: stmt,
		meta,
		errorBadge,
		detailKind: "command",
		command: stmt,
		commandKind: semantics.commandKind,
		...(cwd ? { cwd } : {}),
		...(exitCode !== undefined ? { exitCode } : {}),
		...(includeOutputs && outputPreview ? { outputPreview } : {}),
		...(semantics.filePath ? { filePath: semantics.filePath } : {}),
		...(semantics.lineRange ? { lineRange: semantics.lineRange } : {}),
		...(semantics.startLine !== undefined
			? { startLine: semantics.startLine }
			: {}),
		...(semantics.endLine !== undefined ? { endLine: semantics.endLine } : {}),
		...(semantics.language ? { language: semantics.language } : {}),
		...(semantics.query ? { query: semantics.query } : {}),
		...(semantics.scope ? { scope: semantics.scope } : {}),
		...(matches ? { matches } : {}),
		...(contentPreview ? { contentPreview } : {}),
	};
}

export function normalizeToolOperations(
	call: ToolCallLike,
	result?: ToolResultLike,
	contextOrDepth: number | ToolNormalizeContext = 0,
): ToolOperation[] {
	const context: ToolNormalizeContext =
		typeof contextOrDepth === "number"
			? { depth: contextOrDepth }
			: contextOrDepth;
	const depth = context.depth ?? 0;

	const rawName = call.name?.trim() || "tool";
	const { obj, rawText } = parseInput(call.input);
	const errorBadge = extractErrorBadge(
		result?.status ?? call.status,
		result?.output,
		result?.text,
	);

	// Codex `apply_patch`, DSH `apply_patch`, or OpenCode `patchText`
	const patchSource =
		textOrNull(obj?.patchText) ??
		(rawName === "apply_patch" ? (textOrNull(obj?.input) ?? rawText) : null);
	if (patchSource) {
		const patched = patchOperations(patchSource, rawName, errorBadge);
		if (patched.length > 0) return patched.slice(0, 30);
	}

	// Codex JS code-mode `exec` / `js` & OpenCode `execute` / `run_code`
	const execScript =
		textOrNull(obj?.code) ?? textOrNull(obj?.script) ?? rawText;
	if (
		depth < 2 &&
		(rawName === "exec" ||
			rawName === "execute" ||
			rawName === "run_code" ||
			rawName === "js") &&
		execScript
	) {
		const embedded = embeddedJsOperations(
			execScript,
			(nestedCall, nestedResult, nestedDepth) =>
				normalizeToolOperations(nestedCall, nestedResult, {
					...context,
					depth: nestedDepth ?? depth + 1,
				}),
			errorBadge,
			depth,
		);
		if (embedded.length > 0) return embedded;
	}

	if (rawName === "web__run" || rawName === "web_run") {
		return [normalizeWebSearch(rawName, obj, rawText, errorBadge, result)];
	}

	// Multi-tool batching (`multi_tool_use.parallel` / `parallel`)
	if (
		depth < 2 &&
		(rawName === "multi_tool_use.parallel" || rawName === "parallel") &&
		Array.isArray(obj?.tool_uses)
	) {
		const ops: ToolOperation[] = [];
		for (const use of obj.tool_uses.slice(0, 30)) {
			const rec = objectOrEmpty(use);
			const recipient = textOrNull(rec.recipient_name) ?? "tool";
			const cleanName = recipient.replace(/^(?:functions|tools)\./u, "");
			const normalized = normalizeToolOperations(
				{ name: cleanName, input: rec.parameters },
				undefined,
				{ ...context, depth: depth + 1 },
			).map((op) => (errorBadge ? { ...op, errorBadge } : op));
			ops.push(...normalized);
		}
		if (ops.length > 0) return ops.slice(0, 30);
	}

	// Cline SDK batch `read_files`
	const lowerName = rawName.toLowerCase();
	if (
		depth < 2 &&
		lowerName === "read_files" &&
		(Array.isArray(obj?.files) || Array.isArray(obj?.paths))
	) {
		const entries: unknown[] = Array.isArray(obj.files)
			? obj.files
			: Array.isArray(obj.paths)
				? obj.paths
				: [];
		const ops: ToolOperation[] = [];
		for (const item of entries.slice(0, 30)) {
			const rec =
				typeof item === "string" ? { path: item } : objectOrEmpty(item);
			const normalized = normalizeToolOperations(
				{ name: "read_file", input: rec },
				entries.length === 1 ? result : undefined,
				{ ...context, depth: depth + 1 },
			).map((op) => (errorBadge ? { ...op, errorBadge } : op));
			ops.push(...normalized);
		}
		if (ops.length > 0) return ops;
	}

	// Cline SDK batch `run_commands`
	if (
		depth < 2 &&
		lowerName === "run_commands" &&
		Array.isArray(obj?.commands)
	) {
		const ops: ToolOperation[] = [];
		for (const item of obj.commands.slice(0, 30)) {
			const rec =
				typeof item === "string" ? { command: item } : objectOrEmpty(item);
			const normalized = normalizeToolOperations(
				{ name: "run_command", input: rec },
				obj.commands.length === 1 ? result : undefined,
				{ ...context, depth: depth + 1 },
			).map((op) => (errorBadge ? { ...op, errorBadge } : op));
			ops.push(...normalized);
		}
		if (ops.length > 0) return ops;
	}

	const verb = resolveDynamicVerb(rawName, call.category, obj);
	const multiPaths = firstStringFromArray(obj?.paths);
	const pathVal =
		strField(obj, rawText, [
			"AbsolutePath",
			"absolute_path",
			"TargetFile",
			"target_file",
			"filePath",
			"file_path",
			"Path",
			"path",
			"file",
			"DirectoryPath",
			"dir_path",
			"directory",
			"dir",
			"SearchDirectory",
			"SearchPath",
			"File",
		]) ?? multiPaths.first;

	if (
		verb === "read" ||
		verb === "edit" ||
		verb === "write" ||
		verb === "list"
	) {
		const target = pathVal ? shortenDisplayPath(pathVal) : "";
		const filePath = target || undefined;
		const language = inferLanguageFromPath(pathVal ?? target);
		const multiMeta =
			multiPaths.extraCount > 0 ? `+${multiPaths.extraCount}` : undefined;
		const lineMeta = verb === "read" ? formatLineMeta(obj, rawText) : undefined;
		const meta =
			verb === "read"
				? (lineMeta ?? strField(obj, rawText, ["ItemPath"]) ?? multiMeta)
				: multiMeta;

		if (verb === "read") {
			const argBounds = parseLineBoundsFromArgs(obj, rawText);
			const cleanedRead = cleanFileReadResult(
				result,
				errorBadge,
				argBounds.startLine,
				argBounds.endLine,
			);
			const lineRange =
				formatLineRange(obj, rawText, lineMeta) ?? cleanedRead.lineRange;
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_read",
					...(filePath ? { filePath } : {}),
					...(lineRange ? { lineRange } : {}),
					...(cleanedRead.startLine !== undefined
						? { startLine: cleanedRead.startLine }
						: {}),
					...(cleanedRead.endLine !== undefined
						? { endLine: cleanedRead.endLine }
						: {}),
					...(language ? { language } : {}),
					...(cleanedRead.contentPreview
						? { contentPreview: cleanedRead.contentPreview }
						: {}),
				},
			];
		}

		if (verb === "write") {
			const written = optionalStrField(obj, rawText, [
				"CodeContent",
				"Content",
				"content",
				"file_text",
				"text",
				"code",
			]);
			const unifiedDiff =
				written !== undefined
					? synthesizeUnifiedDiff(filePath ?? "file", "", written)
					: undefined;
			const diff =
				written !== undefined
					? {
							added: countTextLines(written),
							removed: 0,
							...(unifiedDiff ? { unifiedDiff } : {}),
						}
					: undefined;
			const contentPreview = written?.trim()
				? truncatePreview(written, 2000)
				: undefined;
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_write",
					...(filePath ? { filePath } : {}),
					...(language ? { language } : {}),
					...(diff ? { diff } : {}),
					...(contentPreview ? { contentPreview } : {}),
				},
			];
		}

		if (verb === "edit") {
			const argBounds = parseLineBoundsFromArgs(obj, rawText);
			const lineRange = formatLineRange(
				obj,
				rawText,
				formatLineMeta(obj, rawText),
			);
			const diff = buildEditDiff(obj, rawText, filePath);
			return [
				{
					verb,
					rawName,
					target,
					fullTarget: pathVal ?? undefined,
					meta,
					errorBadge,
					detailKind: "file_edit",
					...(filePath ? { filePath } : {}),
					...(lineRange ? { lineRange } : {}),
					...(argBounds.startLine !== undefined
						? { startLine: argBounds.startLine }
						: {}),
					...(argBounds.endLine !== undefined
						? { endLine: argBounds.endLine }
						: {}),
					...(language ? { language } : {}),
					...(diff ? { diff } : {}),
				},
			];
		}

		// verb === "list"
		const query = strField(obj, rawText, ["Pattern", "pattern", "glob"]);
		const matchSummary = cleanSearchMatchSummary(result);
		return [
			{
				verb,
				rawName,
				target,
				fullTarget: pathVal ?? undefined,
				meta,
				errorBadge,
				detailKind: "search",
				...(query ? { query } : {}),
				...(filePath ? { scope: filePath } : {}),
				...(matchSummary ? { matchSummary } : {}),
			},
		];
	}

	if (verb === "search" || verb === "find") {
		const queriesArr = firstStringFromArray(obj?.queries);
		const query =
			strField(obj, rawText, [
				"Query",
				"query",
				"Pattern",
				"pattern",
				"glob",
				"regex",
				"file_pattern",
				"information_request",
			]) ?? queriesArr.first;
		const inPath = pathVal ? shortenDisplayPath(pathVal) : undefined;
		const includeScope =
			firstStringFromArray(obj?.Includes).first ??
			strField(obj, rawText, ["include", "file_pattern"]);
		const scope = inPath ?? includeScope ?? undefined;
		const extra =
			queriesArr.extraCount > 0 ? `+${queriesArr.extraCount}` : undefined;
		const matchSummary = cleanSearchMatchSummary(result);
		const matches = verb === "search" ? parseSearchMatches(result) : undefined;
		return [
			{
				verb,
				rawName,
				target: query ? singleLinePreview(query, 120) : (inPath ?? ""),
				fullTarget: pathVal ?? query ?? undefined,
				meta: (query && inPath ? inPath : undefined) ?? extra,
				errorBadge,
				detailKind: "search",
				...(query ? { query } : {}),
				...(scope ? { scope } : {}),
				...(matchSummary ? { matchSummary } : {}),
				...(matches ? { matches } : {}),
			},
		];
	}

	if (verb === "command") {
		const cwdRaw =
			strField(obj, rawText, [
				"Cwd",
				"cwd",
				"workdir",
				"WorkDir",
				"working_directory",
				"workingDirectory",
			]) ??
			context.cwd ??
			null;
		const cwd = cwdRaw ? shortenDisplayPath(cwdRaw) : undefined;
		const exitCode = extractExitCode(result?.output, result?.text);
		const outputPreview = cleanCommandOutputPreview(result);

		const cmd = commandString(obj, rawText);
		if (cmd) {
			const statements = splitShellStatements(cmd);
			if (statements.length > 1) {
				const summary = strField(obj, rawText, [
					"toolSummary",
					"completion_summary",
					"description",
					"title",
					"Action",
				]);
				const meta = summary && summary.length <= 48 ? summary : undefined;
				return statements.map((stmt, index) =>
					buildCommandOperation(
						rawName,
						stmt,
						cwd,
						exitCode,
						outputPreview,
						result,
						errorBadge,
						index === 0 ? meta : undefined,
						index === 0,
					),
				);
			}
			const summary = strField(obj, rawText, [
				"toolSummary",
				"completion_summary",
				"description",
				"title",
				"Action",
			]);
			const meta = summary && summary.length <= 48 ? summary : undefined;
			return [
				buildCommandOperation(
					rawName,
					cmd,
					cwd,
					exitCode,
					outputPreview,
					result,
					errorBadge,
					meta,
					true,
				),
			];
		}

		const resolved = resolveCommandTarget(rawName, obj, rawText);
		const resolvedCmd = resolved.fullTarget ?? resolved.target;
		const semantics = analyzeShellCommand(resolvedCmd);
		return [
			{
				verb,
				rawName,
				target: resolved.target,
				fullTarget: resolved.fullTarget,
				meta: resolved.meta,
				errorBadge,
				detailKind: "command",
				commandKind: semantics.commandKind,
				...(resolvedCmd ? { command: resolvedCmd } : {}),
				...((cwd ?? semantics.cwd) ? { cwd: cwd ?? semantics.cwd } : {}),
				...(exitCode !== undefined ? { exitCode } : {}),
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "webSearch" || rawName === "web_search_call") {
		return [normalizeWebSearch(rawName, obj, rawText, errorBadge, result)];
	}

	if (verb === "fetchUrl" || verb === "openPage") {
		const url = strField(obj, rawText, ["Url", "url"]);
		const outputPreview = cleanResultOutputPreview(result);
		return [
			{
				verb,
				rawName,
				target: url ? singleLinePreview(url, 140) : "",
				fullTarget: url ?? undefined,
				errorBadge,
				detailKind: "web",
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "skill") {
		const skillName =
			strField(obj, rawText, ["name", "id", "skill", "toolSummary"]) ?? rawName;
		const args = strField(obj, rawText, ["arguments"]);
		return [
			{
				verb,
				rawName,
				target: singleLinePreview(skillName, 120),
				meta: args ? singleLinePreview(args, 48) : undefined,
				errorBadge,
				detailKind: "other",
			},
		];
	}

	if (verb === "subagent") {
		const agentMsg = extractAgentMessage(call);
		const isDirectMessage = agentMsg?.kind === "message";
		const subagents = Array.isArray(obj?.Subagents)
			? objectOrEmpty(obj.Subagents[0])
			: null;
		const isSwarm = rawName.toLowerCase() === "swarm";
		const swarmAction = isSwarm ? strField(obj, rawText, ["action"]) : null;
		const candidate =
			(subagents
				? (textOrNull(subagents.Role) ?? textOrNull(subagents.TypeName))
				: null) ??
			strField(obj, rawText, [
				"task_name",
				"target",
				"toolSummary",
				"description",
				"Role",
				"role",
				"subagent_type",
				"agent_type",
				"TypeName",
				"title",
				"name",
				"Recipient",
				"agent_id",
				"id",
			]);
		const fallbackMsg =
			(subagents ? textOrNull(subagents.Prompt) : null) ??
			strField(obj, rawText, [
				"brief",
				"message",
				"Message",
				"Prompt",
				"prompt",
				"instruction",
				"Action",
			]);
		const usableMsg =
			fallbackMsg && !/^gAAAAA[A-Za-z0-9_-]{20,}$/u.test(fallbackMsg)
				? fallbackMsg
				: null;
		const desc = candidate ?? usableMsg;

		const sessionId = extractSubagentSessionId(obj, rawText, result);
		const role =
			(subagents ? textOrNull(subagents.Role) : null) ??
			strField(obj, rawText, ["Role", "role", "task_name", "name"]) ??
			undefined;
		const type = isSwarm
			? swarmAction
				? `swarm:${swarmAction}`
				: "swarm"
			: ((subagents ? textOrNull(subagents.TypeName) : null) ??
				strField(obj, rawText, [
					"TypeName",
					"subagent_type",
					"agent_type",
					"type",
				]) ??
				undefined);
		const title =
			strField(obj, rawText, [
				"title",
				"description",
				"toolSummary",
				"task_name",
			]) ??
			extractSubagentResultNickname(result) ??
			undefined;
		const prompt = usableMsg ? truncatePreview(usableMsg, 400) : undefined;
		const subagent = {
			...(sessionId ? { sessionId } : {}),
			...(role ? { role } : {}),
			...(type ? { type } : {}),
			...(title ? { title } : {}),
			...(prompt ? { prompt } : {}),
			...(agentMsg
				? {
						...(isDirectMessage ? { isMessage: true } : {}),
						message: truncatePreview(agentMsg.body, 16_000),
						...(isDirectMessage && agentMsg.recipient
							? { recipient: agentMsg.recipient }
							: {}),
					}
				: {}),
		};
		const target = isDirectMessage
			? agentMsg.recipient
				? singleLinePreview(agentMsg.recipient, 120)
				: singleLinePreview(agentMsg.summary ?? agentMsg.body, 120)
			: desc
				? singleLinePreview(desc, 120)
				: rawName;
		const meta =
			isDirectMessage && agentMsg.recipient
				? singleLinePreview(agentMsg.summary ?? agentMsg.body, 80)
				: undefined;
		return [
			{
				verb,
				rawName,
				target,
				...(meta ? { meta } : {}),
				errorBadge,
				detailKind: "subagent",
				...(Object.keys(subagent).length > 0 ? { subagent } : {}),
			},
		];
	}

	if (verb === "mcp") {
		const server = strField(obj, rawText, ["ServerName", "server"]);
		const tool = strField(obj, rawText, ["ToolName", "tool"]);
		const combined = [server, tool].filter(Boolean).join(" / ");
		const mcpName = rawName.startsWith("mcp__")
			? rawName.slice(5).split("__").filter(Boolean).join(" / ")
			: "";
		const summary = strField(obj, rawText, [
			"toolSummary",
			"uri",
			"query",
			"libraryId",
			"libraryName",
			"path",
			"url",
		]);
		const target = combined || mcpName || summary || rawName;
		const meta =
			(combined || mcpName) && summary && summary !== target
				? singleLinePreview(summary, 60)
				: undefined;
		const outputPreview = cleanResultOutputPreview(result);
		return [
			{
				verb,
				rawName,
				target,
				meta,
				errorBadge,
				detailKind: "mcp",
				...(outputPreview ? { outputPreview } : {}),
			},
		];
	}

	if (verb === "todo" || verb === "plan") {
		return [summarizeTodos(obj, rawText, rawName, errorBadge)];
	}

	if (verb === "question") {
		const firstQ = Array.isArray(obj?.questions)
			? objectOrEmpty(obj.questions[0])
			: null;
		const questionText =
			(firstQ
				? (textOrNull(firstQ.header) ??
					textOrNull(firstQ.question) ??
					textOrNull(firstQ.title) ??
					textOrNull(firstQ.label))
				: null) ??
			strField(obj, rawText, [
				"question",
				"title",
				"Prompt",
				"prompt",
				"toolSummary",
			]);
		return [
			{
				verb,
				rawName,
				target: questionText ? singleLinePreview(questionText, 120) : "",
				errorBadge,
				detailKind: "other",
			},
		];
	}

	if (rawName === "present" && Array.isArray(obj?.files)) {
		const first = objectOrEmpty(obj.files[0]);
		const filePath = textOrNull(first.path) ?? textOrNull(first.file);
		if (filePath) {
			return [
				{
					verb,
					rawName,
					target: shortenDisplayPath(filePath),
					fullTarget: filePath,
					meta: obj.files.length > 1 ? `+${obj.files.length - 1}` : undefined,
					errorBadge,
					detailKind: "other",
				},
			];
		}
	}

	if (rawName === "cordis_inspect_query") {
		const parts = [
			textOrNull(obj?.platform),
			textOrNull(obj?.provider),
			textOrNull(obj?.method),
		].filter(Boolean);
		if (parts.length > 0) {
			return [
				{
					verb,
					rawName,
					target: parts.join(" / "),
					errorBadge,
					detailKind: "other",
				},
			];
		}
	}

	const durationSec = numField(obj, rawText, ["DurationSeconds"]);
	const fallback =
		strField(obj, rawText, [
			"toolSummary",
			"completion_summary",
			"description",
			"title",
			"subject",
			"objective",
			"instruction",
			"text",
			"Prompt",
			"CronExpression",
			"Action",
			"action",
			"query",
			"path",
			"url",
			"uri",
			"tool",
			"name",
			"id",
		]) ??
		(durationSec !== null ? `${durationSec}s` : null) ??
		(rawText && !rawText.trimStart().startsWith("{")
			? singleLinePreview(rawText, 120)
			: "");

	return [
		{
			verb,
			rawName,
			target: fallback,
			errorBadge,
			detailKind: "other",
		},
	];
}
