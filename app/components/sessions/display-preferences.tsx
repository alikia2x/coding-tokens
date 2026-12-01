import { cn } from "cn";
import {
	Brain,
	Check,
	Code2,
	Layers,
	MessageSquareMore,
	RotateCcw,
	Settings2,
	SlidersHorizontal,
	Wrench,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "~/components/ui/button";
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
import { type SessionDetailFilters, useAppStore } from "~/lib/store";

export interface LayerCounts {
	tools: number;
	reasoning: number;
	interim: number;
	system: number;
	other: number;
}

export function DisplayPreferencesPopover({ counts }: { counts: LayerCounts }) {
	const t = useT();
	const { settings, update: updateSettings } = useSettings();
	const [open, setOpen] = useState(false);
	const filters = useAppStore((state) => state.sessionDetail.filters);
	const filtersDirty = useAppStore((state) => state.sessionDetail.filtersDirty);
	const toggleSessionFilter = useAppStore((state) => state.toggleSessionFilter);
	const setSessionFilters = useAppStore((state) => state.setSessionFilters);
	const resetSessionFilters = useAppStore((state) => state.resetSessionFilters);

	const applyPreset = (preset: "clean" | "work" | "full") => {
		if (preset === "clean") {
			setSessionFilters({
				showTools: false,
				showReasoning: false,
				showIntermediate: false,
				showSystem: false,
				showOther: false,
				showRawIo: false,
			});
		} else if (preset === "work") {
			setSessionFilters({
				showTools: true,
				showReasoning: true,
				showIntermediate: true,
				showSystem: false,
				showOther: false,
				showRawIo: false,
			});
		} else {
			setSessionFilters({
				showTools: true,
				showReasoning: true,
				showIntermediate: true,
				showSystem: true,
				showOther: true,
				showRawIo: false,
			});
		}
	};

	const saveDefaults = () => {
		updateSettings({
			defaultShowTools: filters.showTools,
			defaultShowReasoning: filters.showReasoning,
			defaultShowIntermediate: filters.showIntermediate,
			defaultShowSystem: filters.showSystem,
			defaultShowOther: filters.showOther,
			defaultShowRawIo: filters.showRawIo,
		});
	};

	const resetDefaults = () => {
		resetSessionFilters({
			showTools: settings.defaultShowTools ?? true,
			showReasoning: settings.defaultShowReasoning ?? true,
			showIntermediate: settings.defaultShowIntermediate ?? true,
			showSystem: settings.defaultShowSystem ?? false,
			showOther: settings.defaultShowOther ?? false,
			showRawIo: settings.defaultShowRawIo ?? false,
		});
	};

	const activePreset =
		!filters.showTools &&
		!filters.showReasoning &&
		!filters.showIntermediate &&
		!filters.showSystem &&
		!filters.showOther &&
		!filters.showRawIo
			? "clean"
			: filters.showTools &&
					filters.showReasoning &&
					filters.showIntermediate &&
					!filters.showSystem &&
					!filters.showOther &&
					!filters.showRawIo
				? "work"
				: filters.showTools &&
						filters.showReasoning &&
						filters.showIntermediate &&
						filters.showSystem &&
						filters.showOther &&
						!filters.showRawIo
					? "full"
					: null;

	const layerRows: Array<{
		key: keyof SessionDetailFilters;
		label: string;
		count?: number;
		icon: ReactNode;
	}> = [
		{
			key: "showTools",
			label: t("session.filter.tools"),
			count: counts.tools,
			icon: <Wrench className="size-3.5" />,
		},
		{
			key: "showReasoning",
			label: t("session.filter.reasoning"),
			count: counts.reasoning,
			icon: <Brain className="size-3.5" />,
		},
		{
			key: "showIntermediate",
			label: t("session.filter.interim"),
			count: counts.interim,
			icon: <MessageSquareMore className="size-3.5" />,
		},
		{
			key: "showSystem",
			label: t("session.filter.system"),
			count: counts.system,
			icon: <Settings2 className="size-3.5" />,
		},
		{
			key: "showOther",
			label: t("session.filter.other"),
			count: counts.other,
			icon: <Layers className="size-3.5" />,
		},
		{
			key: "showRawIo",
			label: t("session.filter.rawIo"),
			icon: <Code2 className="size-3.5" />,
		},
	];

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<Button
							variant={open ? "subtle" : "ghost"}
							size="icon-sm"
							aria-label={t("session.displayOptions")}
							aria-expanded={open}
							className={cn(
								"relative",
								!open && "text-muted-foreground hover:text-foreground",
							)}
						>
							<SlidersHorizontal className="size-4" />
							{filtersDirty ? (
								<span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-info" />
							) : null}
						</Button>
					</PopoverTrigger>
				</TooltipTrigger>
				<TooltipContent side="bottom">
					{t("session.displayOptions")}
				</TooltipContent>
			</Tooltip>
			<PopoverContent
				align="end"
				sideOffset={8}
				className="w-76 rounded-xl p-3.5"
			>
				<div className="flex items-center justify-between">
					<span className="text-[12px] font-semibold">
						{t("session.displayOptions")}
					</span>
					<button
						type="button"
						onClick={resetDefaults}
						className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<RotateCcw className="size-3" />
						<span>{t("common.reset")}</span>
					</button>
				</div>

				<div className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg bg-surface p-0.5">
					{(
						[
							{ id: "clean", label: t("session.preset.clean") },
							{ id: "work", label: t("session.preset.work") },
							{ id: "full", label: t("session.preset.full") },
						] as const
					).map((preset) => (
						<button
							key={preset.id}
							type="button"
							onClick={() => applyPreset(preset.id)}
							className={cn(
								"rounded-md px-2 py-1 text-[10.5px] transition-colors",
								activePreset === preset.id
									? "bg-card font-medium text-foreground shadow-xs"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{preset.label}
						</button>
					))}
				</div>

				<div className="mt-3 space-y-0.5">
					{layerRows.map((layer) => (
						<div
							key={layer.key}
							className="flex items-center justify-between rounded-lg px-2 py-1.5 text-[11.5px] transition-colors hover:bg-hover/60"
						>
							<span className="flex min-w-0 items-center gap-2 text-foreground/90">
								<span className="text-muted-foreground">{layer.icon}</span>
								<span className="truncate">{layer.label}</span>
								{layer.count !== undefined && layer.count > 0 ? (
									<span className="text-[11px] text-muted-foreground tabular">
										{formatNumber(layer.count)}
									</span>
								) : null}
							</span>
							<Switch
								checked={filters[layer.key]}
								onCheckedChange={() => toggleSessionFilter(layer.key)}
								aria-label={layer.label}
							/>
						</div>
					))}
				</div>

				<div className="mt-2.5 flex items-center justify-end pt-1">
					<button
						type="button"
						onClick={saveDefaults}
						className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<Check className="size-3" />
						<span>{t("session.saveDisplayDefault")}</span>
					</button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
