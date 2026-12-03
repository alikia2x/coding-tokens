import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	readSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import type {
	QuotaExtraUsage,
	QuotaProviderSnapshot,
	QuotaWindow,
} from "@shared/types";
import {
	buildQuotaSnapshot,
	decodeHtmlEntities,
	findLatestJetBrainsQuotaXml,
	readTextFileIfExists,
} from "../credentials";
import { buildQuotaWindow } from "../pace";
import { normalizeResetTime } from "../reset-time";
import type { QuotaProbeContext, QuotaProviderAdapter } from "../types";
import { createAdapterMeta, missingCredentialSnapshot } from "./helpers";

interface JetBrainsTariffQuota {
	current?: string | number;
	maximum?: string | number;
	available?: string | number;
}

interface JetBrainsQuotaInfo {
	type?: string;
	current?: string | number;
	maximum?: string | number;
	available?: string | number;
	tariffQuota?: JetBrainsTariffQuota;
	topUpQuota?: JetBrainsTariffQuota;
}

interface JetBrainsNextRefill {
	type?: string;
	next?: string | number;
}

interface ParsedJetBrainsCandidate {
	timestampMs: number;
	planName: string | null;
	used: number;
	maximum: number;
	resetsAt: number | null;
	topUp: {
		used: number | null;
		maximum: number | null;
		available: number | null;
	} | null;
}

const JETBRAINS_TOPUP_SCALE = 100_000;
const MAX_IDEA_LOG_TAIL_BYTES = 2 * 1024 * 1024;
const QUOTA_LOG_MARKER = "QuotaManager2Impl - New quota state is: ";
const REFILL_LOG_MARKER = "QuotaManager2Impl - New quota refill state is: ";
const JUNIE_QUOTA_MARKER = "quota_update:";
const DISABLED_ASSISTANT_MARKER =
	"Error(exception=com.intellij.ml.llm.core.AIAssistantForbiddenException";

const NUM_RE = "([0-9]+(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)";
const DETAILS_RE = `QuotaDetails\\(current=${NUM_RE},\\s*maximum=${NUM_RE},\\s*available=${NUM_RE}\\)`;
const LEGACY_QUOTA_REGEX = new RegExp(
	`^Available\\(current=${NUM_RE},\\s*maximum=${NUM_RE},\\s*until=([^,)\\s]+),\\s*tariffQuota=${DETAILS_RE}(?:,\\s*topUpQuota=${DETAILS_RE})?\\)$`,
);
const JBAI_DETAILS_RE = `Details\\(current=${NUM_RE},\\s*maximum=${NUM_RE},\\s*available=${NUM_RE}\\)`;
const JBAI_QUOTA_REGEX = new RegExp(
	`^Available\\(quota=JbaiQuota\\(license=[^,()]*,\\s*current=${NUM_RE},\\s*maximum=${NUM_RE},\\s*quotaID=JbaiQuotaId\\([^()]*\\),\\s*until=([^,)\\s]+),\\s*tariffQuota=${JBAI_DETAILS_RE}(?:,\\s*topUpQuota=${JBAI_DETAILS_RE})?\\)\\)$`,
);
const LEGACY_REFILL_REGEX = new RegExp(
	`^Known\\(next=([^,)\\s]+),\\s*tariff=QuotaRefillInfoTariff\\(amount=${NUM_RE},\\s*duration=([^,)\\s]+)\\)\\)$`,
);
const JBAI_REFILL_REGEX = new RegExp(
	`^Known\\(refill=JbaiQuotaRefill\\(tariff=JbaiQuotaTariff\\(amount=${NUM_RE},\\s*period=([^,)\\s]+)\\),\\s*next=([^,)\\s]+),\\s*last=[^,)\\s]+\\)\\)$`,
);
const LOG_TIMESTAMP_REGEX =
	/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2}),(\d{3})/;

const meta = createAdapterMeta("jetbrains");

function toNum(v: unknown): number | null {
	if (typeof v === "number") {
		return Number.isFinite(v) ? v : null;
	}
	if (typeof v === "string" && v.trim() !== "") {
		const n = Number(v.trim());
		return Number.isFinite(n) ? n : null;
	}
	if (v && typeof v === "object" && "amount" in v) {
		return toNum((v as { amount?: unknown }).amount);
	}
	return null;
}

function extractOptionValue(xml: string, name: string): string | null {
	const regex = new RegExp(
		`<option\\b[^>]*\\bname=["']${name}["'][^>]*\\bvalue=["']([^"']*)["']`,
		"i",
	);
	const match = regex.exec(xml);
	if (match?.[1]) {
		return decodeHtmlEntities(match[1]);
	}
	const altRegex = new RegExp(
		`<option\\b[^>]*\\bvalue=["']([^"']*)["'][^>]*\\bname=["']${name}["']`,
		"i",
	);
	const altMatch = altRegex.exec(xml);
	return altMatch?.[1] ? decodeHtmlEntities(altMatch[1]) : null;
}

function parseLogTimestampMs(line: string): number | null {
	const match = LOG_TIMESTAMP_REGEX.exec(line);
	if (!match) {
		return null;
	}
	const year = Number(match[1]);
	const month = Number(match[2]) - 1;
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = Number(match[6]);
	const ms = Number(match[7]);
	const date = new Date(year, month, day, hour, minute, second, ms);
	const time = date.getTime();
	return Number.isFinite(time) ? time : null;
}

function readLogTail(filePath: string): string | null {
	if (!existsSync(filePath)) {
		return null;
	}
	let fd: number | null = null;
	try {
		const st = statSync(filePath);
		if (!st.isFile() || st.size <= 0) {
			return null;
		}
		const readLen = Math.min(st.size, MAX_IDEA_LOG_TAIL_BYTES);
		const offset = st.size - readLen;
		const buffer = Buffer.alloc(readLen);
		fd = openSync(filePath, "r");
		const bytesRead = readSync(fd, buffer, 0, readLen, offset);
		if (bytesRead <= 0) {
			return null;
		}
		let slice = buffer.subarray(0, bytesRead);
		if (offset > 0) {
			const firstNewline = slice.indexOf(0x0a);
			if (firstNewline >= 0) {
				slice = slice.subarray(firstNewline + 1);
			}
		}
		return slice.toString("utf8");
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// Ignore close error
			}
		}
	}
}

function parseTopUp(
	rawMax: number | null,
	rawAvail: number | null,
	rawCurrent: number | null,
): ParsedJetBrainsCandidate["topUp"] {
	if (rawMax === null && rawAvail === null) {
		return null;
	}
	if (rawMax !== null && rawMax <= 0) {
		return null;
	}
	const scaledMax = rawMax !== null ? rawMax / JETBRAINS_TOPUP_SCALE : null;
	const scaledAvail =
		rawAvail !== null ? rawAvail / JETBRAINS_TOPUP_SCALE : null;
	const scaledUsed =
		rawCurrent !== null
			? rawCurrent / JETBRAINS_TOPUP_SCALE
			: scaledMax !== null && scaledAvail !== null
				? Math.max(0, scaledMax - scaledAvail)
				: null;
	return {
		used: scaledUsed,
		maximum: scaledMax,
		available: scaledAvail,
	};
}

function parseQuotaLineFromLog(
	line: string,
	nowMs: number,
): ParsedJetBrainsCandidate | null {
	const markerIdx = line.indexOf(QUOTA_LOG_MARKER);
	if (markerIdx < 0) {
		return null;
	}
	const timestampMs = parseLogTimestampMs(line);
	if (timestampMs === null) {
		return null;
	}
	const state = line.slice(markerIdx + QUOTA_LOG_MARKER.length).trim();
	const match = LEGACY_QUOTA_REGEX.exec(state) ?? JBAI_QUOTA_REGEX.exec(state);
	if (!match) {
		return null;
	}
	const until = normalizeResetTime(match[3], nowMs);
	const tariffCurrent = toNum(match[4]);
	const tariffMax = toNum(match[5]);
	const tariffAvail = toNum(match[6]);
	if (tariffMax === null || tariffMax <= 0) {
		return null;
	}
	const used =
		tariffCurrent !== null
			? tariffCurrent
			: tariffAvail !== null
				? Math.max(0, tariffMax - tariffAvail)
				: null;
	if (used === null) {
		return null;
	}
	const topUpCurrent = toNum(match[7]);
	const topUpMax = toNum(match[8]);
	const topUpAvail = toNum(match[9]);
	return {
		timestampMs,
		planName: "Available",
		used,
		maximum: tariffMax,
		resetsAt: until,
		topUp: parseTopUp(topUpMax, topUpAvail, topUpCurrent),
	};
}

function parseJunieQuotaLineFromLog(
	line: string,
	nowMs: number,
): ParsedJetBrainsCandidate | null {
	const markerIdx = line.indexOf(JUNIE_QUOTA_MARKER);
	if (markerIdx < 0) {
		return null;
	}
	const timestampMs = parseLogTimestampMs(line);
	if (timestampMs === null) {
		return null;
	}
	const jsonText = line.slice(markerIdx + JUNIE_QUOTA_MARKER.length).trim();
	try {
		const parsed = JSON.parse(jsonText) as {
			until?: string | number;
			tariffQuota?: {
				current?: unknown;
				maximum?: unknown;
				available?: unknown;
			};
			topUpQuota?: {
				current?: unknown;
				maximum?: unknown;
				available?: unknown;
			};
		};
		const tariff = parsed.tariffQuota;
		if (!tariff) {
			return null;
		}
		const maximum = toNum(tariff.maximum);
		const current = toNum(tariff.current);
		const available = toNum(tariff.available);
		if (maximum === null || maximum <= 0) {
			return null;
		}
		const used =
			current !== null
				? current
				: available !== null
					? Math.max(0, maximum - available)
					: null;
		if (used === null) {
			return null;
		}
		const topUp = parsed.topUpQuota
			? parseTopUp(
					toNum(parsed.topUpQuota.maximum),
					toNum(parsed.topUpQuota.available),
					toNum(parsed.topUpQuota.current),
				)
			: null;
		return {
			timestampMs,
			planName: "Available",
			used,
			maximum,
			resetsAt: normalizeResetTime(parsed.until, nowMs),
			topUp,
		};
	} catch {
		return null;
	}
}

function parseRefillLineFromLog(line: string, nowMs: number): number | null {
	const markerIdx = line.indexOf(REFILL_LOG_MARKER);
	if (markerIdx < 0) {
		return null;
	}
	const state = line.slice(markerIdx + REFILL_LOG_MARKER.length).trim();
	const legacy = LEGACY_REFILL_REGEX.exec(state);
	if (legacy?.[1]) {
		return normalizeResetTime(legacy[1], nowMs);
	}
	const jbai = JBAI_REFILL_REGEX.exec(state);
	if (jbai?.[3]) {
		return normalizeResetTime(jbai[3], nowMs);
	}
	return null;
}

export function parseJetBrainsIdeaLogContent(
	content: string,
	nowMs: number,
): ParsedJetBrainsCandidate | null {
	const lines = content.split(/\r?\n/);
	let quota: ParsedJetBrainsCandidate | null = null;
	let refillResetsAt: number | null = null;
	let foundRefill = false;

	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i] ?? "";
		if (!line) {
			continue;
		}
		if (line.includes(QUOTA_LOG_MARKER + DISABLED_ASSISTANT_MARKER)) {
			continue;
		}
		const isQuotaLine = line.includes(QUOTA_LOG_MARKER);
		const isJunieLine = !isQuotaLine && line.includes(JUNIE_QUOTA_MARKER);
		if (isQuotaLine || isJunieLine) {
			const parsed = isQuotaLine
				? parseQuotaLineFromLog(line, nowMs)
				: parseJunieQuotaLineFromLog(line, nowMs);
			if (!parsed) {
				if (quota === null) {
					// Latest quota state is non-Available (Unknown/Error): do not resurrect older entries
					return null;
				}
				break;
			}
			if (quota === null) {
				quota = parsed;
			}
		} else if (!foundRefill && line.includes(REFILL_LOG_MARKER)) {
			foundRefill = true;
			refillResetsAt = parseRefillLineFromLog(line, nowMs);
		}
		if (quota !== null && foundRefill) {
			break;
		}
	}

	if (!quota) {
		return null;
	}
	return {
		...quota,
		resetsAt: refillResetsAt ?? quota.resetsAt,
	};
}

function discoverIdeaLogPaths(ctx: QuotaProbeContext): string[] {
	const home = ctx.platformPaths.getHomeDir();
	const vendorLogRoots: string[] = [];
	const logSubpath =
		ctx.platform === "darwin" ? ["idea.log"] : ["log", "idea.log"];

	if (ctx.platform === "darwin") {
		vendorLogRoots.push(
			join(home, "Library", "Logs", "JetBrains"),
			join(home, "Library", "Logs", "Google"),
		);
	} else if (ctx.platform === "linux") {
		const cacheBase = ctx.env.XDG_CACHE_HOME?.trim() || join(home, ".cache");
		vendorLogRoots.push(
			join(cacheBase, "JetBrains"),
			join(cacheBase, "Google"),
		);
	}

	const logPaths: string[] = [];
	for (const vendorRoot of vendorLogRoots) {
		if (!existsSync(vendorRoot)) {
			continue;
		}
		let entries: string[] = [];
		try {
			entries = readdirSync(vendorRoot);
		} catch {
			continue;
		}
		for (const entry of entries) {
			const candidate = join(vendorRoot, entry, ...logSubpath);
			if (existsSync(candidate)) {
				logPaths.push(candidate);
			}
		}
	}
	return logPaths;
}

async function parseXmlCandidate(
	xmlPath: string,
	nowMs: number,
): Promise<ParsedJetBrainsCandidate | null> {
	const xml = await readTextFileIfExists(xmlPath);
	if (!xml) {
		return null;
	}
	const quotaInfoRaw = extractOptionValue(xml, "quotaInfo");
	if (!quotaInfoRaw) {
		return null;
	}

	let quotaInfo: JetBrainsQuotaInfo;
	try {
		const parsed = JSON.parse(quotaInfoRaw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			return null;
		}
		quotaInfo = parsed as JetBrainsQuotaInfo;
	} catch {
		return null;
	}

	const rawType = quotaInfo.type?.trim() ?? null;
	const normalizedType = rawType?.toLowerCase() ?? "";
	if (normalizedType === "error") {
		return null;
	}

	const tariff = quotaInfo.tariffQuota ?? quotaInfo;
	const maximum = toNum(tariff.maximum);
	const available = toNum(tariff.available);
	const current = toNum(tariff.current);
	const used =
		current !== null
			? current
			: maximum !== null && available !== null
				? Math.max(0, maximum - available)
				: null;

	// Never treat Unknown / empty XML with zero numeric quota fields as valid
	if (maximum === null || maximum <= 0 || used === null) {
		return null;
	}

	let resetsAt: number | null = null;
	const nextRefillRaw = extractOptionValue(xml, "nextRefill");
	if (nextRefillRaw) {
		try {
			const refill = JSON.parse(nextRefillRaw) as JetBrainsNextRefill;
			resetsAt = normalizeResetTime(refill.next, nowMs);
		} catch {
			// Ignore malformed nextRefill
		}
	}

	let mtimeMs = 0;
	try {
		mtimeMs = statSync(xmlPath).mtimeMs;
	} catch {
		mtimeMs = 0;
	}

	const topUp = quotaInfo.topUpQuota
		? parseTopUp(
				toNum(quotaInfo.topUpQuota.maximum),
				toNum(quotaInfo.topUpQuota.available),
				toNum(quotaInfo.topUpQuota.current),
			)
		: null;

	return {
		timestampMs: mtimeMs,
		planName: normalizedType === "unknown" ? null : rawType,
		used,
		maximum,
		resetsAt,
		topUp,
	};
}

export const jetbrainsAdapter: QuotaProviderAdapter = {
	...meta,
	async probe(ctx: QuotaProbeContext): Promise<QuotaProviderSnapshot> {
		const dirs = ctx.platformPaths.getJetBrainsConfigDirs?.() ?? [];
		const xmlPath = findLatestJetBrainsQuotaXml(dirs);
		const xmlCandidate = xmlPath
			? await parseXmlCandidate(xmlPath, ctx.nowMs)
			: null;

		let bestLogCandidate: ParsedJetBrainsCandidate | null = null;
		for (const logPath of discoverIdeaLogPaths(ctx)) {
			const tail = readLogTail(logPath);
			if (!tail) {
				continue;
			}
			const entry = parseJetBrainsIdeaLogContent(tail, ctx.nowMs);
			if (
				entry &&
				(bestLogCandidate === null ||
					entry.timestampMs > bestLogCandidate.timestampMs)
			) {
				bestLogCandidate = entry;
			}
		}

		let chosen: ParsedJetBrainsCandidate | null = null;
		if (xmlCandidate && bestLogCandidate) {
			chosen =
				bestLogCandidate.timestampMs > xmlCandidate.timestampMs
					? {
							...bestLogCandidate,
							planName: xmlCandidate.planName ?? bestLogCandidate.planName,
						}
					: xmlCandidate;
		} else {
			chosen = xmlCandidate ?? bestLogCandidate;
		}

		if (!chosen) {
			return missingCredentialSnapshot(meta, ctx.nowMs);
		}

		const windows: QuotaWindow[] = [
			buildQuotaWindow({
				id: "ai_credits",
				label: "AI Credits",
				usedAmount: chosen.used,
				limitAmount: chosen.maximum,
				windowMinutes: 43_200,
				resetsAt: chosen.resetsAt,
				unit: "credits",
				isPrimary: true,
				nowMs: ctx.nowMs,
			}),
		];

		let extraUsage: QuotaExtraUsage | null = null;
		if (chosen.topUp) {
			extraUsage = {
				enabled: true,
				usedAmount: chosen.topUp.used,
				limitAmount: chosen.topUp.maximum,
				remainingAmount: chosen.topUp.available,
				currency: null,
				unit: "credits",
				label: "Top-up credits",
			};
		}

		return buildQuotaSnapshot(
			meta,
			{
				credentialStatus: "valid",
				fetchStatus: "ok",
				authSource: "credential_file",
				planName: chosen.planName,
				windows,
				extraUsage,
			},
			ctx.nowMs,
		);
	},
};
