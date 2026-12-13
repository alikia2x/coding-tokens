import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { QUOTA_PROVIDER_IDS, type QuotaProviderId } from "@shared/types";

export const TRAY_ICON_RETINA_SIZE = 36;
export const TRAY_ICON_1X_SIZE = 18;
export const TRAY_ICON_NON_MAC_SIZE = 32;

export const DEFAULT_TRAY_ICON_CACHE_DIR = join(
	tmpdir(),
	"coding-tokens-tray-icons",
);

const CANONICAL_SIZE = 36;
const BAR_X = 3;
const BAR_WIDTH = 30;
const STROKE_WIDTH = 2;
const SUPERSAMPLE = 4;

interface BarGeometry {
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
	readonly r: number;
}

interface BarRenderSpec extends BarGeometry {
	readonly fillWidthPx: number;
	readonly trackFillAlpha: number;
	readonly trackOutlineAlpha: number;
	readonly fillAlpha: number;
}

const DUAL_PRIMARY_BAR: BarGeometry = {
	x: BAR_X,
	y: 5,
	w: BAR_WIDTH,
	h: 12,
	r: 6,
};

const DUAL_SECONDARY_BAR: BarGeometry = {
	x: BAR_X,
	y: 23,
	w: BAR_WIDTH,
	h: 8,
	r: 4,
};

const SINGLE_PRIMARY_BAR: BarGeometry = {
	x: BAR_X,
	y: 6,
	w: BAR_WIDTH,
	h: 16,
	r: 8,
};

const SINGLE_SECONDARY_BAR: BarGeometry = {
	x: BAR_X,
	y: 26,
	w: BAR_WIDTH,
	h: 6,
	r: 3,
};

const PNG_SIGNATURE = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

const writtenIconPaths = new Set<string>();

export interface TrayMeterIconOptions {
	primaryRemaining: number | null;
	secondaryRemaining: number | null;
	stale?: boolean;
	size?: number;
	template?: boolean;
	darkModeTint?: boolean;
	rgb?: readonly [number, number, number];
}

export interface EnsureTrayMeterIconOptions extends TrayMeterIconOptions {
	cacheDir?: string;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

export function quantizeMeterPercent(value: number | null): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.round(clamp(value, 0, 100));
}

function sourceOverAlpha(src: number, dst: number): number {
	return src + dst * (1 - src);
}

function sdRoundedRect(
	px: number,
	py: number,
	x: number,
	y: number,
	w: number,
	h: number,
	r: number,
): number {
	const cx = x + w * 0.5;
	const cy = y + h * 0.5;
	const hx = w * 0.5;
	const hy = h * 0.5;
	const cr = Math.min(r, hx, hy);
	const qx = Math.abs(px - cx) - (hx - cr);
	const qy = Math.abs(py - cy) - (hy - cr);
	const ox = Math.max(qx, 0);
	const oy = Math.max(qy, 0);
	return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - cr;
}

function buildBarSpecs(
	primaryRemaining: number | null,
	secondaryRemaining: number | null,
	stale: boolean,
): BarRenderSpec[] {
	const baseTrackFill = stale ? 0.18 : 0.28;
	const baseTrackOutline = stale ? 0.28 : 0.44;
	const baseFill = stale ? 0.55 : 1.0;

	const p = quantizeMeterPercent(primaryRemaining);
	const s = quantizeMeterPercent(secondaryRemaining);

	const makeActiveBar = (
		geom: BarGeometry,
		remaining: number,
	): BarRenderSpec => ({
		...geom,
		fillWidthPx: Math.round(BAR_WIDTH * clamp(remaining / 100, 0, 1)),
		trackFillAlpha: baseTrackFill,
		trackOutlineAlpha: baseTrackOutline,
		fillAlpha: baseFill,
	});

	if (p !== null && s === null) {
		return [
			makeActiveBar(SINGLE_PRIMARY_BAR, p),
			{
				...SINGLE_SECONDARY_BAR,
				fillWidthPx: 0,
				trackFillAlpha: baseTrackFill * 0.45,
				trackOutlineAlpha: baseTrackOutline * 0.45,
				fillAlpha: 0,
			},
		];
	}

	const emptyTrackFill = baseTrackFill * 0.45;
	const emptyTrackOutline = stale ? 0.28 : 0.45;

	const primarySpec: BarRenderSpec =
		p !== null
			? makeActiveBar(DUAL_PRIMARY_BAR, p)
			: {
					...DUAL_PRIMARY_BAR,
					fillWidthPx: 0,
					trackFillAlpha: emptyTrackFill,
					trackOutlineAlpha: emptyTrackOutline,
					fillAlpha: 0,
				};

	const secondarySpec: BarRenderSpec =
		s !== null
			? makeActiveBar(DUAL_SECONDARY_BAR, s)
			: {
					...DUAL_SECONDARY_BAR,
					fillWidthPx: 0,
					trackFillAlpha: emptyTrackFill,
					trackOutlineAlpha: emptyTrackOutline,
					fillAlpha: 0,
				};

	return [primarySpec, secondarySpec];
}

function resolveTintRgb(
	options: Pick<TrayMeterIconOptions, "template" | "darkModeTint" | "rgb">,
): readonly [number, number, number] {
	if (options.rgb) {
		return [
			Math.round(clamp(options.rgb[0], 0, 255)),
			Math.round(clamp(options.rgb[1], 0, 255)),
			Math.round(clamp(options.rgb[2], 0, 255)),
		];
	}
	if (options.template ?? true) {
		return [0, 0, 0];
	}
	return options.darkModeTint ? [244, 244, 245] : [24, 24, 27];
}

export function renderTrayMeterRgba(options: TrayMeterIconOptions): {
	width: number;
	height: number;
	rgba: Uint8Array;
} {
	const template = options.template ?? true;
	const size = Math.max(
		1,
		Math.round(
			options.size ??
				(template ? TRAY_ICON_RETINA_SIZE : TRAY_ICON_NON_MAC_SIZE),
		),
	);
	const stale = options.stale === true;
	const bars = buildBarSpecs(
		options.primaryRemaining,
		options.secondaryRemaining,
		stale,
	);
	const [r, g, b] = resolveTintRgb(options);

	const rgba = new Uint8Array(size * size * 4);
	const scale = CANONICAL_SIZE / size;
	const invSamples = 1 / (SUPERSAMPLE * SUPERSAMPLE);

	for (let iy = 0; iy < size; iy += 1) {
		for (let ix = 0; ix < size; ix += 1) {
			let alphaSum = 0;
			for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
				const py = (iy + (sy + 0.5) / SUPERSAMPLE) * scale;
				for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
					const px = (ix + (sx + 0.5) / SUPERSAMPLE) * scale;
					let sampleAlpha = 0;
					for (const bar of bars) {
						const dist = sdRoundedRect(
							px,
							py,
							bar.x,
							bar.y,
							bar.w,
							bar.h,
							bar.r,
						);
						if (dist <= 0) {
							sampleAlpha = sourceOverAlpha(bar.trackFillAlpha, sampleAlpha);
							if (dist >= -STROKE_WIDTH) {
								sampleAlpha = sourceOverAlpha(
									bar.trackOutlineAlpha,
									sampleAlpha,
								);
							}
							if (
								bar.fillAlpha > 0 &&
								bar.fillWidthPx > 0 &&
								px <= bar.x + bar.fillWidthPx
							) {
								sampleAlpha = sourceOverAlpha(bar.fillAlpha, sampleAlpha);
							}
						}
					}
					alphaSum += sampleAlpha;
				}
			}

			const offset = (iy * size + ix) * 4;
			const alphaByte = Math.round(clamp(alphaSum * invSamples, 0, 1) * 255);
			rgba[offset] = r;
			rgba[offset + 1] = g;
			rgba[offset + 2] = b;
			rgba[offset + 3] = alphaByte;
		}
	}

	return { width: size, height: size, rgba };
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		const byte = bytes[i] ?? 0;
		const entry = CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0;
		crc = entry ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function createPngChunk(type: string, data: Uint8Array): Uint8Array {
	const chunk = new Uint8Array(12 + data.length);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, data.length, false);
	chunk[4] = type.charCodeAt(0);
	chunk[5] = type.charCodeAt(1);
	chunk[6] = type.charCodeAt(2);
	chunk[7] = type.charCodeAt(3);
	chunk.set(data, 8);
	const crcInput = chunk.subarray(4, 8 + data.length);
	view.setUint32(8 + data.length, crc32(crcInput), false);
	return chunk;
}

export function encodeRgbaPng(
	width: number,
	height: number,
	rgba: Uint8Array,
): Uint8Array {
	const rowBytes = width * 4;
	if (rgba.length !== height * rowBytes) {
		throw new Error(
			`Invalid RGBA buffer length: expected ${height * rowBytes}, got ${rgba.length}`,
		);
	}

	const scanlines = new Uint8Array(height * (1 + rowBytes));
	for (let y = 0; y < height; y += 1) {
		const dstOffset = y * (1 + rowBytes);
		const srcOffset = y * rowBytes;
		scanlines[dstOffset] = 0;
		scanlines.set(
			rgba.subarray(srcOffset, srcOffset + rowBytes),
			dstOffset + 1,
		);
	}

	const ihdr = new Uint8Array(13);
	const ihdrView = new DataView(ihdr.buffer);
	ihdrView.setUint32(0, width, false);
	ihdrView.setUint32(4, height, false);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // color type: RGBA
	ihdr[10] = 0; // compression method
	ihdr[11] = 0; // filter method
	ihdr[12] = 0; // interlace method

	const compressed = deflateSync(scanlines);
	const idatBytes = new Uint8Array(
		compressed.buffer,
		compressed.byteOffset,
		compressed.byteLength,
	);

	const ihdrChunk = createPngChunk("IHDR", ihdr);
	const idatChunk = createPngChunk("IDAT", idatBytes);
	const iendChunk = createPngChunk("IEND", new Uint8Array(0));

	const totalLength =
		PNG_SIGNATURE.length +
		ihdrChunk.length +
		idatChunk.length +
		iendChunk.length;
	const output = new Uint8Array(totalLength);
	let offset = 0;
	output.set(PNG_SIGNATURE, offset);
	offset += PNG_SIGNATURE.length;
	output.set(ihdrChunk, offset);
	offset += ihdrChunk.length;
	output.set(idatChunk, offset);
	offset += idatChunk.length;
	output.set(iendChunk, offset);
	return output;
}

export function renderTrayMeterPng(options: TrayMeterIconOptions): Uint8Array {
	const { width, height, rgba } = renderTrayMeterRgba(options);
	return encodeRgbaPng(width, height, rgba);
}

export function getTrayMeterIconFilename(
	options: Pick<
		TrayMeterIconOptions,
		| "primaryRemaining"
		| "secondaryRemaining"
		| "stale"
		| "template"
		| "darkModeTint"
	>,
): string {
	const p = quantizeMeterPercent(options.primaryRemaining);
	const s = quantizeMeterPercent(options.secondaryRemaining);
	const state = options.stale ? "x" : "f";
	const pTag = p === null ? "n" : String(p);
	const sTag = s === null ? "n" : String(s);
	if (options.template ?? true) {
		return `meter-p${pTag}-s${sTag}-${state}Template@2x.png`;
	}
	const tintTag = options.darkModeTint ? "-dark" : "";
	return `meter-p${pTag}-s${sTag}-${state}${tintTag}.png`;
}

export function ensureTrayMeterIconPath(
	options: EnsureTrayMeterIconOptions,
): string {
	const template = options.template ?? true;
	const dir = options.cacheDir ?? DEFAULT_TRAY_ICON_CACHE_DIR;
	const filename = getTrayMeterIconFilename({ ...options, template });
	const filePath = join(dir, filename);

	if (writtenIconPaths.has(filePath) && existsSync(filePath)) {
		return filePath;
	}
	if (existsSync(filePath)) {
		writtenIconPaths.add(filePath);
		return filePath;
	}

	mkdirSync(dir, { recursive: true });
	const png = renderTrayMeterPng({
		...options,
		template,
		size:
			options.size ??
			(template ? TRAY_ICON_RETINA_SIZE : TRAY_ICON_NON_MAC_SIZE),
	});
	writeFileSync(filePath, png);
	writtenIconPaths.add(filePath);
	return filePath;
}

const QUOTA_PROVIDER_ID_SET = new Set<string>(QUOTA_PROVIDER_IDS);
const TRAY_PROVIDERS_DIRNAME = "tray-providers";
const TRAY_PROVIDERS_VIEWS_PREFIX = "views://mainview/tray-providers";
const DEFAULT_DEV_ASSETS_DIR = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../assets",
);

export interface ResolveProviderBrandIconOptions {
	template?: boolean;
	viewsDir?: string;
	assetsDir?: string;
}

export function getProviderBrandIconFilename(
	providerId: QuotaProviderId,
	template: boolean,
): string {
	return template ? `${providerId}Template@2x.png` : `${providerId}.png`;
}

const brandIconPathCache = new Map<string, string>();

export function resolveProviderBrandIconPath(
	providerId: QuotaProviderId,
	options?: ResolveProviderBrandIconOptions,
): string | null {
	if (!QUOTA_PROVIDER_ID_SET.has(providerId)) {
		return null;
	}

	const template = options?.template ?? true;
	const cacheKey = `${providerId}\0${template ? "1" : "0"}\0${options?.viewsDir ?? ""}\0${options?.assetsDir ?? ""}`;
	const cached = brandIconPathCache.get(cacheKey);
	if (cached) {
		return cached;
	}

	const filename = getProviderBrandIconFilename(providerId, template);

	if (options?.viewsDir) {
		const directViewsCandidate = resolve(
			options.viewsDir,
			TRAY_PROVIDERS_DIRNAME,
			filename,
		);
		if (existsSync(directViewsCandidate)) {
			brandIconPathCache.set(cacheKey, directViewsCandidate);
			return directViewsCandidate;
		}
		const nestedViewsCandidate = resolve(
			options.viewsDir,
			"mainview",
			TRAY_PROVIDERS_DIRNAME,
			filename,
		);
		if (existsSync(nestedViewsCandidate)) {
			brandIconPathCache.set(cacheKey, nestedViewsCandidate);
			return nestedViewsCandidate;
		}
	}

	if (options?.assetsDir) {
		const assetsCandidate = resolve(
			options.assetsDir,
			TRAY_PROVIDERS_DIRNAME,
			filename,
		);
		if (existsSync(assetsCandidate)) {
			brandIconPathCache.set(cacheKey, assetsCandidate);
			return assetsCandidate;
		}
	}

	if (!options?.viewsDir && !options?.assetsDir) {
		const localCandidate = resolve(
			DEFAULT_DEV_ASSETS_DIR,
			TRAY_PROVIDERS_DIRNAME,
			filename,
		);
		if (existsSync(localCandidate)) {
			brandIconPathCache.set(cacheKey, localCandidate);
			return localCandidate;
		}

		const cwdCandidate = resolve(
			process.cwd(),
			"assets",
			TRAY_PROVIDERS_DIRNAME,
			filename,
		);
		if (existsSync(cwdCandidate)) {
			brandIconPathCache.set(cacheKey, cwdCandidate);
			return cwdCandidate;
		}
	}

	if (!options?.viewsDir) {
		return `${TRAY_PROVIDERS_VIEWS_PREFIX}/${filename}`;
	}

	return null;
}
