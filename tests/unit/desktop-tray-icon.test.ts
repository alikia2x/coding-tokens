import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { inflateSync } from "node:zlib";
import { QUOTA_PROVIDER_IDS, type QuotaProviderId } from "@shared/types";
import {
	ensureTrayMeterIconPath,
	getProviderBrandIconFilename,
	resolveProviderBrandIconPath,
	TRAY_ICON_NON_MAC_SIZE,
	TRAY_ICON_RETINA_SIZE,
} from "../../desktop/tray-icon";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function decodeRgbaPng(bytes: Uint8Array): {
	width: number;
	height: number;
	bitDepth: number;
	colorType: number;
	rgba: Uint8Array;
} {
	for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
		expect(bytes[i]).toBe(PNG_SIGNATURE[i]);
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	const idatChunks: Uint8Array[] = [];

	while (offset + 12 <= bytes.length) {
		const length = view.getUint32(offset, false);
		const type = String.fromCharCode(
			bytes[offset + 4] ?? 0,
			bytes[offset + 5] ?? 0,
			bytes[offset + 6] ?? 0,
			bytes[offset + 7] ?? 0,
		);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		const data = bytes.subarray(dataStart, dataEnd);
		if (type === "IHDR") {
			const ihdr = new DataView(data.buffer, data.byteOffset, data.byteLength);
			width = ihdr.getUint32(0, false);
			height = ihdr.getUint32(4, false);
			bitDepth = data[8] ?? 0;
			colorType = data[9] ?? 0;
		} else if (type === "IDAT") {
			idatChunks.push(data);
		} else if (type === "IEND") {
			break;
		}
		offset = dataEnd + 4;
	}

	const totalIdat = idatChunks.reduce((sum, chunk) => sum + chunk.length, 0);
	const compressed = new Uint8Array(totalIdat);
	let cursor = 0;
	for (const chunk of idatChunks) {
		compressed.set(chunk, cursor);
		cursor += chunk.length;
	}

	const raw = new Uint8Array(inflateSync(compressed));
	const stride = width * 4;
	const rgba = new Uint8Array(height * stride);

	const paeth = (a: number, b: number, c: number): number => {
		const p = a + b - c;
		const pa = Math.abs(p - a);
		const pb = Math.abs(p - b);
		const pc = Math.abs(p - c);
		if (pa <= pb && pa <= pc) return a;
		if (pb <= pc) return b;
		return c;
	};

	for (let y = 0; y < height; y += 1) {
		const filter = raw[y * (stride + 1)] ?? 0;
		const srcRow = y * (stride + 1) + 1;
		const dstRow = y * stride;
		for (let x = 0; x < stride; x += 1) {
			const val = raw[srcRow + x] ?? 0;
			const a = x >= 4 ? (rgba[dstRow + x - 4] ?? 0) : 0;
			const b = y > 0 ? (rgba[dstRow - stride + x] ?? 0) : 0;
			const c = x >= 4 && y > 0 ? (rgba[dstRow - stride + x - 4] ?? 0) : 0;
			let recon = val;
			if (filter === 1) recon = (val + a) & 0xff;
			else if (filter === 2) recon = (val + b) & 0xff;
			else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
			rgba[dstRow + x] = recon;
		}
	}

	return { width, height, bitDepth, colorType, rgba };
}

describe("desktop provider brand tray icons", () => {
	test("formats template and non-mac filenames deterministically", () => {
		expect(getProviderBrandIconFilename("antigravity", true)).toBe(
			"antigravityTemplate@2x.png",
		);
		expect(getProviderBrandIconFilename("antigravity", false)).toBe(
			"antigravity.png",
		);
		expect(getProviderBrandIconFilename("opencode-go", true)).toBe(
			"opencode-goTemplate@2x.png",
		);
		expect(getProviderBrandIconFilename("opencode-go", false)).toBe(
			"opencode-go.png",
		);
	});

	test("resolves valid 36x36 template@2x and 32x32 non-mac PNG silhouettes for all 29 providers", () => {
		expect(QUOTA_PROVIDER_IDS).toHaveLength(29);

		for (const providerId of QUOTA_PROVIDER_IDS) {
			for (const variant of [
				{
					template: true,
					expectedSize: TRAY_ICON_RETINA_SIZE,
					expectedRgb: [0, 0, 0] as const,
				},
				{
					template: false,
					expectedSize: TRAY_ICON_NON_MAC_SIZE,
					expectedRgb: [244, 244, 245] as const,
				},
			]) {
				const resolved = resolveProviderBrandIconPath(providerId, {
					template: variant.template,
				});
				expect(resolved).not.toBeNull();
				expect(isAbsolute(resolved ?? "")).toBe(true);
				expect(existsSync(resolved ?? "")).toBe(true);

				const bytes = readFileSync(resolved as string);
				const decoded = decodeRgbaPng(bytes);
				expect(decoded.width).toBe(variant.expectedSize);
				expect(decoded.height).toBe(variant.expectedSize);
				expect(decoded.bitDepth).toBe(8);
				expect(decoded.colorType).toBe(6);

				const totalPixels = decoded.width * decoded.height;
				let visiblePixels = 0;
				let strongOpaquePixels = 0;
				let badRgbPixels = 0;

				for (let i = 0; i < totalPixels; i += 1) {
					const o = i * 4;
					const alpha = decoded.rgba[o + 3] ?? 0;
					if (alpha > 0) {
						visiblePixels += 1;
						if (alpha >= 200) strongOpaquePixels += 1;
						const r = decoded.rgba[o] ?? 0;
						const g = decoded.rgba[o + 1] ?? 0;
						const b = decoded.rgba[o + 2] ?? 0;
						if (
							r !== variant.expectedRgb[0] ||
							g !== variant.expectedRgb[1] ||
							b !== variant.expectedRgb[2]
						) {
							badRgbPixels += 1;
						}
					}
				}

				const coveragePct = (visiblePixels / totalPixels) * 100;
				expect(coveragePct).toBeGreaterThan(5);
				expect(coveragePct).toBeLessThan(95);
				expect(strongOpaquePixels).toBeGreaterThan(20);
				expect(badRgbPixels).toBe(0);
			}
		}
	});

	test("resolves viewsDir, assetsDir, views:// fallback, and invalid provider IDs cleanly", () => {
		const tempRoot = mkdtempSync(join(tmpdir(), "tray-brand-resolve-"));
		try {
			const viewsDir = join(tempRoot, "views");
			const assetsDir = join(tempRoot, "assets");
			const emptyDir = join(tempRoot, "empty");
			mkdirSync(join(viewsDir, "tray-providers"), { recursive: true });
			mkdirSync(join(assetsDir, "tray-providers"), { recursive: true });
			mkdirSync(emptyDir, { recursive: true });

			const viewsFile = join(
				viewsDir,
				"tray-providers",
				"codexTemplate@2x.png",
			);
			const assetsFile = join(
				assetsDir,
				"tray-providers",
				"codexTemplate@2x.png",
			);
			const claudeAssetsFile = join(assetsDir, "tray-providers", "claude.png");
			writeFileSync(viewsFile, new Uint8Array([1, 2, 3]));
			writeFileSync(assetsFile, new Uint8Array([4, 5, 6]));
			writeFileSync(claudeAssetsFile, new Uint8Array([7, 8, 9]));

			// Prefers viewsDir when both viewsDir and assetsDir contain the icon.
			expect(
				resolveProviderBrandIconPath("codex", {
					template: true,
					viewsDir,
					assetsDir,
				}),
			).toBe(viewsFile);

			// Falls back to assetsDir when viewsDir does not contain the icon.
			expect(
				resolveProviderBrandIconPath("claude", {
					template: false,
					viewsDir,
					assetsDir,
				}),
			).toBe(claudeAssetsFile);

			// Returns null when viewsDir is explicitly provided and file does not exist.
			expect(
				resolveProviderBrandIconPath("gemini", {
					template: true,
					viewsDir: emptyDir,
				}),
			).toBeNull();

			// Falls back to Electrobun views:// URI when viewsDir is omitted and assetsDir lacks file.
			expect(
				resolveProviderBrandIconPath("gemini", {
					template: true,
					assetsDir: emptyDir,
				}),
			).toBe("views://mainview/tray-providers/geminiTemplate@2x.png");
			expect(
				resolveProviderBrandIconPath("gemini", {
					template: false,
					assetsDir: emptyDir,
				}),
			).toBe("views://mainview/tray-providers/gemini.png");

			// Rejects unknown provider IDs.
			expect(
				resolveProviderBrandIconPath("not-a-provider" as QuotaProviderId),
			).toBeNull();
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test("keeps ensureTrayMeterIconPath working intact", () => {
		const cacheDir = mkdtempSync(join(tmpdir(), "tray-meter-sanity-"));
		try {
			const iconPath = ensureTrayMeterIconPath({
				primaryRemaining: 64,
				secondaryRemaining: 28,
				template: true,
				cacheDir,
			});
			expect(existsSync(iconPath)).toBe(true);
			const decoded = decodeRgbaPng(readFileSync(iconPath));
			expect(decoded.width).toBe(TRAY_ICON_RETINA_SIZE);
			expect(decoded.height).toBe(TRAY_ICON_RETINA_SIZE);
		} finally {
			rmSync(cacheDir, { recursive: true, force: true });
		}
	});
});
