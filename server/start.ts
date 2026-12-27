import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { DesktopPopoverAction } from "@shared/types";
import type { PageZoomAction } from "@shared/zoom";
import { handleApi } from "./api";
import { type DesktopUpdateBridge, store } from "./data/store";

export interface StartServerOptions {
	port?: number;
	fallbackPortZero?: boolean;
	hostname?: string;
	staticDir?: string;
	development?: boolean;
	dbPath?: string;
	desktopPlatform?: string;
	deferStartMs?: number;
	useIndexWorker?: boolean;
	pickDirectory?: () => Promise<string | null>;
	revealPath?: (targetPath: string) => void | Promise<void>;
	openExternal?: (url: string) => void | Promise<void>;
	updateController?: DesktopUpdateBridge;
	toggleWindowMaximize?: () => void;
	getPageZoom?: () => number;
	setPageZoom?: (action: PageZoomAction, level?: number) => number;
	onPopoverAction?: (action: DesktopPopoverAction) => void;
}

const contentTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".woff2": "font/woff2",
	".ico": "image/x-icon",
};

function isRegularFile(filePath: string): boolean {
	try {
		return existsSync(filePath) && statSync(filePath).isFile();
	} catch {
		return false;
	}
}

function safeFile(
	staticDir: string,
	pathname: string,
): { path: string | null; badRequest?: boolean } {
	if (pathname.includes("\0")) return { path: null, badRequest: true };
	if (pathname === "/" || pathname === "")
		return { path: path.join(staticDir, "index.html") };
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return { path: null, badRequest: true };
	}
	if (decoded.includes("\0")) return { path: null, badRequest: true };
	const resolved = path.resolve(staticDir, `.${decoded}`);
	if (!resolved.startsWith(`${path.resolve(staticDir)}${path.sep}`))
		return { path: null };
	return { path: resolved };
}

async function serveStatic(
	request: Request,
	url: URL,
	staticDir: string,
): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD")
		return new Response("Method not allowed", { status: 405 });
	const { path: filePath, badRequest } = safeFile(staticDir, url.pathname);
	if (badRequest) {
		return new Response("Bad request", { status: 400 });
	}
	const fallback = path.join(staticDir, "index.html");
	if (!isRegularFile(fallback)) {
		return new Response(
			"Coding Tokens is not built yet. Run `bun run build` and start the server again.",
			{ status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } },
		);
	}
	if (!filePath || !isRegularFile(filePath)) {
		if (
			(filePath && existsSync(filePath)) ||
			path.extname(url.pathname) ||
			url.pathname.startsWith("/assets/")
		)
			return new Response("Not found", { status: 404 });
		const index = Bun.file(fallback);
		return new Response(request.method === "HEAD" ? null : index, {
			headers: {
				"Content-Type": contentTypes[".html"] as string,
				"Cache-Control": "no-cache",
			},
		});
	}
	const isHashedAsset = url.pathname.startsWith("/assets/");
	const file = Bun.file(filePath);
	return new Response(request.method === "HEAD" ? null : file, {
		headers: {
			"Content-Type":
				contentTypes[path.extname(filePath)] ?? "application/octet-stream",
			"Cache-Control": isHashedAsset
				? "public, max-age=31536000, immutable"
				: "no-cache",
		},
	});
}

export function startServer(options: StartServerOptions = {}) {
	const port = options.port ?? 4317;
	const hostname = options.hostname ?? "127.0.0.1";
	const staticDir =
		options.staticDir ?? path.join(import.meta.dir, "..", "dist");
	store.configure({
		dbPath: options.dbPath,
		desktopPlatform: options.desktopPlatform,
		useIndexWorker: options.useIndexWorker,
		pickDirectory: options.pickDirectory,
		revealPath: options.revealPath,
		openExternal: options.openExternal,
		updateController: options.updateController,
	});
	const apiOptions =
		options.toggleWindowMaximize ||
		options.getPageZoom ||
		options.setPageZoom ||
		options.onPopoverAction
			? {
					toggleWindowMaximize: options.toggleWindowMaximize,
					getPageZoom: options.getPageZoom,
					setPageZoom: options.setPageZoom,
					onPopoverAction: options.onPopoverAction,
				}
			: undefined;
	const serveOptions = {
		hostname,
		development: options.development ?? process.env.NODE_ENV !== "production",
		async fetch(request: Request) {
			const url = new URL(request.url);
			if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
				return handleApi(request, url, apiOptions);
			}
			return serveStatic(request, url, staticDir);
		},
		error(error: Error) {
			console.error(error);
			return new Response(JSON.stringify({ error: "Internal server error" }), {
				status: 500,
				headers: { "Content-Type": "application/json; charset=utf-8" },
			});
		},
	};
	let server: ReturnType<typeof Bun.serve>;
	try {
		server = Bun.serve({ ...serveOptions, port });
	} catch (error) {
		if (!options.fallbackPortZero || port === 0) throw error;
		server = Bun.serve({ ...serveOptions, port: 0 });
	}
	const deferMs = options.deferStartMs ?? 0;
	setTimeout(() => {
		void store.start();
	}, deferMs);
	return { server, port: server.port, hostname, staticDir };
}
