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
	className,
}: {
	command?: string;
	cwd?: string;
	exitCode?: number;
	commandKind?: ToolCommandKind;
	output?: string;
	maxHeightClass?: string | null;
	className?: string;
}) {
	const t = useT();
	const cleanOutput = output ? stripAnsiCodes(output) : undefined;

	return (
		<div
			className={cn(
				"overflow-hidden rounded-md border border-border/70 bg-surface/65",
				className,
			)}
		>
			{command ? (
				<div className="flex items-start justify-between gap-2 border-b border-border/60 bg-card/70 px-2.5 py-2 font-mono text-[11px]">
					<div className="flex min-w-0 flex-1 items-start gap-2">
						<Terminal className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
						<span className="break-all text-foreground">{command}</span>
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{commandKind && commandKind !== "shell" ? (
							<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
								{commandKind}
							</span>
						) : null}
						{exitCode !== undefined ? (
							<span
								className={cn(
									"rounded px-1.5 py-0.5 text-[10px] tabular",
									exitCode === 0
										? "bg-muted text-muted-foreground"
										: "bg-destructive/15 text-destructive",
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
				<div className="border-b border-border/40 bg-card/40 px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
					{t("tool.cwd")} {cwd}
				</div>
			) : null}
			{cleanOutput ? (
				maxHeightClass ? (
					<ScrollArea className={maxHeightClass} overflow="both">
						<pre className="m-0 whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-[1.5] text-foreground/85">
							{cleanOutput}
						</pre>
					</ScrollArea>
				) : (
					<pre className="m-0 whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-[1.5] text-foreground/85">
						{cleanOutput}
					</pre>
				)
			) : null}
		</div>
	);
}
