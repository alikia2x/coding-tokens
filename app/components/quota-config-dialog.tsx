import {
	QUOTA_PROVIDER_IDS,
	type QuotaProviderConfig,
	type QuotaProviderId,
	type QuotaProviderSnapshot,
} from "@shared/types";
import { cn } from "cn";
import {
	KeyRound,
	PanelTop,
	Search,
	SlidersHorizontal,
	Trash2,
	X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MenuBarSettingsPanel } from "~/components/settings/resident-tray-section";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { useT } from "~/lib/i18n";
import { useImportCodexBarHistory, useUpdateQuotaConfig } from "~/lib/queries";
import { isMacOS } from "~/lib/use-app-shortcuts";
import { QuotaBrandMark } from "./quota-brand-mark";
import {
	QUOTA_PROVIDER_META,
	QUOTA_REGIONS,
	type QuotaProviderMeta,
	type QuotaRegion,
} from "./quota-format";

export type QuotaConfigTab = "providers" | "menubar";

interface ProviderRowItem {
	meta: QuotaProviderMeta;
	cfg: QuotaProviderConfig;
}

export function CodexBarImport({ compact = false }: { compact?: boolean }) {
	const t = useT();
	const mutation = useImportCodexBarHistory();
	const statusText = mutation.isPending
		? t("quotas.popover.refreshing")
		: mutation.isError
			? t("quotas.importFailed")
			: mutation.data
				? mutation.data.inserted === 0 && mutation.data.duplicates > 0
					? t("quotas.importUpToDate")
					: t("quotas.imported", { count: mutation.data.inserted })
				: null;

	return (
		<div
			className={cn("flex flex-wrap items-center", compact ? "gap-2" : "gap-3")}
		>
			<Button
				type="button"
				variant="outline"
				size="sm"
				disabled={mutation.isPending}
				onClick={() => mutation.mutate()}
			>
				{t("quotas.importCodexBar")}
			</Button>
			{statusText ? (
				<span
					role="status"
					className={cn(
						"text-xs",
						mutation.isError ? "text-destructive" : "text-muted-foreground",
					)}
				>
					{statusText}
				</span>
			) : null}
		</div>
	);
}
export function QuotaConfigDialog({
	open,
	onOpenChange,
	configs,
	snapshots,
	initialProviderId,
	initialTab = "providers",
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	configs: readonly QuotaProviderConfig[];
	snapshots?: readonly QuotaProviderSnapshot[];
	initialProviderId?: QuotaProviderId | null;
	initialTab?: QuotaConfigTab;
}) {
	const t = useT();
	const updateConfig = useUpdateQuotaConfig();
	const [activeTab, setActiveTab] = useState<QuotaConfigTab>(
		initialProviderId ? "providers" : initialTab,
	);
	const [query, setQuery] = useState("");
	const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
	const [expandedKeys, setExpandedKeys] = useState<Set<QuotaProviderId>>(
		() => new Set(),
	);
	const [savingProviderId, setSavingProviderId] =
		useState<QuotaProviderId | null>(null);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const rowRefs = useRef<
		Partial<Record<QuotaProviderId, HTMLDivElement | null>>
	>({});

	useEffect(() => {
		if (!open) {
			setQuery("");
			setKeyInputs({});
			setExpandedKeys(new Set());
			setSavingProviderId(null);
			setErrorMessage(null);
			return;
		}
		setActiveTab(initialProviderId ? "providers" : initialTab);
		if (initialProviderId) {
			const meta = QUOTA_PROVIDER_META[initialProviderId];
			if (meta?.supportsManualKey) {
				setExpandedKeys(new Set([initialProviderId]));
			}
			const frame = window.requestAnimationFrame(() => {
				rowRefs.current[initialProviderId]?.scrollIntoView({
					block: "nearest",
					behavior: "smooth",
				});
			});
			return () => window.cancelAnimationFrame(frame);
		}
	}, [open, initialProviderId, initialTab]);

	const configMap = useMemo(
		() => new Map(configs.map((cfg) => [cfg.providerId, cfg])),
		[configs],
	);

	const { builtinRows, optionalRows } = useMemo(() => {
		const trimmed = query.trim().toLowerCase();
		const list: ProviderRowItem[] = QUOTA_PROVIDER_IDS.map((providerId) => {
			const meta = QUOTA_PROVIDER_META[providerId];
			const cfg = configMap.get(providerId) ?? {
				providerId,
				enabled: meta.tier === "builtin",
				hasManualKey: false,
			};
			return {
				meta,
				cfg,
			};
		});

		const filtered = trimmed
			? list.filter(
					({ meta }) =>
						meta.displayName.toLowerCase().includes(trimmed) ||
						meta.id.toLowerCase().includes(trimmed),
				)
			: list;

		const sortByDisplayName = (left: ProviderRowItem, right: ProviderRowItem) =>
			left.meta.displayName.localeCompare(right.meta.displayName);

		return {
			builtinRows: filtered
				.filter((item) => item.meta.tier === "builtin")
				.sort(sortByDisplayName),
			optionalRows: filtered
				.filter((item) => item.meta.tier === "optional")
				.sort(sortByDisplayName),
		};
	}, [configMap, query]);

	function setKeyExpanded(providerId: QuotaProviderId, expanded: boolean) {
		setExpandedKeys((prev) => {
			const next = new Set(prev);
			if (expanded) next.add(providerId);
			else next.delete(providerId);
			return next;
		});
	}

	async function handleToggleEnabled(
		item: ProviderRowItem,
		enabled: boolean,
	): Promise<void> {
		setErrorMessage(null);
		setSavingProviderId(item.meta.id);
		try {
			await updateConfig.mutateAsync({ providerId: item.meta.id, enabled });
			if (
				enabled &&
				item.meta.tier === "optional" &&
				item.meta.supportsManualKey &&
				!item.cfg.hasManualKey
			) {
				setKeyExpanded(item.meta.id, true);
			} else if (!enabled) {
				setKeyExpanded(item.meta.id, false);
			}
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		} finally {
			setSavingProviderId(null);
		}
	}

	async function handleRegionChange(
		providerId: QuotaProviderId,
		region: QuotaRegion,
	): Promise<void> {
		setErrorMessage(null);
		setSavingProviderId(providerId);
		try {
			await updateConfig.mutateAsync({ providerId, region });
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		} finally {
			setSavingProviderId(null);
		}
	}

	async function handleSaveKey(providerId: QuotaProviderId): Promise<void> {
		const raw = (keyInputs[providerId] ?? "").trim();
		if (!raw) return;
		setErrorMessage(null);
		setSavingProviderId(providerId);
		try {
			await updateConfig.mutateAsync({
				providerId,
				enabled: true,
				apiKey: raw,
			});
			setKeyInputs((prev) => ({ ...prev, [providerId]: "" }));
			setKeyExpanded(providerId, false);
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		} finally {
			setSavingProviderId(null);
		}
	}

	async function handleClearKey(providerId: QuotaProviderId): Promise<void> {
		setErrorMessage(null);
		setSavingProviderId(providerId);
		try {
			await updateConfig.mutateAsync({
				providerId,
				apiKey: null,
			});
			setKeyInputs((prev) => ({ ...prev, [providerId]: "" }));
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : String(error));
		} finally {
			setSavingProviderId(null);
		}
	}

	function renderRow(item: ProviderRowItem) {
		const { meta, cfg } = item;
		const draftKey = keyInputs[meta.id] ?? "";
		const isBusy = savingProviderId === meta.id;
		const isFocused = initialProviderId === meta.id;
		const isKeyOpen =
			meta.supportsManualKey && cfg.enabled && expandedKeys.has(meta.id);
		const regions = meta.supportedRegions ?? QUOTA_REGIONS;
		const currentRegion = regions.includes(cfg.region as QuotaRegion)
			? (cfg.region as QuotaRegion)
			: (regions[0] ?? "global");

		return (
			<div
				key={meta.id}
				ref={(node) => {
					rowRefs.current[meta.id] = node;
				}}
				className={cn(
					"space-y-2.5 px-3 py-3 transition-colors",
					isFocused && "bg-surface/55",
				)}
			>
				<div className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<QuotaBrandMark providerId={meta.id} />
						<div className="min-w-0">
							<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
								<span className="truncate text-[13px] font-medium text-foreground">
									{meta.displayName}
								</span>
								{cfg.hasManualKey ? (
									<span className="inline-flex items-center gap-1 text-[11px] text-success">
										<KeyRound className="size-3 shrink-0" />
										<span className="font-mono text-[10.5px]">
											{cfg.maskedKey || t("quotas.keySaved")}
										</span>
									</span>
								) : null}
							</div>
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-2">
						{meta.supportsManualKey && cfg.enabled && !isKeyOpen ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								disabled={isBusy}
								onClick={() => setKeyExpanded(meta.id, true)}
							>
								<KeyRound className="size-3" />
								<span>
									{cfg.hasManualKey
										? t("quotas.replaceKey")
										: t("quotas.setKey")}
								</span>
							</Button>
						) : null}

						{meta.supportsManualKey && cfg.hasManualKey && !isKeyOpen ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										disabled={isBusy}
										onClick={() => void handleClearKey(meta.id)}
										aria-label={t("quotas.clearKey")}
										className="text-muted-foreground hover:text-destructive"
									>
										<Trash2 className="size-3.5" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("quotas.clearKey")}</TooltipContent>
							</Tooltip>
						) : null}

						{meta.supportsRegion && cfg.enabled ? (
							<Select
								value={currentRegion}
								onValueChange={(value) =>
									void handleRegionChange(meta.id, value as QuotaRegion)
								}
								disabled={isBusy}
							>
								<SelectTrigger size="sm" className="w-[108px] text-[11.5px]">
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									{regions.map((region) => (
										<SelectItem key={region} value={region}>
											{t(`quotas.region.${region}`)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : null}

						<Switch
							checked={cfg.enabled}
							disabled={isBusy}
							onCheckedChange={(checked) =>
								void handleToggleEnabled(item, checked)
							}
							aria-label={meta.displayName}
						/>
					</div>
				</div>

				{isKeyOpen ? (
					<div className="flex items-center gap-2 pl-6.5">
						<Input
							type="password"
							autoComplete="off"
							value={draftKey}
							onChange={(event) =>
								setKeyInputs((prev) => ({
									...prev,
									[meta.id]: event.target.value,
								}))
							}
							onKeyDown={(event) => {
								if (event.key === "Enter" && draftKey.trim() && !isBusy) {
									event.preventDefault();
									void handleSaveKey(meta.id);
								} else if (event.key === "Escape") {
									event.stopPropagation();
									setKeyExpanded(meta.id, false);
								}
							}}
							placeholder={
								cfg.hasManualKey
									? t("quotas.replaceKeyPlaceholder")
									: t("quotas.enterKeyPlaceholder")
							}
							className="h-8 flex-1 text-[12px]"
						/>
						<Button
							type="button"
							variant="subtle"
							size="sm"
							disabled={!draftKey.trim() || isBusy}
							onClick={() => void handleSaveKey(meta.id)}
						>
							{t("quotas.saveKey")}
						</Button>
						{cfg.hasManualKey ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										disabled={isBusy}
										onClick={() => void handleClearKey(meta.id)}
										aria-label={t("quotas.clearKey")}
										className="text-muted-foreground hover:text-destructive"
									>
										<Trash2 className="size-3.5" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("quotas.clearKey")}</TooltipContent>
							</Tooltip>
						) : null}
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									disabled={isBusy}
									onClick={() => setKeyExpanded(meta.id, false)}
									aria-label={t("common.cancel")}
								>
									<X className="size-3.5" />
								</Button>
							</TooltipTrigger>
							<TooltipContent>{t("common.cancel")}</TooltipContent>
						</Tooltip>
					</div>
				) : null}
			</div>
		);
	}

	const hasNoResults = builtinRows.length === 0 && optionalRows.length === 0;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] flex-col gap-3.5 sm:max-w-[600px]">
				<DialogHeader>
					<DialogTitle className="text-[15px]">
						{t("quotas.configTitle")}
					</DialogTitle>
					<DialogDescription>
						{activeTab === "menubar"
							? t("settings.tray.subtitle")
							: t("quotas.configDescription")}
					</DialogDescription>
				</DialogHeader>

				<Tabs
					value={activeTab}
					onValueChange={(value) => setActiveTab(value as QuotaConfigTab)}
					className="flex min-h-0 flex-1 flex-col gap-3"
				>
					<TabsList className="grid w-full grid-cols-2">
						<TabsTrigger value="providers">
							<SlidersHorizontal className="size-3.5" />
							<span>{t("quotas.tab.providers")}</span>
						</TabsTrigger>
						<TabsTrigger value="menubar">
							<PanelTop className="size-3.5" />
							<span>{t("quotas.tab.menuBar")}</span>
						</TabsTrigger>
					</TabsList>

					<TabsContent
						value="providers"
						className="mt-0 flex min-h-0 flex-1 flex-col gap-3"
					>
						<div className="relative">
							<Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder={t("quotas.searchProviders")}
								className="h-8.5 rounded-xl border-0 bg-surface/85 pl-8.5 pr-8 text-[12.5px] shadow-none"
							/>
							{query ? (
								<Tooltip>
									<TooltipTrigger asChild>
										<button
											type="button"
											onClick={() => setQuery("")}
											aria-label={t("common.clear")}
											className="absolute top-1.5 right-2 inline-flex size-5.5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
										>
											<X className="size-3.5" />
										</button>
									</TooltipTrigger>
									<TooltipContent>{t("common.clear")}</TooltipContent>
								</Tooltip>
							) : null}
						</div>

						{errorMessage ? (
							<div className="select-text rounded-lg bg-destructive-surface px-3 py-2 text-[12px] text-destructive">
								{errorMessage}
							</div>
						) : null}

						<ScrollArea className="min-h-0 flex-1 pr-2" overflow="y">
							{hasNoResults ? (
								<p className="py-10 text-center text-[12.5px] text-muted-foreground">
									{t("empty.results")}
								</p>
							) : (
								<div className="space-y-4">
									{builtinRows.length > 0 ? (
										<div>
											<div className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
												{t("quotas.group.builtin")}
											</div>
											<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80">
												{builtinRows.map(renderRow)}
											</div>
										</div>
									) : null}

									{optionalRows.length > 0 ? (
										<div>
											<div className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
												{t("quotas.group.optional")}
											</div>
											<div className="divide-y divide-border-subtle/70 rounded-xl border border-border-subtle/80">
												{optionalRows.map(renderRow)}
											</div>
										</div>
									) : null}
								</div>
							)}
						</ScrollArea>
						{isMacOS() ? (
							<div className="border-t border-border-subtle/70 pt-3">
								<CodexBarImport />
							</div>
						) : null}
					</TabsContent>

					<TabsContent
						value="menubar"
						className="mt-0 flex min-h-0 flex-1 flex-col"
					>
						<ScrollArea className="min-h-0 flex-1 pr-2" overflow="y">
							<MenuBarSettingsPanel snapshots={snapshots} />
						</ScrollArea>
					</TabsContent>
				</Tabs>
			</DialogContent>
		</Dialog>
	);
}
