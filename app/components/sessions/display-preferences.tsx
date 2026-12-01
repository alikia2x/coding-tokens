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
import type { ReactNode } from "react";
import { Button } from "~/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { Switch } from "~/components/ui/switch";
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

function LayerChip({
	active,
	label,
	count,
	icon,
	onClick,
}: {
	active: boolean;
	label: string;
	count?: number;
	icon: ReactNode;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors",
				active
					? "border-foreground/25 bg-card font-medium text-foreground shadow-2xs"
					: "border-transparent bg-transparent text-muted-foreground hover:border-border/60 hover:bg-hover/60 hover:text-foreground",
			)}
		>
			<span
				className={cn(
					"size-1.5 rounded-full transition-colors",
					active ? "bg-foreground" : "bg-muted-foreground/30",
				)}
			/>
			{icon}
			<span>{label}</span>
			{count !== undefined && count > 0 ? (
				<span
					className={cn(
						"text-[10px] tabular",
						active ? "text-foreground/75" : "text-muted-foreground/65",
					)}
				>
					{formatNumber(count)}
				</span>
			) : null}
		</button>
	);
}

export function DisplayPreferencesBar({ counts }: { counts: LayerCounts }) {
	const t = useT();
	const { settings, update: updateSettings } = useSettings();
	const filters = useAppStore((state) => state.sessionDetail.filters);
	const toggleSessionFilter = useAppStore((state) => state.toggleSessionFilter);
	const setSessionFilters = useAppStore((state) => state.setSessionFilters);
	const resetSessionFilters = useAppStore((state) => state.resetSessionFilters);

	const activeCount = [
		filters.showTools,
		filters.showReasoning,
		filters.showIntermediate,
		filters.showSystem,
		filters.showOther,
		filters.showRawIo,
	].filter(Boolean).length;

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
			icon: <Wrench className="size-3" />,
		},
		{
			key: "showReasoning",
			label: t("session.filter.reasoning"),
			count: counts.reasoning,
			icon: <Brain className="size-3" />,
		},
		{
			key: "showIntermediate",
			label: t("session.filter.interim"),
			count: counts.interim,
			icon: <MessageSquareMore className="size-3" />,
		},
		{
			key: "showSystem",
			label: t("session.filter.system"),
			count: counts.system,
			icon: <Settings2 className="size-3" />,
		},
		{
			key: "showOther",
			label: t("session.filter.other"),
			count: counts.other,
			icon: <Layers className="size-3" />,
		},
	];

	return (
		<div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
			<div className="flex flex-wrap items-center gap-1">
				{layerRows.map((layer) => (
					<LayerChip
						key={layer.key}
						active={filters[layer.key]}
						label={layer.label}
						count={layer.count}
						icon={layer.icon}
						onClick={() => toggleSessionFilter(layer.key)}
					/>
				))}
			</div>

			<div className="flex items-center gap-1.5">
				<LayerChip
					active={filters.showRawIo}
					label={t("session.filter.rawIo")}
					icon={<Code2 className="size-3" />}
					onClick={() => toggleSessionFilter("showRawIo")}
				/>

				<Popover>
					<PopoverTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 gap-1.5 px-2 text-[11px] text-muted-foreground hover:text-foreground"
						>
							<SlidersHorizontal className="size-3" />
							<span>{t("session.displayOptions")}</span>
							<span className="rounded bg-muted px-1 text-[10px] tabular">
								{activeCount}/6
							</span>
						</Button>
					</PopoverTrigger>
					<PopoverContent align="end" className="w-72 p-3">
						<div className="flex items-center justify-between">
							<span className="text-[12px] font-medium">
								{t("session.displayOptions")}
							</span>
							<button
								type="button"
								onClick={resetDefaults}
								className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
							>
								<RotateCcw className="size-3" />
								<span>{t("common.reset")}</span>
							</button>
						</div>

						<div className="mt-2.5 grid grid-cols-3 gap-1">
							<button
								type="button"
								onClick={() => applyPreset("clean")}
								className="rounded border border-border/70 px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
							>
								{t("session.preset.clean")}
							</button>
							<button
								type="button"
								onClick={() => applyPreset("work")}
								className="rounded border border-border/70 px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
							>
								{t("session.preset.work")}
							</button>
							<button
								type="button"
								onClick={() => applyPreset("full")}
								className="rounded border border-border/70 px-2 py-1 text-[10.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
							>
								{t("session.preset.full")}
							</button>
						</div>

						<div className="mt-3 divide-y divide-border/50 border-t border-border/50">
							{[
								...layerRows,
								{
									key: "showRawIo" as const,
									label: t("session.filter.rawIo"),
									icon: <Code2 className="size-3" />,
								},
							].map((layer) => (
								<div
									key={layer.key}
									className="flex items-center justify-between py-2 text-[11.5px]"
								>
									<span className="flex items-center gap-2 text-foreground/90">
										<span className="text-muted-foreground">{layer.icon}</span>
										<span>{layer.label}</span>
									</span>
									<Switch
										checked={filters[layer.key]}
										onCheckedChange={() => toggleSessionFilter(layer.key)}
										aria-label={layer.label}
									/>
								</div>
							))}
						</div>

						<div className="mt-2 flex items-center justify-end border-t border-border/50 pt-2">
							<button
								type="button"
								onClick={saveDefaults}
								className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
							>
								<Check className="size-3" />
								<span>{t("session.saveDisplayDefault")}</span>
							</button>
						</div>
					</PopoverContent>
				</Popover>
			</div>
		</div>
	);
}
