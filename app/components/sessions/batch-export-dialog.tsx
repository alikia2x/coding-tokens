import type {
	BatchExportOrganization,
	BatchSessionExportResult,
	SessionDetailLevel,
} from "@shared/types";
import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetailLevelSlider } from "~/components/detail-level-control";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { api } from "~/lib/api";
import { formatNumber } from "~/lib/format";
import { type TranslationKey, useT } from "~/lib/i18n";
import { useSettings } from "~/lib/settings";

const MAGIC_TOKENS = [
	"{harness}",
	"{project}",
	"{year}",
	"{month}",
	"{day}",
	"{date}",
	"{title}",
	"{id}",
] as const;

const ORGANIZATION_OPTIONS: Array<{
	value: BatchExportOrganization;
	labelKey: TranslationKey;
}> = [
	{ value: "flat", labelKey: "sessions.exportOrgFlat" },
	{ value: "harness", labelKey: "sessions.exportOrgHarness" },
	{ value: "date", labelKey: "sessions.exportOrgDate" },
	{ value: "project", labelKey: "sessions.exportOrgProject" },
	{ value: "custom", labelKey: "sessions.exportOrgCustom" },
];

export function BatchExportDialog({
	open,
	sessionKeys,
	defaultDetailLevel,
	onOpenChange,
}: {
	open: boolean;
	sessionKeys: string[];
	defaultDetailLevel: SessionDetailLevel;
	onOpenChange: (open: boolean) => void;
}) {
	const t = useT();
	const { settings, update: updateSettings } = useSettings();
	const [level, setLevel] = useState<SessionDetailLevel>(
		settings.batchExportDetailLevel ?? defaultDetailLevel,
	);
	const [includeTimestamps, setIncludeTimestamps] = useState(
		settings.batchExportIncludeTimestamps,
	);
	const [includeTokenStats, setIncludeTokenStats] = useState(
		settings.batchExportIncludeTokenStats,
	);
	const [includeReasoning, setIncludeReasoning] = useState(
		settings.batchExportIncludeReasoning ?? false,
	);
	const [includeAgentMessages, setIncludeAgentMessages] = useState(
		settings.batchExportIncludeAgentMessages ?? false,
	);
	const [includeSubagents, setIncludeSubagents] = useState(
		settings.batchExportIncludeSubagents ?? false,
	);
	const [asZip, setAsZip] = useState(settings.batchExportAsZip);
	const [organization, setOrganization] = useState<BatchExportOrganization>(
		settings.batchExportOrganization,
	);
	const [pathTemplate, setPathTemplate] = useState(
		settings.batchExportPathTemplate,
	);
	const [exporting, setExporting] = useState(false);
	const [progress, setProgress] = useState<{
		completed: number;
		total: number;
		currentTitle?: string;
	} | null>(null);
	const [result, setResult] = useState<{
		summary: BatchSessionExportResult;
		includeSubagents: boolean;
	} | null>(null);
	const [error, setError] = useState<string | null>(null);
	const abortRef = useRef<AbortController | null>(null);
	const wasOpenRef = useRef(false);

	useEffect(() => {
		if (!open) {
			wasOpenRef.current = false;
			abortRef.current?.abort();
			abortRef.current = null;
			return;
		}
		if (!wasOpenRef.current) {
			wasOpenRef.current = true;
			setLevel(settings.batchExportDetailLevel ?? defaultDetailLevel);
			setIncludeTimestamps(settings.batchExportIncludeTimestamps);
			setIncludeTokenStats(settings.batchExportIncludeTokenStats);
			setIncludeReasoning(settings.batchExportIncludeReasoning ?? false);
			setIncludeAgentMessages(
				settings.batchExportIncludeAgentMessages ?? false,
			);
			setIncludeSubagents(settings.batchExportIncludeSubagents ?? false);
			setAsZip(settings.batchExportAsZip);
			setOrganization(settings.batchExportOrganization);
			setPathTemplate(settings.batchExportPathTemplate);
			setResult(null);
			setError(null);
			setProgress(null);
			setExporting(false);
		}
	}, [
		open,
		defaultDetailLevel,
		settings.batchExportDetailLevel,
		settings.batchExportIncludeTimestamps,
		settings.batchExportIncludeTokenStats,
		settings.batchExportIncludeReasoning,
		settings.batchExportIncludeAgentMessages,
		settings.batchExportIncludeSubagents,
		settings.batchExportAsZip,
		settings.batchExportOrganization,
		settings.batchExportPathTemplate,
	]);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			abortRef.current = null;
		};
	}, []);

	function handleCancel(): void {
		abortRef.current?.abort();
		abortRef.current = null;
		setExporting(false);
		setProgress(null);
		onOpenChange(false);
	}

	async function handleExport(): Promise<void> {
		if (sessionKeys.length === 0 || exporting) return;
		setError(null);
		if (
			organization === "custom" &&
			pathTemplate !== settings.batchExportPathTemplate
		) {
			updateSettings({ batchExportPathTemplate: pathTemplate });
		}
		let chosenDirectory: string | undefined;
		let useBrowserDownload = false;
		try {
			const picked = await api.chooseExportDirectory();
			if (picked.supported) {
				if (picked.cancelled || !picked.path) return;
				chosenDirectory = picked.path;
			} else {
				useBrowserDownload = true;
			}
		} catch {
			// Fallback to default server directory if dialog API is unavailable
		}

		const controller = new AbortController();
		abortRef.current = controller;
		setExporting(true);
		setProgress({ completed: 0, total: sessionKeys.length });
		try {
			const exported = await api.exportSessionsBatchStream({
				keys: sessionKeys,
				level,
				includeTimestamps,
				includeTokenStats,
				includeReasoning,
				includeAgentMessages,
				includeSubagents,
				directory: chosenDirectory,
				asZip,
				organization,
				pathTemplate: organization === "custom" ? pathTemplate : undefined,
				download: useBrowserDownload,
				signal: controller.signal,
				onProgress: (next) => setProgress(next),
			});
			setResult({ summary: exported, includeSubagents });
			const revealTarget = exported.outputPath || exported.directory;
			if (!useBrowserDownload && revealTarget) {
				void api.revealPath(revealTarget).catch(() => {});
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === "AbortError") {
				return;
			}
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (abortRef.current === controller) {
				abortRef.current = null;
			}
			setExporting(false);
		}
	}

	const count = sessionKeys.length;
	const formattedCount = formatNumber(count);
	const progressPercent =
		progress && progress.total > 0
			? Math.min(100, Math.round((progress.completed / progress.total) * 100))
			: 0;

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					handleCancel();
					return;
				}
				onOpenChange(nextOpen);
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{t("sessions.batchExportTitle")}</DialogTitle>
					<DialogDescription>
						{t("sessions.exportFilteredCount", {
							count,
							formatted: formattedCount,
						})}
					</DialogDescription>
				</DialogHeader>

				{result ? (
					<div className="space-y-3">
						<div className="text-[12px] font-medium">
							{result.includeSubagents || result.summary.filesWritten > count
								? result.summary.filesWritten > count
									? t("sessions.exportSuccessFilesWithSubagents", {
											count: result.summary.filesWritten,
											formatted: formatNumber(result.summary.filesWritten),
										})
									: t("sessions.exportSuccessFiles", {
											count: result.summary.filesWritten,
											formatted: formatNumber(result.summary.filesWritten),
										})
								: t("sessions.exportSuccessCount", {
										count: result.summary.filesWritten,
										formatted: formatNumber(result.summary.filesWritten),
									})}
						</div>
						{result.summary.skippedCount > 0 ? (
							<div className="text-[11px] text-muted-foreground">
								{t("sessions.exportSkippedCount", {
									count: result.summary.skippedCount,
									formatted: formatNumber(result.summary.skippedCount),
								})}
							</div>
						) : null}
						<div>
							<p className="text-[11px] text-muted-foreground">
								{t("common.savedTo")}
							</p>
							<p className="mt-1 select-text break-all font-mono text-[11px]">
								{result.summary.outputPath || result.summary.filename}
							</p>
						</div>
						{result.summary.warnings.length > 0 ? (
							<ScrollArea
								className="max-h-24 rounded-md bg-warning-surface"
								contentClassName="space-y-1 px-2.5 py-2 pr-3.5 text-[11px] text-warning"
							>
								{result.summary.warnings.map((warning, index) => (
									<div
										// biome-ignore lint/suspicious/noArrayIndexKey: warnings list is static per export result and may contain duplicates
										key={`${index}:${warning}`}
										className="select-text"
									>
										{warning}
									</div>
								))}
							</ScrollArea>
						) : null}
						<div className="flex items-center justify-end gap-2 pt-2">
							{result.summary.outputPath || result.summary.directory ? (
								<Button
									variant="outline"
									size="sm"
									onClick={() =>
										void api
											.revealPath(
												result.summary.outputPath || result.summary.directory,
											)
											.catch(() => {})
									}
								>
									<FolderOpen />
									{t("common.revealInFolder")}
								</Button>
							) : null}
							<Button size="sm" onClick={() => onOpenChange(false)}>
								{t("common.done")}
							</Button>
						</div>
					</div>
				) : (
					<div className="min-w-0 space-y-4">
						<DetailLevelSlider
							label={t("sessions.exportDetailLevel")}
							level={level}
							onChange={(next) => {
								setLevel(next);
								updateSettings({ batchExportDetailLevel: next });
							}}
						/>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-organization"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportOrganization")}
							</Label>
							<Select
								value={organization}
								onValueChange={(value) => {
									const next = value as BatchExportOrganization;
									setOrganization(next);
									updateSettings({ batchExportOrganization: next });
								}}
							>
								<SelectTrigger
									id="batch-export-organization"
									size="sm"
									className="w-[180px] text-[12px]"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									{ORGANIZATION_OPTIONS.map((item) => (
										<SelectItem key={item.value} value={item.value}>
											{t(item.labelKey)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>

						{organization === "custom" ? (
							<div className="space-y-2 rounded-xl bg-surface/65 p-3">
								<Label
									htmlFor="batch-export-path-template"
									className="text-[11px] font-medium text-muted-foreground"
								>
									{t("sessions.exportPathTemplate")}
								</Label>
								<Input
									id="batch-export-path-template"
									value={pathTemplate}
									onChange={(event) => setPathTemplate(event.target.value)}
									onBlur={() => {
										if (pathTemplate !== settings.batchExportPathTemplate) {
											updateSettings({
												batchExportPathTemplate: pathTemplate,
											});
										}
									}}
									placeholder="{harness}/{year}/{month}/{title}-{id}.md"
									className="h-8 font-mono text-[11px]"
								/>
								<div className="flex flex-wrap items-center gap-1">
									<span className="mr-1 text-[10px] text-muted-foreground">
										{t("sessions.exportTemplateTokens")}
									</span>
									{MAGIC_TOKENS.map((token) => (
										<button
											key={token}
											type="button"
											onClick={() => {
												const next =
													pathTemplate.endsWith("/") || !pathTemplate
														? `${pathTemplate}${token}`
														: `${pathTemplate}/${token}`;
												setPathTemplate(next);
												updateSettings({ batchExportPathTemplate: next });
											}}
											className="rounded-md bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
										>
											{token}
										</button>
									))}
								</div>
							</div>
						) : null}

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-timestamps"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportIncludeTimestamps")}
							</Label>
							<Switch
								id="batch-export-timestamps"
								checked={includeTimestamps}
								onCheckedChange={(checked) => {
									setIncludeTimestamps(checked);
									updateSettings({ batchExportIncludeTimestamps: checked });
								}}
								aria-label={t("sessions.exportIncludeTimestamps")}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-token-stats"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportIncludeTokenStats")}
							</Label>
							<Switch
								id="batch-export-token-stats"
								checked={includeTokenStats}
								onCheckedChange={(checked) => {
									setIncludeTokenStats(checked);
									updateSettings({ batchExportIncludeTokenStats: checked });
								}}
								aria-label={t("sessions.exportIncludeTokenStats")}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-reasoning"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportIncludeReasoning")}
							</Label>
							<Switch
								id="batch-export-reasoning"
								checked={includeReasoning}
								onCheckedChange={(checked) => {
									setIncludeReasoning(checked);
									updateSettings({ batchExportIncludeReasoning: checked });
								}}
								aria-label={t("sessions.exportIncludeReasoning")}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-agent-messages"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportIncludeAgentMessages")}
							</Label>
							<Switch
								id="batch-export-agent-messages"
								checked={includeAgentMessages}
								onCheckedChange={(checked) => {
									setIncludeAgentMessages(checked);
									updateSettings({ batchExportIncludeAgentMessages: checked });
								}}
								aria-label={t("sessions.exportIncludeAgentMessages")}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-subagents"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportIncludeSubagents")}
							</Label>
							<Switch
								id="batch-export-subagents"
								checked={includeSubagents}
								onCheckedChange={(checked) => {
									setIncludeSubagents(checked);
									updateSettings({ batchExportIncludeSubagents: checked });
								}}
								aria-label={t("sessions.exportIncludeSubagents")}
							/>
						</div>

						<div className="flex items-center justify-between gap-4">
							<Label
								htmlFor="batch-export-zip"
								className="text-[12px] font-normal text-muted-foreground"
							>
								{t("sessions.exportAsZip")}
							</Label>
							<Switch
								id="batch-export-zip"
								checked={asZip}
								onCheckedChange={(checked) => {
									setAsZip(checked);
									updateSettings({ batchExportAsZip: checked });
								}}
								aria-label={t("sessions.exportAsZip")}
							/>
						</div>

						{exporting && progress ? (
							<div className="min-w-0 space-y-1.5 pt-1">
								<div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-muted-foreground">
									<span className="min-w-0 flex-1 truncate">
										{progress.currentTitle || t("common.exporting")}
									</span>
									<span className="shrink-0 tabular">
										{formatNumber(progress.completed)} /{" "}
										{formatNumber(progress.total)} ({progressPercent}%)
									</span>
								</div>
								<div className="h-1.5 overflow-hidden rounded-full bg-muted">
									<div
										className="h-full bg-foreground transition-[width] duration-150"
										style={{ width: `${Math.max(4, progressPercent)}%` }}
									/>
								</div>
							</div>
						) : null}

						{error ? (
							<p className="select-text text-[12px] text-destructive">
								{error}
							</p>
						) : null}

						<div className="flex items-center justify-end gap-2 pt-2">
							<Button variant="outline" size="sm" onClick={handleCancel}>
								{t("common.cancel")}
							</Button>
							<Button
								size="sm"
								disabled={count === 0 || exporting}
								onClick={() => void handleExport()}
							>
								{exporting
									? t("common.exporting")
									: t("sessions.exportStart", {
											count,
											formatted: formattedCount,
										})}
							</Button>
						</div>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
