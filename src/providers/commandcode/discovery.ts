import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { PlatformPathService } from "../../platform/paths";
import { defaultPlatformPathService } from "../../platform/paths";
import {
	normalizedCwd,
	objectOrEmpty,
	parseJsonl,
	textOrNull,
	timestampMs,
	walkFiles,
} from "../../util";
import type {
	CatalogMetadataEntry,
	CatalogMetadataOptions,
	CatalogMetadataResult,
	SessionDiscoveryItem,
} from "../types";

export function getCommandCodeProjectsRoot(
	paths: PlatformPathService = defaultPlatformPathService,
): string {
	const resolved = paths.resolveHarnessPaths("commandcode");
	const root = resolved[0] ?? path.join(paths.getHomeDir(), ".commandcode");
	return path.join(root, "projects");
}

export function getCommandCodeSessionFiles(
	paths: PlatformPathService = defaultPlatformPathService,
): string[] {
	const projectsRoot = getCommandCodeProjectsRoot(paths);
	if (!existsSync(projectsRoot)) return [];

	let projectDirs: string[] = [];
	try {
		projectDirs = readdirSync(projectsRoot, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => path.join(projectsRoot, entry.name));
	} catch {
		return [];
	}

	return projectDirs.flatMap((projectDir) =>
		walkFiles(
			projectDir,
			(_filePath, name) =>
				name.endsWith(".jsonl") &&
				!name.endsWith(".checkpoints.jsonl") &&
				!name.endsWith(".prompts.jsonl"),
		),
	);
}

export async function discoverCommandCodeSessions(
	paths: PlatformPathService,
): Promise<SessionDiscoveryItem[]> {
	const files = getCommandCodeSessionFiles(paths);
	const items: SessionDiscoveryItem[] = [];

	for (const filePath of files) {
		try {
			const stat = statSync(filePath);
			let sessionId = path.basename(filePath, ".jsonl");
			let cwd: string | null = null;

			try {
				const content = readFileSync(filePath, "utf8");
				const rows = parseJsonl(content);
				const header = rows
					.map(objectOrEmpty)
					.find((row) => row.type === "session");
				if (header) {
					sessionId = textOrNull(header.id) ?? sessionId;
					cwd = normalizedCwd(header.cwd) ?? null;
				}
			} catch {
				// fallback
			}

			items.push({
				sessionId,
				harness: "commandcode",
				filePath,
				mtimeMs: stat.mtimeMs,
				sizeBytes: stat.size,
				cwd,
			});
		} catch {
			// skip unreadable
		}
	}

	return items;
}

export function readCommandCodeCatalogMetadata(
	paths: PlatformPathService,
	options?: CatalogMetadataOptions,
): CatalogMetadataResult {
	const entries: CatalogMetadataEntry[] = [];
	const warnings: string[] = [];
	const files: string[] = [];

	if (options?.targetFiles && options.targetFiles.size > 0) {
		for (const filePath of options.targetFiles) {
			if (existsSync(filePath)) files.push(filePath);
		}
	} else {
		files.push(...getCommandCodeSessionFiles(paths));
	}

	for (const filePath of files) {
		try {
			const text = readFileSync(filePath, "utf8");
			const newline = text.indexOf("\n");
			const firstLine = newline >= 0 ? text.slice(0, newline) : text;
			const header = objectOrEmpty(JSON.parse(firstLine));
			if (header.type !== "session") continue;
			const sessionId =
				textOrNull(header.id) ?? path.basename(filePath, ".jsonl");
			if (
				options?.targetSessionIds &&
				!options.targetSessionIds.has(sessionId)
			) {
				continue;
			}
			let metadataTitle: string | null = null;
			try {
				const meta = objectOrEmpty(
					JSON.parse(
						readFileSync(filePath.replace(/\.jsonl$/u, ".meta.json"), "utf8"),
					),
				);
				metadataTitle = textOrNull(meta.title);
			} catch {
				// Older sessions may not have a metadata sidecar.
			}
			entries.push({
				sessionId,
				title: metadataTitle ?? textOrNull(header.title),
				cwd: normalizedCwd(header.cwd),
				startedAt: timestampMs(header.timestamp),
				source: { kind: "file", path: filePath },
			});
		} catch (error) {
			warnings.push(
				`Command Code: could not read session metadata (${String(error)})`,
			);
		}
	}

	return { entries, warnings };
}
