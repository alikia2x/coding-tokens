import { createHash } from "node:crypto";
import { statSync } from "node:fs";

export const INDEX_VERSION = 12;

const SQLITE_FILE_EXT_RE = /\.(?:db|sqlite|sqlite3|vscdb)$/iu;

function singleFileStamp(filePath: string): string {
	try {
		const stat = statSync(filePath);
		return `${filePath}:${stat.mtimeMs}:${stat.size}`;
	} catch {
		return `${filePath}:missing`;
	}
}

export function stampFile(filePath: string): string {
	const base = singleFileStamp(filePath);
	if (!SQLITE_FILE_EXT_RE.test(filePath)) return base;
	let wal = "";
	let shm = "";
	try {
		const walStat = statSync(`${filePath}-wal`);
		wal = `|wal:${walStat.mtimeMs}:${walStat.size}`;
	} catch {}
	try {
		const shmStat = statSync(`${filePath}-shm`);
		shm = `|shm:${shmStat.mtimeMs}:${shmStat.size}`;
	} catch {}
	return `${base}${wal}${shm}`;
}

export function hashFiles(files: string[]): string {
	const hash = createHash("sha256");
	for (const file of [...files].sort()) {
		hash.update(stampFile(file));
	}
	return hash.digest("hex");
}

export function computeFilesFingerprint(
	files: string[],
	version = INDEX_VERSION,
): string {
	return `v${version}:${files.length}:${hashFiles(files)}`;
}
