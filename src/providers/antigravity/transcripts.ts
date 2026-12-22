import { existsSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import { openSafeReadonlyDatabase } from "../../platform/sqlite";
import {
	decodeFileUriToPath,
	formatSegmentsMarkdown,
	normalizeMessageSegments,
} from "../../transcripts/quotes";
import {
	addItem,
	categoryForTool,
	cleanUserMessageWithQuotes,
	inferFinalMessages,
	newSession,
} from "../../transcripts/shared";
import type {
	MessageQuoteKind,
	MessageSegment,
	TranscriptReadResult,
	TranscriptSession,
} from "../../types";
import { textOrNull, walkFiles } from "../../util";
import { decodeProto, protoSub, protoText } from "../shared/proto";
import {
	existingAntigravityRoots,
	getAntigravityDbFiles,
	loadSummaries,
	loadT3AntigravityMeta,
	readAntigravityBlobMeta,
	readAntigravitySidecarCwd,
	readAntigravityStepTimestamp,
	readAntigravityStepTiming,
	resolveAntigravitySubagentMeta,
} from "./discovery";

interface AntigravityToolOutcome {
	output: string | null;
	status: string;
}

function extractAntigravityToolOutcome(
	stepType: number,
	stepStatus: number,
	payload: ReturnType<typeof decodeProto>,
): AntigravityToolOutcome {
	let output: string | null = null;
	if (stepType === 132) {
		const f156 = protoSub(payload.find((f) => f.field === 156));
		const f2 = protoSub(f156.find((f) => f.field === 2));
		output = protoText(f2.find((f) => f.field === 1));
	} else if (stepType === 21) {
		const f28 = protoSub(payload.find((f) => f.field === 28));
		const f21 = protoSub(f28.find((f) => f.field === 21));
		output = protoText(f21.find((f) => f.field === 1));
	} else if (stepType === 38) {
		const f63 = protoSub(payload.find((f) => f.field === 63));
		output = protoText(f63.find((f) => f.field === 3));
	} else if (stepType === 103 || stepType === 17) {
		const f116 = protoSub(payload.find((f) => f.field === 116));
		const f4 = protoSub(f116.find((f) => f.field === 4));
		const inner = protoSub(f4.find((f) => f.field === 2));
		output = protoText(inner.find((f) => f.field === 2));
	}

	if (stepStatus === 7) {
		const f31 = protoSub(payload.find((f) => f.field === 31));
		const err =
			protoText(f31.find((f) => f.field === 2)) ??
			protoText(f31.find((f) => f.field === 3));
		return { output: err ?? output, status: "error" };
	}
	if (stepStatus === 6) {
		const f148 = protoSub(payload.find((f) => f.field === 148));
		const canceledOut = protoText(f148.find((f) => f.field === 3));
		return { output: output ?? canceledOut, status: "cancelled" };
	}
	return { output, status: "completed" };
}

function extractAntigravityDisplayInput(
	toolName: string,
	payload: ReturnType<typeof decodeProto>,
): Record<string, unknown> | null {
	const f156 = protoSub(payload.find((f) => f.field === 156));
	const f2 = protoSub(f156.find((f) => f.field === 2));
	const f3 = protoSub(f2.find((f) => f.field === 3));
	if (!f3.length) return null;

	const out: Record<string, unknown> = {};
	const summaryParts: string[] = [];
	for (const f9 of f3.filter((f) => f.field === 9 && f.wire === 2)) {
		const sub = protoSub(f9);
		const f1 = protoText(sub.find((f) => f.field === 1 && f.wire === 2));
		if (f1) summaryParts.push(f1);

		const f2File = protoSub(sub.find((f) => f.field === 2 && f.wire === 2));
		const fileUri = protoText(
			f2File.find((f) => f.field === 1 && f.wire === 2),
		);
		if (fileUri && !out.Path) {
			out.Path = fileUri.startsWith("file://")
				? fileUri.slice("file://".length)
				: fileUri;
			const startLine = f2File.find((f) => f.field === 2 && f.wire === 0)?.val;
			const endLine = f2File.find((f) => f.field === 3 && f.wire === 0)?.val;
			if (startLine !== undefined) out.StartLine = startLine;
			if (endLine !== undefined) out.EndLine = endLine;
		}

		const f4Diff = protoSub(sub.find((f) => f.field === 4 && f.wire === 2));
		const diffUri = protoText(
			f4Diff.find((f) => f.field === 1 && f.wire === 2),
		);
		if (diffUri) {
			if (!out.TargetFile) {
				out.TargetFile = diffUri.startsWith("file://")
					? diffUri.slice("file://".length)
					: diffUri;
			}
			const counts = protoSub(
				f4Diff.find((f) => f.field === 2 && f.wire === 2),
			);
			const added = counts.find((f) => f.field === 1 && f.wire === 0)?.val;
			const removed = counts.find((f) => f.field === 2 && f.wire === 0)?.val;
			if (added !== undefined) out.addedLines = added;
			if (removed !== undefined) out.removedLines = removed;
		}

		const f5Sub = protoSub(sub.find((f) => f.field === 5 && f.wire === 2));
		const convId = protoText(f5Sub.find((f) => f.field === 1 && f.wire === 2));
		const role = protoText(f5Sub.find((f) => f.field === 2 && f.wire === 2));
		const typeName = protoText(
			f5Sub.find((f) => f.field === 3 && f.wire === 2),
		);
		if (convId) out.conversationId = convId;
		if (role) out.Role = role;
		if (typeName) out.TypeName = typeName;
	}

	const f10 = protoSub(f3.find((f) => f.field === 10 && f.wire === 2));
	if (f10.length) {
		const f10Text = protoText(f10.find((f) => f.field === 1 && f.wire === 2));
		const f10Cmd = protoSub(f10.find((f) => f.field === 3 && f.wire === 2));
		const cmdLine = protoText(
			f10Cmd.find((f) => f.field === 1 && f.wire === 2),
		);
		const cwd = protoText(f10Cmd.find((f) => f.field === 2 && f.wire === 2));
		if (cmdLine) out.CommandLine = cmdLine;
		if (cwd) out.Cwd = cwd;
		if (f10Text && !out.description) {
			out.description = f10Text.replace(/^>\s?/gmu, "").trim();
		}
	}

	const joinedSummary = summaryParts.join(" ").trim();
	if (joinedSummary) {
		if (toolName === "search_web" && !out.query) {
			out.query = joinedSummary;
		} else if (!out.toolSummary) {
			out.toolSummary = joinedSummary;
		}
	}

	return Object.keys(out).length > 0 ? out : null;
}

function extractAntigravityReviewSegments(
	f19: ReturnType<typeof decodeProto>,
): MessageSegment[] {
	const segments: MessageSegment[] = [];
	for (const review of f19.filter((f) => f.field === 11 && f.wire === 2)) {
		const sub = protoSub(review);
		const fileUri = protoText(sub.find((f) => f.field === 1 && f.wire === 2));
		const filePath = fileUri ? decodeFileUriToPath(fileUri) : undefined;
		const commentEntries = sub.filter((f) => f.field === 2 && f.wire === 2);
		for (const entry of commentEntries) {
			const commentWrapper = protoSub(entry);
			const commentText = protoText(
				commentWrapper.find((f) => f.field === 1 && f.wire === 2),
			)?.trim();
			const loc = protoSub(
				commentWrapper.find((f) => f.field === 2 && f.wire === 2),
			);
			const selectedText = protoText(
				loc.find((f) => f.field === 1 && f.wire === 2),
			)?.replace(/^\r?\n+|\r?\n+$/gu, "");
			const start0Field = loc.find((f) => f.field === 2 && f.wire === 0);
			const end0Field = loc.find((f) => f.field === 3 && f.wire === 0);
			const hasLines = start0Field !== undefined || end0Field !== undefined;
			const startLine = hasLines
				? Math.max(1, Number(start0Field?.val ?? 0) + 1)
				: undefined;
			const endLine =
				hasLines && startLine !== undefined
					? end0Field !== undefined
						? Math.max(startLine, Number(end0Field.val))
						: startLine
					: undefined;
			if (!selectedText && !commentText) continue;
			segments.push({
				type: "quote",
				quote: {
					kind: "review",
					...(filePath ? { filePath } : {}),
					...(startLine !== undefined ? { startLine } : {}),
					...(endLine !== undefined ? { endLine } : {}),
					...(selectedText ? { text: selectedText } : {}),
					...(commentText ? { comment: commentText } : {}),
				},
			});
		}
	}
	return segments;
}

export function extractAntigravityUserMessage(
	payload: ReturnType<typeof decodeProto>,
): { text: string; segments?: MessageSegment[] } {
	const f19 = protoSub(payload.find((f) => f.field === 19));
	const reviewSegments = extractAntigravityReviewSegments(f19);

	const bodySegments: MessageSegment[] = [];
	let textBuffer = "";
	const flushTextBuffer = () => {
		if (!textBuffer) return;
		const cleaned = cleanUserMessageWithQuotes("antigravity", textBuffer);
		textBuffer = "";
		if (cleaned.segments?.length) {
			bodySegments.push(...cleaned.segments);
		} else if (cleaned.text) {
			bodySegments.push({ type: "text", text: cleaned.text });
		}
	};

	const richItems = f19.filter((f) => f.field === 3 && f.wire === 2);
	for (const item of richItems) {
		const sub = protoSub(item);
		const textSegment = protoText(
			sub.find((f) => f.field === 1 && f.wire === 2),
		);
		if (textSegment) {
			textBuffer += textSegment;
			continue;
		}
		const mention = protoSub(sub.find((f) => f.field === 2 && f.wire === 2));
		const quoteWrapper = protoSub(
			mention.find((f) => f.field === 11 && f.wire === 2),
		);
		if (quoteWrapper.length) {
			const quotedText = protoText(
				quoteWrapper.find((f) => f.field === 1 && f.wire === 2),
			)?.replace(/^\r?\n+|\r?\n+$/gu, "");
			const rawLabel = protoText(
				quoteWrapper.find((f) => f.field === 3 && f.wire === 2),
			)?.trim();
			if (quotedText || rawLabel) {
				flushTextBuffer();
				const isSideQuestion = Boolean(
					rawLabel && /^Side question\b/iu.test(rawLabel),
				);
				const kind: MessageQuoteKind = isSideQuestion
					? "side_question"
					: "quote";
				const label = isSideQuestion
					? rawLabel
					: rawLabel && rawLabel !== "Quote"
						? rawLabel
						: undefined;
				bodySegments.push({
					type: "quote",
					quote: {
						kind,
						...(quotedText ? { text: quotedText } : {}),
						...(label ? { label } : {}),
					},
				});
			}
			continue;
		}

		const slashWrapper = protoSub(
			mention.find((f) => f.field === 27 && f.wire === 2),
		);
		const slashInner = protoSub(
			slashWrapper.find((f) => f.field === 1 && f.wire === 2),
		);
		const slashName = protoText(
			slashInner.find((f) => f.field === 1 && f.wire === 2),
		);
		if (slashName) {
			textBuffer += `/${slashName}`;
			continue;
		}

		const fileOrDir = protoSub(
			mention.find((f) => (f.field === 1 || f.field === 2) && f.wire === 2),
		);
		if (fileOrDir.length) {
			const relPath = protoText(
				protoSub(fileOrDir.find((f) => f.field === 6 && f.wire === 2)).find(
					(f) => f.field === 2 && f.wire === 2,
				),
			)?.trim();
			const uri = protoText(
				fileOrDir.find((f) => f.field === 5 && f.wire === 2),
			)?.trim();
			const displayPath = relPath || (uri ? decodeFileUriToPath(uri) : "");
			if (displayPath) {
				textBuffer += `@[${displayPath}]`;
			}
			continue;
		}

		const convMention = protoSub(
			mention.find((f) => f.field === 23 && f.wire === 2),
		);
		if (convMention.length) {
			const convId = protoText(
				convMention.find((f) => f.field === 1 && f.wire === 2),
			)?.trim();
			const convTitle = protoText(
				convMention.find((f) => f.field === 2 && f.wire === 2),
			)?.trim();
			if (convTitle && convId) {
				textBuffer += `[${convTitle}](conversation://${convId})`;
			} else if (convTitle) {
				textBuffer += `@[conversation:"${convTitle}"]`;
			}
		}
	}
	flushTextBuffer();

	if (bodySegments.length === 0) {
		const legacyText = protoText(f19.find((f) => f.field === 2));
		if (legacyText?.trim()) {
			const cleaned = cleanUserMessageWithQuotes("antigravity", legacyText);
			if (cleaned.segments?.length) {
				bodySegments.push(...cleaned.segments);
			} else if (cleaned.text) {
				bodySegments.push({ type: "text", text: cleaned.text });
			}
		}
	}

	const allSegments = normalizeMessageSegments([
		...reviewSegments,
		...bodySegments,
	]);
	const hasQuote = allSegments.some((segment) => segment.type === "quote");
	return {
		text: formatSegmentsMarkdown(allSegments),
		...(hasQuote ? { segments: allSegments } : {}),
	};
}

export function extractAntigravityUserText(
	payload: ReturnType<typeof decodeProto>,
): string {
	return extractAntigravityUserMessage(payload).text;
}

interface AntigravityStep101 {
	text: string;
	sender?: string;
	isAgentSender: boolean;
}

function extractAntigravityStep101(
	payload: ReturnType<typeof decodeProto>,
): AntigravityStep101 | null {
	const f114 = protoSub(payload.find((f) => f.field === 114));
	const rawText = textOrNull(protoText(f114.find((f) => f.field === 1)));
	if (!rawText) return null;
	const msgMatch =
		/^\[Message\]\s+timestamp=\S+\s+sender=(\S+)\s+priority=\S+\s+content=([\s\S]+)$/u.exec(
			rawText,
		);
	if (!msgMatch) {
		return { text: rawText, isAgentSender: false };
	}
	const sender = msgMatch[1] ?? "";
	const text = textOrNull(msgMatch[2]);
	if (!text) return null;
	const isSystemOrTaskSender =
		sender === "system" ||
		sender.includes("/task-") ||
		sender.startsWith("task-");
	const isSwarmBoardNotice = /^\[swarm\]\s+new board message\b/iu.test(text);
	const isAgentSender = !isSystemOrTaskSender && !isSwarmBoardNotice;
	return { text, sender, isAgentSender };
}

function stepHasAntigravityToolCall(
	step:
		| {
				step_type: number;
				step_payload: Uint8Array | null;
		  }
		| undefined,
): boolean {
	if (!step?.step_payload) return false;
	if (step.step_type === 132) return true;
	if (step.step_type === 14 || step.step_type === 15) return false;
	const payload = decodeProto(step.step_payload);
	const f5 = protoSub(payload.find((f) => f.field === 5));
	const f4 = protoSub(f5.find((f) => f.field === 4));
	return Boolean(protoText(f4.find((f) => f.field === 2)));
}

export function readAntigravityTranscriptsSync(
	paths: PlatformPathService = defaultPlatformPathService,
	targetFiles?: ReadonlySet<string>,
): TranscriptReadResult {
	const existingRoots = existingAntigravityRoots(paths);
	const result: TranscriptReadResult = {
		harness: "antigravity",
		available: existingRoots.length > 0,
		sessions: [],
		warnings: [],
	};
	if (!result.available) return result;

	const t3Meta = loadT3AntigravityMeta(paths);
	const seen = new Set<string>();
	const emptySummaries = new Map<
		string,
		{ title: string; cwd: string | null }
	>();
	const summariesByRoot = new Map<
		string,
		Map<string, { title: string; cwd: string | null }>
	>();
	const getSummaries = (root: string | null) => {
		if (!root) return emptySummaries;
		let cached = summariesByRoot.get(root);
		if (!cached) {
			cached = loadSummaries(root);
			summariesByRoot.set(root, cached);
		}
		return cached;
	};

	const fileEntries: Array<{ filePath: string; root: string | null }> = [];
	if (targetFiles !== undefined) {
		if (targetFiles.size === 0) return result;
		const resolvedRoots = existingRoots.map((root) => ({
			root,
			convPrefix: path.resolve(root, "conversations") + path.sep,
		}));
		for (const filePath of targetFiles) {
			if (!existsSync(filePath)) continue;
			const resolved = path.resolve(filePath);
			const matched = resolvedRoots.find((entry) =>
				resolved.startsWith(entry.convPrefix),
			);
			fileEntries.push({ filePath, root: matched?.root ?? null });
		}
	} else {
		for (const root of existingRoots) {
			const convFiles = walkFiles(
				path.join(root, "conversations"),
				(_filePath, name) => name.endsWith(".db"),
			);
			for (const filePath of convFiles) {
				fileEntries.push({ filePath, root });
			}
		}
	}

	for (const { filePath, root } of fileEntries) {
		const summaries = getSummaries(root);
		const sessionId = path.basename(filePath, ".db");
		if (seen.has(sessionId)) continue;
		seen.add(sessionId);

		try {
			const handle = openSafeReadonlyDatabase(filePath);
			const db = handle.db;
			try {
				const blobMeta = readAntigravityBlobMeta(db, sessionId);
				const subagentMeta = resolveAntigravitySubagentMeta(
					sessionId,
					blobMeta,
					t3Meta,
				);
				const isSubagent = subagentMeta.isSubagent;
				if (isSubagent && !targetFiles) continue;

				const cwd =
					summaries.get(sessionId)?.cwd ??
					blobMeta.cwd ??
					readAntigravitySidecarCwd(filePath);
				const t3SubTitle = textOrNull(
					t3Meta.subagentMeta.get(sessionId)?.title?.trim(),
				);
				const title =
					textOrNull(t3Meta.titles.get(sessionId)?.trim()) ??
					textOrNull(summaries.get(sessionId)?.title?.trim()) ??
					t3SubTitle ??
					(isSubagent
						? `Subagent: ${subagentMeta.subagentRole ?? subagentMeta.subagentType ?? "unnamed"}`
						: undefined);

				const steps = db
					.query<
						{
							idx: number;
							step_type: number;
							status: number;
							metadata: Uint8Array | null;
							step_payload: Uint8Array | null;
						},
						[]
					>(
						"SELECT idx, step_type, status, metadata, step_payload FROM steps ORDER BY idx",
					)
					.all();

				let startedAt = blobMeta.startedAt;
				if (startedAt === null) {
					for (const step of steps) {
						const ts = readAntigravityStepTimestamp(step.metadata);
						if (ts !== null) {
							startedAt = ts;
							break;
						}
					}
				}

				const session = newSession(
					"antigravity",
					sessionId,
					cwd,
					startedAt,
					title,
					isSubagent
						? {
								isSubagent: true,
								...(subagentMeta.parentSessionId
									? { parentSessionId: subagentMeta.parentSessionId }
									: {}),
								...(subagentMeta.subagentRole
									? { subagentRole: subagentMeta.subagentRole }
									: {}),
								...(subagentMeta.subagentType
									? { subagentType: subagentMeta.subagentType }
									: {}),
							}
						: undefined,
				);

				let currentTurn = 0;
				for (let i = 0; i < steps.length; i++) {
					const step = steps[i];
					if (!step?.step_payload) continue;
					const timing = readAntigravityStepTiming(step.metadata);
					const timestamp = timing.createdAt ?? startedAt;

					if (step.step_type === 14) {
						currentTurn += 1;
						const turnId = String(currentTurn);
						const payload = decodeProto(step.step_payload);
						const userMsg = extractAntigravityUserMessage(payload);
						if (userMsg.text) {
							addItem(session, {
								id: `${sessionId}:user-${step.idx}`,
								turnId,
								role: "user",
								kind: "message",
								phase: "unknown",
								text: userMsg.text,
								...(userMsg.segments ? { segments: userMsg.segments } : {}),
								timestamp,
							});
						}
						continue;
					}

					if (step.step_type === 101) {
						const payload = decodeProto(step.step_payload);
						const step101 = extractAntigravityStep101(payload);
						if (step101) {
							if (step101.isAgentSender && isSubagent) {
								currentTurn += 1;
								addItem(session, {
									id: `${sessionId}:user-${step.idx}`,
									turnId: String(currentTurn),
									role: "user",
									kind: "message",
									phase: "unknown",
									text: step101.text,
									timestamp,
								});
							} else if (step101.isAgentSender) {
								addItem(session, {
									id: `${sessionId}:agent-msg-${step.idx}`,
									turnId: String(currentTurn),
									role: "system",
									kind: "other",
									phase: "unknown",
									name: "agent_message",
									input: {
										sender: step101.sender,
										message: step101.text,
									},
									text: step101.text,
									timestamp,
								});
							} else {
								addItem(session, {
									id: `${sessionId}:system-${step.idx}`,
									turnId: String(currentTurn),
									role: "system",
									kind: "other",
									phase: "unknown",
									text: step101.text,
									timestamp,
								});
							}
						}
						continue;
					}

					if (step.step_type === 15) {
						const turnId = String(currentTurn);
						const payload = decodeProto(step.step_payload);
						const f20 = protoSub(payload.find((f) => f.field === 20));
						const text = protoText(f20.find((f) => f.field === 1));
						const thinking = textOrNull(
							protoText(f20.find((f) => f.field === 3))?.trim(),
						);
						const hasToolCalls =
							f20.some((f) => f.field === 7) ||
							stepHasAntigravityToolCall(steps[i + 1]);

						const f5 = protoSub(payload.find((f) => f.field === 5));
						const f9 = protoSub(f5.find((f) => f.field === 9));
						const requestId = protoText(f9.find((f) => f.field === 11));
						const thinkingTs =
							timing.firstTokenAt ?? timing.startedAt ?? timestamp;
						const assistantTs =
							timing.completedAt ?? timing.startedAt ?? timestamp;

						if (thinking) {
							addItem(session, {
								id: `${sessionId}:assistant-${step.idx}-thinking`,
								turnId,
								role: "assistant",
								kind: "reasoning",
								phase: "intermediate",
								text: thinking,
								timestamp: thinkingTs,
							});
						}

						if (text) {
							addItem(session, {
								id: `${sessionId}:assistant-${step.idx}`,
								usageId: requestId ?? undefined,
								turnId,
								role: "assistant",
								kind: "message",
								phase: hasToolCalls ? "intermediate" : "unknown",
								text,
								timestamp: assistantTs,
							});
						}
						continue;
					}

					const payload = decodeProto(step.step_payload);
					const f5 = protoSub(payload.find((f) => f.field === 5));
					const f4 = protoSub(f5.find((f) => f.field === 4));
					const rawToolName = protoText(f4.find((f) => f.field === 2));
					if (step.step_type !== 132 && !rawToolName) continue;

					const turnId = String(currentTurn);
					const toolName = rawToolName ?? "tool";
					const callId = protoText(f4.find((f) => f.field === 1));
					const rawInput = protoText(f4.find((f) => f.field === 3));
					let input: unknown = rawInput;
					if (rawInput) {
						try {
							input = JSON.parse(rawInput);
						} catch {}
					} else {
						input = extractAntigravityDisplayInput(toolName, payload);
					}

					const { output, status } = extractAntigravityToolOutcome(
						step.step_type,
						step.status,
						payload,
					);
					const toolStartTs = timing.startedAt ?? timestamp;
					const toolEndTs =
						timing.completedAt !== null &&
						toolStartTs !== null &&
						timing.completedAt >= toolStartTs &&
						timing.completedAt - toolStartTs <= 30 * 60 * 1000
							? timing.completedAt
							: toolStartTs;

					addItem(session, {
						id: callId ?? `${sessionId}:tool-${step.idx}`,
						turnId,
						role: "tool",
						kind: "tool_call",
						phase: "intermediate",
						name: toolName,
						input,
						toolCallId: callId ?? undefined,
						category: categoryForTool(toolName),
						status,
						timestamp: toolStartTs,
					});

					if (output !== null && output !== undefined) {
						addItem(session, {
							id: `${callId ?? `${sessionId}:tool-${step.idx}`}-result`,
							turnId,
							role: "tool",
							kind: "tool_result",
							phase: "intermediate",
							name: toolName,
							output,
							text: output,
							toolCallId: callId ?? undefined,
							status,
							timestamp: toolEndTs,
						});
					}
				}

				inferFinalMessages(session);
				result.sessions.push(session);
			} finally {
				handle.close();
			}
		} catch (error) {
			result.warnings.push(
				`Antigravity: failed to read ${filePath} (${String(error)})`,
			);
		}
	}
	return result;
}

export function readAntigravitySingleTranscriptSync(
	paths: PlatformPathService = defaultPlatformPathService,
	sessionId: string,
): TranscriptSession | null {
	const safeDirectId =
		sessionId.length > 0 &&
		!sessionId.includes("/") &&
		!sessionId.includes("\\") &&
		!sessionId.includes("..");
	if (safeDirectId) {
		for (const root of existingAntigravityRoots(paths)) {
			const directPath = path.join(root, "conversations", `${sessionId}.db`);
			if (!existsSync(directPath)) continue;
			const result = readAntigravityTranscriptsSync(
				paths,
				new Set([directPath]),
			);
			const match = result.sessions.find((s) => s.sessionId === sessionId);
			if (match) return match;
		}
	}

	const files = getAntigravityDbFiles(paths);
	const target = files.find((f) => path.basename(f, ".db") === sessionId);
	if (!target) return null;
	const result = readAntigravityTranscriptsSync(paths, new Set([target]));
	return result.sessions.find((s) => s.sessionId === sessionId) ?? null;
}
