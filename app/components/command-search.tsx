import { isSessionIdMatch, parseSearchQuery } from "@shared/search";
import type { HarnessName } from "@shared/types";
import { HARNESS_LABELS } from "@shared/types";
import { cn } from "cn";
import { FolderKanban, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { HarnessDot } from "~/components/harness-badge";
import { Highlight } from "~/components/highlight";
import { Button } from "~/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "~/components/ui/command";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { formatCost, formatSmartDate } from "~/lib/format";
import { useDebouncedValue, useResolvedRange } from "~/lib/hooks";
import { type TranslationKey, useT } from "~/lib/i18n";
import { localizeLabel } from "~/lib/labels";
import { useSearch } from "~/lib/queries";
import { useSettings } from "~/lib/settings";
import {
	sessionsPath as buildSessionsPath,
	rangeQueryString,
	UNKNOWN_PROJECT_KEY,
} from "~/lib/time-range";
import { modKeyLabel } from "~/lib/use-app-shortcuts";

type SearchCategory = "all" | "sessions" | "projects" | "models" | "harnesses";

const categories: Array<{ id: SearchCategory; label: TranslationKey }> = [
	{ id: "all", label: "common.all" },
	{ id: "sessions", label: "common.sessions" },
	{ id: "projects", label: "common.projects" },
	{ id: "models", label: "common.models" },
	{ id: "harnesses", label: "common.harnesses" },
];

const pages: Array<{ path: string; label: TranslationKey }> = [
	{ path: "/", label: "nav.overview" },
	{ path: "/explore", label: "nav.explore" },
	{ path: "/sessions", label: "common.sessions" },
	{ path: "/projects", label: "common.projects" },
	{ path: "/models", label: "common.models" },
	{ path: "/harnesses", label: "common.harnesses" },
	{ path: "/quotas", label: "nav.quotas" },
];

export function CommandSearch({
	variant = "icon",
	tooltipSide = "right",
	expanded = false,
}: {
	variant?: "icon" | "pill";
	tooltipSide?: "top" | "right" | "bottom" | "left";
	expanded?: boolean;
}) {
	const t = useT();
	const shortcutLabel = `${modKeyLabel()} K`;
	const openSearch = () => {
		window.dispatchEvent(new Event("coding-tokens:search"));
	};

	if (variant === "pill") {
		return (
			<button
				type="button"
				onClick={openSearch}
				className="inline-flex h-8 select-none items-center gap-2 rounded-lg bg-surface/85 px-2.5 text-[12px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
				aria-label={t("common.search")}
			>
				<Search className="size-3.5" />
				<span className="hidden lg:inline">{t("common.search")}</span>
				<kbd className="hidden rounded-md bg-card px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground shadow-2xs lg:inline">
					{shortcutLabel}
				</kbd>
			</button>
		);
	}

	if (expanded) {
		return (
			<Button
				type="button"
				variant="ghost"
				size="sm"
				onClick={openSearch}
				aria-label={t("common.search")}
				className="h-8.5 w-full justify-start gap-2.5 px-2.5 text-[13px] font-normal select-none"
			>
				<Search className="size-4 shrink-0" />
				<span className="min-w-0 flex-1 truncate text-left">
					{t("common.search")}
				</span>
				<kbd className="shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
					{shortcutLabel}
				</kbd>
			</Button>
		);
	}

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					onClick={openSearch}
					aria-label={t("common.search")}
				>
					<Search />
				</Button>
			</TooltipTrigger>
			<TooltipContent side={tooltipSide} className="flex items-center gap-2">
				<span>{t("common.search")}</span>
				<kbd className="rounded bg-tooltip-foreground/15 px-1 py-0.5 font-mono text-[10px] leading-none">
					{shortcutLabel}
				</kbd>
			</TooltipContent>
		</Tooltip>
	);
}

export function CommandSearchDialog() {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState<SearchCategory>("all");
	const [composing, setComposing] = useState(false);
	const { settings } = useSettings();
	const settledQuery = composing ? "" : query;
	const debounced = useDebouncedValue(settledQuery, 350);
	const search = useSearch(
		debounced,
		open && !composing,
		settings.includeInternal,
	);
	const navigate = useNavigate();
	const parsed = useMemo(() => parseSearchQuery(debounced), [debounced]);
	const t = useT();
	const range = useResolvedRange();
	const rangeQuery = rangeQueryString(range);

	useEffect(() => {
		const toggleSearch = () => {
			setOpen((prev) => {
				if (prev) {
					setQuery("");
					setCategory("all");
					setComposing(false);
					return false;
				}
				return true;
			});
		};
		const onEscape = () => {
			setOpen(false);
			setQuery("");
			setCategory("all");
			setComposing(false);
		};
		window.addEventListener("coding-tokens:search", toggleSearch);
		window.addEventListener("coding-tokens:escape", onEscape);
		return () => {
			window.removeEventListener("coding-tokens:search", toggleSearch);
			window.removeEventListener("coding-tokens:escape", onEscape);
		};
	}, []);

	function close(): void {
		setOpen(false);
		setQuery("");
		setCategory("all");
		setComposing(false);
	}

	function go(path: string): void {
		navigate(path.includes("?") ? path : `${path}?${rangeQuery}`);
		close();
	}

	const data = search.data;
	const showSessions = category === "all" || category === "sessions";
	const showProjects = category === "all" || category === "projects";
	const showModels = category === "all" || category === "models";
	const showHarnesses = category === "all" || category === "harnesses";
	const showPages = category === "all";

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) close();
				else setOpen(true);
			}}
		>
			<DialogContent
				showCloseButton={false}
				className="top-[14%] max-w-[640px] translate-y-0 gap-0 overflow-hidden rounded-2xl border border-border bg-popover/95 p-0 shadow-2xl backdrop-blur-md"
			>
				<DialogHeader className="sr-only">
					<DialogTitle>{t("common.search")}</DialogTitle>
					<DialogDescription>{t("search.description")}</DialogDescription>
				</DialogHeader>
				<Command shouldFilter={false} loop className="bg-transparent">
					<CommandInput
						value={query}
						onValueChange={setQuery}
						onCompositionStart={() => setComposing(true)}
						onCompositionEnd={() => setComposing(false)}
						placeholder={t("search.placeholder")}
						autoFocus
					/>
					<CommandList className="max-h-[400px] p-1.5">
						{search.isFetching && !data ? (
							<div className="px-3 py-8 text-center text-[12px] text-muted-foreground">
								{t("search.searching")}
							</div>
						) : null}
						<CommandEmpty>
							{search.isFetching ? t("search.searching") : t("empty.results")}
						</CommandEmpty>
						{showSessions && data?.sessions.length ? (
							<CommandGroup heading={t("common.sessions")}>
								{data.sessions.map((session) => {
									const matchedById =
										isSessionIdMatch(session, debounced) ||
										parsed.filters.id.length > 0;
									return (
										<CommandItem
											key={session.key}
											value={session.key}
											onSelect={() => {
												const find =
													!matchedById && parsed.terms[0]
														? `?find=${encodeURIComponent(parsed.terms[0])}`
														: "";
												navigate(
													`/sessions/${session.harness}/${encodeURIComponent(session.sessionId)}${find}`,
												);
												close();
											}}
											className="items-start gap-2.5 rounded-lg py-2"
										>
											<HarnessDot
												harness={session.harness}
												className="mt-1.5"
											/>
											<div className="min-w-0 flex-1">
												<div className="truncate text-[13px] font-medium text-foreground">
													<Highlight
														text={localizeLabel(t, session.title)}
														terms={parsed.terms}
													/>
												</div>
												<div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
													<span className="truncate">
														{localizeLabel(t, session.projectName)}
													</span>
													<span className="shrink-0 opacity-75">
														{HARNESS_LABELS[session.harness]}
													</span>
												</div>
												{matchedById ? (
													<div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
														<Highlight
															text={session.sessionId}
															terms={[...parsed.terms, ...parsed.filters.id]}
														/>
													</div>
												) : null}
												{session.snippet ? (
													<div className="mt-1 truncate text-[11px] text-muted-foreground/90">
														<Highlight
															text={session.snippet}
															terms={parsed.terms}
														/>
													</div>
												) : null}
											</div>
											<div className="flex shrink-0 flex-col items-end gap-0.5 pt-0.5 text-[11px] text-muted-foreground tabular">
												<span>{formatCost(session.costUsd)}</span>
												<span className="text-[10px] opacity-80">
													{formatSmartDate(session.lastActivityAt)}
												</span>
											</div>
										</CommandItem>
									);
								})}
							</CommandGroup>
						) : null}
						{showProjects && data?.projects.length ? (
							<CommandGroup heading={t("common.projects")}>
								{data.projects.map((project) => (
									<CommandItem
										key={project.cwd ?? project.name}
										value={`project-${project.cwd ?? project.name}`}
										onSelect={() =>
											go(
												buildSessionsPath(range, {
													project: project.cwd ?? UNKNOWN_PROJECT_KEY,
												}),
											)
										}
										className="rounded-lg py-2"
									>
										<FolderKanban className="size-3.5 shrink-0 text-muted-foreground" />
										<div className="min-w-0 flex-1">
											<div className="truncate text-[13px] font-medium">
												<Highlight
													text={localizeLabel(t, project.name)}
													terms={parsed.terms}
												/>
											</div>
											{project.cwd ? (
												<div className="truncate font-mono text-[10.5px] text-muted-foreground">
													{project.cwd}
												</div>
											) : null}
										</div>
										<span className="tabular text-[11px] text-muted-foreground">
											{formatCost(project.costUsd)}
										</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
						{showModels && data?.models.length ? (
							<CommandGroup heading={t("common.models")}>
								{data.models.map((model) => (
									<CommandItem
										key={model.model}
										value={`model-${model.model}`}
										onSelect={() =>
											go(buildSessionsPath(range, { model: model.model }))
										}
										className="rounded-lg py-2"
									>
										<div className="min-w-0 flex-1 truncate text-[13px] font-medium">
											<Highlight text={model.model} terms={parsed.terms} />
										</div>
										<span className="tabular text-[11px] text-muted-foreground">
											{formatCost(model.costUsd)}
										</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
						{showHarnesses && data?.harnesses.length ? (
							<CommandGroup heading={t("common.harnesses")}>
								{data.harnesses.map((harness) => (
									<CommandItem
										key={harness.harness}
										value={`harness-${harness.harness}`}
										onSelect={() =>
											go(
												buildSessionsPath(range, {
													harness: harness.harness as HarnessName,
												}),
											)
										}
										className="rounded-lg py-2"
									>
										<HarnessDot harness={harness.harness} />
										<span className="flex-1 text-[13px] font-medium">
											{HARNESS_LABELS[harness.harness]}
										</span>
										<span className="tabular text-[11px] text-muted-foreground">
											{formatCost(harness.costUsd)}
										</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
						{showPages ? (
							<>
								<CommandSeparator />
								<CommandGroup heading={t("search.pages")}>
									{pages.map((page) => (
										<CommandItem
											key={page.path}
											value={`page-${page.path}`}
											onSelect={() => go(page.path)}
											className="rounded-lg"
										>
											<span className="text-[13px]">{t(page.label)}</span>
										</CommandItem>
									))}
								</CommandGroup>
							</>
						) : null}
					</CommandList>
					<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-2.5 py-2 select-none">
						<div className="flex flex-wrap items-center gap-1">
							{categories.map((item) => (
								<button
									key={item.id}
									type="button"
									onClick={() => setCategory(item.id)}
									className={cn(
										"rounded-md px-2 py-1 text-[11.5px] transition-colors",
										category === item.id
											? "bg-tab-active font-medium text-foreground ring-1 ring-border shadow-xs"
											: "text-muted-foreground hover:bg-hover hover:text-foreground",
									)}
								>
									{t(item.label)}
								</button>
							))}
						</div>
						<kbd className="hidden rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
							Esc
						</kbd>
					</div>
				</Command>
			</DialogContent>
		</Dialog>
	);
}
