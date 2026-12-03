import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useResolvedRange } from "~/lib/hooks";
import { useRefreshData } from "~/lib/queries";
import { useAppStore } from "~/lib/store";
import { rangeQueryString } from "~/lib/time-range";
import type { TranslationKey } from "./i18n";

export function isMacOS(): boolean {
	if (typeof navigator === "undefined") return true;
	return /Mac|iPhone|iPad|iPod/iu.test(
		navigator.platform || navigator.userAgent,
	);
}

export function modKeyLabel(): string {
	return isMacOS() ? "⌘" : "Ctrl";
}

export interface ShortcutEntry {
	id: string;
	keys: string[];
	label: TranslationKey;
}

export interface ShortcutGroup {
	id: "navigation" | "workspace" | "search" | "general";
	label: TranslationKey;
	items: ShortcutEntry[];
}

export function getShortcutGroups(): ShortcutGroup[] {
	const mod = modKeyLabel();
	return [
		{
			id: "navigation",
			label: "shortcuts.group.navigation",
			items: [
				{ id: "nav-overview", keys: [mod, "1"], label: "nav.overview" },
				{ id: "nav-explore", keys: [mod, "2"], label: "nav.explore" },
				{ id: "nav-sessions", keys: [mod, "3"], label: "common.sessions" },
				{ id: "nav-projects", keys: [mod, "4"], label: "common.projects" },
				{ id: "nav-models", keys: [mod, "5"], label: "common.models" },
				{ id: "nav-harnesses", keys: [mod, "6"], label: "common.harnesses" },
				{ id: "nav-quotas", keys: [mod, "7"], label: "nav.quotas" },
				{ id: "nav-settings", keys: [mod, ","], label: "shortcuts.settings" },
				{ id: "nav-back", keys: [mod, "["], label: "shortcuts.navBack" },
				{ id: "nav-forward", keys: [mod, "]"], label: "shortcuts.navForward" },
				{
					id: "nav-toggle-sidebar",
					keys: [mod, "B"],
					label: "shortcuts.toggleSidebar",
				},
			],
		},
		{
			id: "workspace",
			label: "shortcuts.group.workspace",
			items: [
				{
					id: "ws-session-list",
					keys: ["["],
					label: "workspace.toggleSessionList",
				},
				{
					id: "ws-inspector",
					keys: ["]"],
					label: "workspace.toggleInspector",
				},
				{
					id: "ws-expand-all",
					keys: [mod, "⇧", "E"],
					label: "shortcuts.expandCollapseAll",
				},
			],
		},
		{
			id: "search",
			label: "shortcuts.group.search",
			items: [
				{
					id: "search-palette",
					keys: [mod, "K"],
					label: "shortcuts.commandPalette",
				},
				{ id: "search-find", keys: [mod, "F"], label: "shortcuts.findInPage" },
				{ id: "search-focus", keys: ["/"], label: "shortcuts.focusSearch" },
				{
					id: "search-next-match",
					keys: [mod, "G"],
					label: "shortcuts.nextMatch",
				},
				{
					id: "search-prev-match",
					keys: [mod, "⇧", "G"],
					label: "shortcuts.prevMatch",
				},
				{ id: "search-next-turn", keys: ["j"], label: "shortcuts.nextTurn" },
				{
					id: "search-prev-turn",
					keys: ["k"],
					label: "shortcuts.previousTurn",
				},
				{
					id: "search-escape",
					keys: ["Esc"],
					label: "shortcuts.closeOrClear",
				},
			],
		},
		{
			id: "general",
			label: "shortcuts.group.general",
			items: [
				{ id: "gen-refresh", keys: [mod, "R"], label: "status.refresh" },
				{
					id: "gen-theme",
					keys: [mod, "⇧", "L"],
					label: "shortcuts.toggleTheme",
				},
				{ id: "gen-help", keys: ["?"], label: "shortcuts.title" },
			],
		},
	];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = getShortcutGroups();

const routes = [
	"/",
	"/explore",
	"/sessions",
	"/projects",
	"/models",
	"/harnesses",
	"/quotas",
];

function isSessionDetailPath(pathname: string): boolean {
	return /^\/sessions\/[^/]+\/[^/]+/u.test(pathname);
}

function isTyping(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	return Boolean(
		target.closest("input, textarea, select, [contenteditable='true']"),
	);
}

function focusSearch(): boolean {
	const input = document.querySelector<HTMLInputElement>("[data-search-input]");
	if (!input) return false;
	input.focus();
	input.select();
	return true;
}

export function useAppShortcuts(): {
	helpOpen: boolean;
	setHelpOpen: (open: boolean) => void;
} {
	const navigate = useNavigate();
	const location = useLocation();
	const pathnameRef = useRef(location.pathname);
	pathnameRef.current = location.pathname;
	const refresh = useRefreshData();
	const mutateRefresh = refresh.mutate;
	const range = useResolvedRange();
	const rangeQueryRef = useRef(rangeQueryString(range));
	rangeQueryRef.current = rangeQueryString(range);
	const [helpOpen, setHelpOpen] = useState(false);

	useEffect(() => {
		const onEscape = () => setHelpOpen(false);
		window.addEventListener("coding-tokens:escape", onEscape);
		return () => window.removeEventListener("coding-tokens:escape", onEscape);
	}, []);

	useEffect(() => {
		function onKeyDown(event: KeyboardEvent): void {
			const meta = event.metaKey || event.ctrlKey;
			const key = event.key.toLowerCase();
			if (
				(meta && !event.altKey && !event.shiftKey && event.key === "[") ||
				(!meta &&
					event.altKey &&
					!event.shiftKey &&
					!isTyping(event.target) &&
					event.key === "ArrowLeft")
			) {
				event.preventDefault();
				navigate(-1);
				return;
			}
			if (
				(meta && !event.altKey && !event.shiftKey && event.key === "]") ||
				(!meta &&
					event.altKey &&
					!event.shiftKey &&
					!isTyping(event.target) &&
					event.key === "ArrowRight")
			) {
				event.preventDefault();
				navigate(1);
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && event.key === ",") {
				event.preventDefault();
				const query = rangeQueryRef.current;
				navigate(query ? `/settings?${query}` : "/settings");
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "b") {
				event.preventDefault();
				window.dispatchEvent(new Event("coding-tokens:toggle-nav"));
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "k") {
				event.preventDefault();
				window.dispatchEvent(new Event("coding-tokens:search"));
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "r") {
				event.preventDefault();
				mutateRefresh();
				return;
			}
			if (meta && !event.altKey && event.shiftKey && key === "l") {
				event.preventDefault();
				window.dispatchEvent(new Event("coding-tokens:cycle-theme"));
				return;
			}
			if (meta && !event.altKey && event.shiftKey && key === "e") {
				if (isSessionDetailPath(pathnameRef.current)) {
					event.preventDefault();
					window.dispatchEvent(new Event("coding-tokens:toggle-expand-all"));
				}
				return;
			}
			if (meta && !event.altKey && key === "g") {
				if (isSessionDetailPath(pathnameRef.current)) {
					event.preventDefault();
					window.dispatchEvent(
						new Event(
							event.shiftKey
								? "coding-tokens:find-prev"
								: "coding-tokens:find-next",
						),
					);
				}
				return;
			}
			if (meta && !event.altKey && !event.shiftKey && key === "f") {
				event.preventDefault();
				if (!focusSearch()) {
					const onDetail = isSessionDetailPath(pathnameRef.current);
					window.dispatchEvent(
						new Event(onDetail ? "coding-tokens:find" : "coding-tokens:search"),
					);
				}
				return;
			}
			if (
				meta &&
				!event.altKey &&
				!event.shiftKey &&
				/^[1-7]$/u.test(event.key)
			) {
				const index = Number(event.key) - 1;
				const route = routes[index];
				if (route) {
					event.preventDefault();
					const query = rangeQueryRef.current;
					navigate(query ? `${route}?${query}` : route);
				}
				return;
			}
			if (!meta && !event.altKey && event.key === "Escape") {
				if (!event.defaultPrevented) {
					window.dispatchEvent(new Event("coding-tokens:escape"));
				}
				return;
			}
			if (!meta && !event.altKey && !isTyping(event.target) && key === "/") {
				event.preventDefault();
				if (!focusSearch())
					window.dispatchEvent(new Event("coding-tokens:search"));
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				!isTyping(event.target) &&
				event.key === "["
			) {
				if (/^\/sessions/u.test(pathnameRef.current)) {
					event.preventDefault();
					useAppStore.getState().toggleLeftSidebar();
				}
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				!isTyping(event.target) &&
				event.key === "]"
			) {
				if (isSessionDetailPath(pathnameRef.current)) {
					event.preventDefault();
					useAppStore.getState().toggleInspector();
				}
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				!event.shiftKey &&
				!isTyping(event.target) &&
				key === "j"
			) {
				if (isSessionDetailPath(pathnameRef.current)) {
					event.preventDefault();
					window.dispatchEvent(new Event("coding-tokens:turn-next"));
				}
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				!event.shiftKey &&
				!isTyping(event.target) &&
				key === "k"
			) {
				if (isSessionDetailPath(pathnameRef.current)) {
					event.preventDefault();
					window.dispatchEvent(new Event("coding-tokens:turn-prev"));
				}
				return;
			}
			if (
				!meta &&
				!event.altKey &&
				!isTyping(event.target) &&
				event.key === "?"
			) {
				event.preventDefault();
				setHelpOpen(true);
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [navigate, mutateRefresh]);

	return { helpOpen, setHelpOpen };
}

export const shortcuts: Array<{ keys: string; label: TranslationKey }> =
	SHORTCUT_GROUPS.flatMap((group) =>
		group.items.map((item) => ({
			keys: item.keys.join(" "),
			label: item.label,
		})),
	);
