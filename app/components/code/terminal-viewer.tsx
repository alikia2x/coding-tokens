import type { ToolCommandKind } from "@shared/types";
import { cn } from "cn";
import { Terminal } from "lucide-react";
import { CopyButton } from "~/components/copy-button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useT } from "~/lib/i18n";
import { stripAnsiCodes } from "./code-utils";

export function TerminalViewer({
	command,
	cwd,
	exitCode,
	commandKind,
	output,
	maxHeightClass = "max-h-64",
	variant = "contained",
	className,
}: {
	command?: string;
	cwd?: string;
	exitCode?: number;
	commandKind?: ToolCommandKind;
	output?: string;
	maxHeightClass?: string | null;
	variant?: "contained" | "flush";
	className?: string;
}) {
	const t = useT();
	const cleanOutput = output ? stripAnsiCodes(output) : undefined;
	const isFlush = variant === "flush";

	return (
		<div
			className={cn(
				isFlush
					? "overflow-hidden bg-transparent"
					: "overflow-hidden rounded-xl bg-surface/70",
				className,
			)}
		>
			{command ? (
				<div
					className={cn(
						"flex items-start justify-between gap-2 px-3 py-2 font-mono text-[11px]",
						isFlush ? "border-b border-border-subtle" : "bg-surface",
					)}
				>
					<div className="flex min-w-0 flex-1 items-start gap-2">
						<Terminal className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
						<span className="select-text break-all text-foreground">
							{command}
						</span>
					</div>
					<div className="flex shrink-0 select-none items-center gap-2">
						{commandKind && commandKind !== "shell" ? (
							<span className="font-mono text-[10.5px] text-muted-foreground">
								{commandKind}
							</span>
						) : null}
						{exitCode !== undefined ? (
							<span
								className={cn(
									"font-mono text-[10.5px] tabular",
									exitCode === 0
										? "text-muted-foreground"
										: "rounded-md bg-destructive-surface px-1.5 py-0.5 text-[10px] text-destructive",
								)}
							>
								{t("tool.exitCode", { code: exitCode })}
							</span>
						) : null}
						<CopyButton value={command} label={t("common.copy")} />
					</div>
				</div>
			) : null}
			{cwd ? (
				<div className="px-3 py-1 font-mono text-[10px] text-muted-foreground">
					<span className="select-none">{t("tool.cwd")} </span>
					<span className="select-text">{cwd}</span>
				</div>
			) : null}
			{cleanOutput ? (
				maxHeightClass ? (
					<ScrollArea className={maxHeightClass} overflow="both">
						<pre className="m-0 select-text whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-[1.5] text-foreground/85">
							{cleanOutput}
						</pre>
					</ScrollArea>
				) : (
					<pre className="m-0 select-text whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-[1.5] text-foreground/85">
						{cleanOutput}
					</pre>
				)
			) : null}
		</div>
	);
}
