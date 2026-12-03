const EPOCH_MS_THRESHOLD = 1e12;
const EPOCH_SEC_THRESHOLD = 1e9;

export function normalizeResetTime(
	value: unknown,
	nowMs: number = Date.now(),
): number | null {
	if (value === null || value === undefined || value === "") {
		return null;
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value <= 0) {
			return null;
		}
		if (value >= EPOCH_MS_THRESHOLD) {
			return Math.round(value);
		}
		if (value >= EPOCH_SEC_THRESHOLD) {
			return Math.round(value * 1000);
		}
		return Math.round(nowMs + value * 1000);
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) {
			return null;
		}
		if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
			const numeric = Number(trimmed);
			return normalizeResetTime(numeric, nowMs);
		}
		if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
			const parsed = Date.parse(`${trimmed.replace(" ", "T")}Z`);
			return Number.isNaN(parsed) ? null : parsed;
		}
		if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
			const parsed = Date.parse(`${trimmed}T00:00:00Z`);
			return Number.isNaN(parsed) ? null : parsed;
		}
		const durationMatch =
			/^(?:(\d+(?:\.\d+)?)d)?\s*(?:(\d+(?:\.\d+)?)h)?\s*(?:(\d+(?:\.\d+)?)m)?\s*(?:(\d+(?:\.\d+)?)s)?$/i.exec(
				trimmed,
			);
		if (
			durationMatch &&
			(durationMatch[1] ||
				durationMatch[2] ||
				durationMatch[3] ||
				durationMatch[4])
		) {
			const days = Number(durationMatch[1] ?? 0);
			const hours = Number(durationMatch[2] ?? 0);
			const minutes = Number(durationMatch[3] ?? 0);
			const seconds = Number(durationMatch[4] ?? 0);
			const totalMs =
				(((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
			return totalMs > 0 ? Math.round(nowMs + totalMs) : null;
		}
		const parsed = Date.parse(trimmed);
		return Number.isNaN(parsed) ? null : parsed;
	}
	return null;
}

export function normalizeDurationSeconds(
	seconds: unknown,
	nowMs: number = Date.now(),
): number | null {
	if (typeof seconds === "string" && /^-?\d+(?:\.\d+)?$/.test(seconds.trim())) {
		return normalizeDurationSeconds(Number(seconds.trim()), nowMs);
	}
	if (
		typeof seconds !== "number" ||
		!Number.isFinite(seconds) ||
		seconds <= 0
	) {
		return null;
	}
	return Math.round(nowMs + seconds * 1000);
}

export function normalizeDurationMs(
	ms: unknown,
	nowMs: number = Date.now(),
): number | null {
	if (typeof ms === "string" && /^-?\d+(?:\.\d+)?$/.test(ms.trim())) {
		return normalizeDurationMs(Number(ms.trim()), nowMs);
	}
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
		return null;
	}
	return Math.round(nowMs + ms);
}
