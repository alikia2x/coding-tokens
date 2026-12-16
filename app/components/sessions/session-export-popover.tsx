import type { SessionDetailLevel } from "@shared/types";
import { cn } from "cn";
import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { DetailLevelSlider } from "~/components/detail-level-control";
import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatNumber } from "~/lib/format";
import { useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";

export interface SingleExportOptions {
	level: SessionDetailLevel;
	includeTimestamps: boolean;
	includeTokenStats: boolean;
	includeSubagents: boolean;
}

export function SessionExportPopover({
	defaultDetailLevel,
	exporting,
	iconOnly = false,
	subagentCount = 0,
	onExport,
}: {
	defaultDetailLevel: SessionDetailLevel;
	exporting: boolean;
	iconOnly?: boolean;
	subagentCount?: number;
	onExport: (options: SingleExportOptions) => void | Promise<void>;
}) {
	const t = useT();
	const { settings, update: updateSettings } = useSettings();
	const [open, setOpen] = useState(false);
	const [level, setLevel] = useState<SessionDetailLevel>(
		settings.singleExportDetailLevel ?? defaultDetailLevel,
	);
	const [includeTimestamps, setIncludeTimestamps] = useState(
		settings.singleExportIncludeTimestamps,
	);
	const [includeTokenStats, setIncludeTokenStats] = useState(
		settings.singleExportIncludeTokenStats,
	);
	const [includeSubagents, setIncludeSubagents] = useState(
		settings.singleExportIncludeSubagents ?? false,
	);

	useEffect(() => {
		if (!open) return;
		setLevel(settings.singleExportDetailLevel ?? defaultDetailLevel);
		setIncludeTimestamps(settings.singleExportIncludeTimestamps);
		setIncludeTokenStats(settings.singleExportIncludeTokenStats);
		setIncludeSubagents(settings.singleExportIncludeSubagents ?? false);
	}, [
		open,
		defaultDetailLevel,
		settings.singleExportDetailLevel,
		settings.singleExportIncludeTimestamps,
		settings.singleExportIncludeTokenStats,
		settings.singleExportIncludeSubagents,
	]);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			{iconOnly ? (
				<Tooltip>
					<TooltipTrigger asChild>
						<PopoverTrigger asChild>
							<Button
								variant={open ? "subtle" : "ghost"}
								size="icon-sm"
								disabled={exporting}
								aria-label={
									exporting ? t("common.exporting") : t("common.export")
								}
								className={cn(
									!open && "text-muted-foreground hover:text-foreground",
								)}
							>
								<Download className="size-4" />
							</Button>
						</PopoverTrigger>
					</TooltipTrigger>
					<TooltipContent side="bottom">
						{exporting ? t("common.exporting") : t("common.export")}
					</TooltipContent>
				</Tooltip>
			) : (
				<PopoverTrigger asChild>
					<Button variant="outline" size="sm" disabled={exporting}>
						<Download />
						{exporting ? t("common.exporting") : t("common.export")}
					</Button>
				</PopoverTrigger>
			)}
			<PopoverContent
				align="end"
				sideOffset={8}
				className="w-80 space-y-3.5 rounded-xl p-4"
			>
				<div className="text-[12px] font-medium">
					{t("common.exportMarkdown")}
				</div>

				<DetailLevelSlider
					label={t("sessions.exportDetailLevel")}
					level={level}
					onChange={(next) => {
						setLevel(next);
						updateSettings({ singleExportDetailLevel: next });
					}}
				/>

				<div className="flex items-center justify-between gap-3">
					<Label
						htmlFor="single-export-timestamps"
						className="text-[12px] font-normal text-muted-foreground"
					>
						{t("sessions.exportIncludeTimestamps")}
					</Label>
					<Switch
						id="single-export-timestamps"
						checked={includeTimestamps}
						onCheckedChange={(checked) => {
							setIncludeTimestamps(checked);
							updateSettings({ singleExportIncludeTimestamps: checked });
						}}
						aria-label={t("sessions.exportIncludeTimestamps")}
					/>
				</div>

				<div className="flex items-center justify-between gap-3">
					<Label
						htmlFor="single-export-token-stats"
						className="text-[12px] font-normal text-muted-foreground"
					>
						{t("sessions.exportIncludeTokenStats")}
					</Label>
					<Switch
						id="single-export-token-stats"
						checked={includeTokenStats}
						onCheckedChange={(checked) => {
							setIncludeTokenStats(checked);
							updateSettings({ singleExportIncludeTokenStats: checked });
						}}
						aria-label={t("sessions.exportIncludeTokenStats")}
					/>
				</div>

				<div className="flex items-center justify-between gap-3">
					<Label
						htmlFor="single-export-subagents"
						className="flex min-w-0 flex-col items-start gap-1 text-[12px] font-normal text-muted-foreground"
					>
						<span>{t("sessions.exportIncludeSubagents")}</span>
						{subagentCount > 0 ? (
							<span className="text-[11px] text-muted-foreground/75 tabular">
								{t("count.subagents", {
									count: subagentCount,
									formatted: formatNumber(subagentCount),
								})}
							</span>
						) : null}
					</Label>
					<Switch
						id="single-export-subagents"
						checked={includeSubagents}
						onCheckedChange={(checked) => {
							setIncludeSubagents(checked);
							updateSettings({ singleExportIncludeSubagents: checked });
						}}
						aria-label={t("sessions.exportIncludeSubagents")}
					/>
				</div>

				<div className="pt-1">
					<Button
						size="sm"
						className="w-full"
						disabled={exporting}
						onClick={() => {
							setOpen(false);
							void onExport({
								level,
								includeTimestamps,
								includeTokenStats,
								includeSubagents,
							});
						}}
					>
						<Download />
						{exporting ? t("common.exporting") : t("common.export")}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
