import { cn } from "cn";
import { Brain, Code2, PanelRightClose, Wrench, X } from "lucide-react";
import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CodeViewer } from "~/components/code/code-viewer";
import {
	IconForVerb,
	parseInputObject,
	resolveOperation,
	StructuredOpBody,
	ToolPayloadDrawer,
	VERB_LABEL_KEYS,
} from "~/components/tool-renderers";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { formatDateTime, formatLatency } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useAppStore } from "~/lib/store";

const REMARK_PLUGINS = [remarkGfm];

export function InspectorSidebar() {
	const t = useT();
	const open = useAppStore((state) => state.sessionWorkspace.inspectorOpen);
	const tab = useAppStore((state) => state.sessionWorkspace.inspectorTab);
	const target = useAppStore((state) => state.sessionWorkspace.inspectedTarget);
	const closeInspector = useAppStore((state) => state.closeInspector);
	const setInspectorTab = useAppStore((state) => state.setInspectorTab);

	const toolResolution = useMemo(() => {
		if (target?.kind !== "tool") return null;
		const { call, result, harness, childSessions } = target;
		const inputText = call.kind === "tool_call" ? call.inputText : null;
		const outputText = result?.outputText ?? call.outputText ?? null;
		const inputObj = parseInputObject(inputText);
		const ops = call.operations?.length
			? call.operations
			: [
					{
						verb: "other" as const,
						rawName: call.name ?? "tool",
						target: "",
					},
				];
		const resolvedOps = ops.map((op) =>
			resolveOperation(op, inputObj, outputText, harness, childSessions),
		);
		return { inputText, outputText, resolvedOps };
	}, [target]);

	if (!open) return null;

	const headerTitle = (() => {
		if (!target) return t("inspector.title");
		if (target.kind === "tool") {
			const firstOp = toolResolution?.resolvedOps[0]?.op;
			if (!firstOp) return target.call.name ?? t("inspector.title");
			const verbKey = VERB_LABEL_KEYS[firstOp.verb];
			const action = verbKey ? t(verbKey) : firstOp.rawName;
			return firstOp.target ? `${action} ${firstOp.target}` : action;
		}
		if (target.item.kind === "reasoning") return t("session.thought");
		if (target.item.role === "system") return t("session.system");
		if (target.item.role === "developer") return t("session.developer");
		return t("common.other");
	})();

	const content = (
		<div className="flex h-full min-h-0 flex-col bg-card/50">
			<div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
				<span className="shrink-0 text-muted-foreground">
					{target?.kind === "tool" && toolResolution?.resolvedOps[0] ? (
						<IconForVerb verb={toolResolution.resolvedOps[0].op.verb} />
					) : target?.kind === "item" && target.item.kind === "reasoning" ? (
						<Brain className="size-3.5" />
					) : (
						<Wrench className="size-3.5" />
					)}
				</span>
				<span
					className="min-w-0 flex-1 truncate text-[12px] font-medium"
					title={headerTitle}
				>
					{headerTitle}
				</span>
				{target?.kind === "tool" && target.call.durationMs ? (
					<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular">
						{formatLatency(target.call.durationMs)}
					</span>
				) : null}
				<Button
					variant="ghost"
					size="icon-sm"
					onClick={closeInspector}
					aria-label={t("common.close")}
					className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
				>
					<PanelRightClose className="hidden size-3.5 lg:block" />
					<X className="size-3.5 lg:hidden" />
				</Button>
			</div>

			{target ? (
				<div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5">
					<div className="inline-flex items-center rounded-md border border-border/70 bg-surface/60 p-0.5 text-[11px]">
						<button
							type="button"
							onClick={() => setInspectorTab("structured")}
							className={cn(
								"rounded-sm px-2.5 py-0.5 transition-colors",
								tab === "structured"
									? "bg-card font-medium text-foreground shadow-2xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{t("inspector.structured")}
						</button>
						<button
							type="button"
							onClick={() => setInspectorTab("raw")}
							className={cn(
								"inline-flex items-center gap-1 rounded-sm px-2.5 py-0.5 transition-colors",
								tab === "raw"
									? "bg-card font-medium text-foreground shadow-2xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							<Code2 className="size-3" />
							<span>{t("tool.rawIo")}</span>
						</button>
					</div>
					{target.kind === "tool" && target.call.timestamp ? (
						<span className="text-[10px] text-muted-foreground tabular">
							{formatDateTime(target.call.timestamp)}
						</span>
					) : target.kind === "item" && target.item.timestamp ? (
						<span className="text-[10px] text-muted-foreground tabular">
							{formatDateTime(target.item.timestamp)}
						</span>
					) : null}
				</div>
			) : null}

			<ScrollArea
				className="min-h-0 flex-1"
				overflow="y"
				contentClassName="p-3"
			>
				{!target ? (
					<div className="py-12 text-center text-[12px] text-muted-foreground">
						{t("inspector.emptyHint")}
					</div>
				) : target.kind === "tool" && toolResolution ? (
					tab === "raw" ? (
						<ToolPayloadDrawer
							inputText={toolResolution.inputText}
							outputText={toolResolution.outputText}
							maxHeightClass={null}
						/>
					) : (
						<div className="space-y-3">
							{toolResolution.resolvedOps.map((resolved, idx) => (
								<StructuredOpBody
									// biome-ignore lint/suspicious/noArrayIndexKey: ordered operations in inspected call
									key={`${resolved.op.rawName}-${idx}`}
									resolved={resolved}
									allowSplitDiff
									maxHeightClass={null}
								/>
							))}
						</div>
					)
				) : target.kind === "item" ? (
					tab === "raw" ? (
						<CodeViewer
							code={target.item.text ?? ""}
							language="plain"
							showLineNumbers={false}
							stripPrefixes={false}
							maxHeightClass={null}
						/>
					) : target.item.kind === "reasoning" && target.item.text ? (
						<div className="chat-markdown text-[13px] leading-6">
							<ReactMarkdown remarkPlugins={REMARK_PLUGINS}>
								{target.item.text}
							</ReactMarkdown>
						</div>
					) : (
						<CodeViewer
							code={target.item.text ?? ""}
							language="plain"
							showLineNumbers={false}
							stripPrefixes={false}
							maxHeightClass={null}
						/>
					)
				) : null}
			</ScrollArea>
		</div>
	);

	return (
		<>
			<aside
				aria-label={t("inspector.title")}
				className="hidden h-full w-[400px] shrink-0 border-l border-border/80 xl:w-[460px] lg:flex lg:flex-col"
			>
				{content}
			</aside>
			<div className="fixed inset-0 z-50 flex justify-end bg-background/60 backdrop-blur-xs lg:hidden">
				<button
					type="button"
					aria-label={t("common.close")}
					className="flex-1"
					onClick={closeInspector}
				/>
				<aside
					aria-label={t("inspector.title")}
					className="h-full w-[min(92vw,440px)] border-l border-border bg-card shadow-xl"
				>
					{content}
				</aside>
			</div>
		</>
	);
}
