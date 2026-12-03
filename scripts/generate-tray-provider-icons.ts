#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { QUOTA_PROVIDER_IDS, type QuotaProviderId } from "@shared/types";
import {
	getProviderBrandIconFilename,
	TRAY_ICON_NON_MAC_SIZE,
	TRAY_ICON_RETINA_SIZE,
} from "../desktop/tray-icon";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DEFAULT_CODEXBAR_RESOURCES_DIR =
	process.env.CODEXBAR_RESOURCES_DIR ??
	"/tmp/codexbar-ref/Sources/CodexBar/Resources";
const OUTPUT_DIR = resolve(REPO_ROOT, "assets/tray-providers");

const CODEXBAR_ICON_MAP: Record<QuotaProviderId, string> = {
	claude: "ProviderIcon-claude.svg",
	codex: "ProviderIcon-codex.svg",
	gemini: "ProviderIcon-gemini.svg",
	copilot: "ProviderIcon-copilot.svg",
	cursor: "ProviderIcon-cursor.svg",
	antigravity: "ProviderIcon-antigravity.svg",
	kiro: "ProviderIcon-kiro.svg",
	amp: "ProviderIcon-amp.svg",
	kimi: "ProviderIcon-kimi.svg",
	zai: "ProviderIcon-zai.svg",
	minimax: "ProviderIcon-minimax.svg",
	"opencode-go": "ProviderIcon-opencodego.svg",
	kilo: "ProviderIcon-kilo.svg",
	factory: "ProviderIcon-factory.svg",
	devin: "ProviderIcon-devin.svg",
	windsurf: "ProviderIcon-windsurf.svg",
	jetbrains: "ProviderIcon-jetbrains.svg",
	zed: "ProviderIcon-zed.svg",
	commandcode: "ProviderIcon-commandcode.svg",
	mimo: "ProviderIcon-mimo.svg",
	zenmux: "ProviderIcon-zenmux.svg",
	"ollama-cloud": "ProviderIcon-ollama.svg",
	volcengine: "ProviderIcon-doubao.svg",
	alibaba: "ProviderIcon-alibaba.svg",
	qwencloud: "ProviderIcon-qwencloud.svg",
	openrouter: "ProviderIcon-openrouter.svg",
	grok: "ProviderIcon-grok.svg",
	augment: "ProviderIcon-augment.svg",
	warp: "ProviderIcon-warp.svg",
};

const OPTICAL_PADDING_PX = 2;
const NON_MAC_RGB: readonly [number, number, number] = [244, 244, 245];

interface RasterJob {
	providerId: QuotaProviderId;
	svgPath: string;
	templateOutPath: string;
	nonMacOutPath: string;
}

function parseViewBoxDimensions(svg: string): {
	width: number;
	height: number;
} {
	const match = svg.match(/viewBox\s*=\s*["']([^"']+)["']/i);
	if (match?.[1]) {
		const parts = match[1]
			.trim()
			.split(/[\s,]+/)
			.map(Number)
			.filter((n) => Number.isFinite(n));
		if (parts.length === 4 && (parts[2] ?? 0) > 0 && (parts[3] ?? 0) > 0) {
			return { width: parts[2] ?? 100, height: parts[3] ?? 100 };
		}
	}
	return { width: 100, height: 100 };
}

function normalizeSvgForRasterization(
	providerId: QuotaProviderId,
	rawSvg: string,
): string {
	// Strip XML declarations and DOCTYPE blocks that can confuse CoreSVG.
	let svg = rawSvg
		.replace(/<\?xml[\s\S]*?\?>/gi, "")
		.replace(/<!DOCTYPE[\s\S]*?>/gi, "")
		.trim();

	// Resolve currentColor to explicit black so AppKit never renders it invisible.
	svg = svg.replaceAll("currentColor", "#000000");

	// OpenRouter's source SVG sets both fill and stroke on root <svg>, which
	// causes the two open stroke-width="90" curves to also get filled as chords.
	if (providerId === "openrouter") {
		svg = svg.replace(
			/<svg([^>]*?)fill="#000000"\s+stroke="#000000"([^>]*)>/i,
			'<svg$1fill="none"$2>',
		);
		svg = svg.replace(
			/<path\s+d="([^"]+)"\s+stroke-width="(\d+)"\s*\/>/gi,
			'<path d="$1" fill="none" stroke="#000000" stroke-width="$2"/>',
		);
		svg = svg.replace(
			/<path\s+d="([^"]+)"\s*\/>/gi,
			'<path d="$1" fill="#000000"/>',
		);
	}

	const { width, height } = parseViewBoxDimensions(svg);

	// Ensure root <svg> has explicit numeric width/height matching viewBox
	// (avoids 1em / 100% / pt / missing-size quirks in CoreSVG).
	svg = svg.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
		const cleaned = attrs
			.replace(/\swidth\s*=\s*["'][^"']*["']/gi, "")
			.replace(/\sheight\s*=\s*["'][^"']*["']/gi, "");
		return `<svg${cleaned} width="${width}" height="${height}">`;
	});

	return svg;
}

const SWIFT_RASTERIZER_SOURCE = String.raw`
import AppKit
import Foundation

struct RasterJob: Decodable {
    let providerId: String
    let svgPath: String
    let templateOutPath: String
    let nonMacOutPath: String
}

struct RasterConfig: Decodable {
    let templateSize: Int
    let nonMacSize: Int
    let paddingPx: Int
    let nonMacRgb: [UInt8]
    let jobs: [RasterJob]
}

func makeBitmapContext(size: Int) -> (CGContext, UnsafeMutablePointer<UInt8>)? {
    let bytesPerRow = size * 4
    let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: size * bytesPerRow)
    buffer.initialize(repeating: 0, count: size * bytesPerRow)
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
              data: buffer,
              width: size,
              height: size,
              bitsPerComponent: 8,
              bytesPerRow: bytesPerRow,
              space: colorSpace,
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
          )
    else {
        buffer.deallocate()
        return nil
    }
    ctx.interpolationQuality = .high
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    return (ctx, buffer)
}

func drawVector(
    image: NSImage,
    into ctx: CGContext,
    probeRect: NSRect,
    transform: (() -> Void)? = nil
) {
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let nsCtx = NSGraphicsContext(cgContext: ctx, flipped: false)
    NSGraphicsContext.current = nsCtx
    ctx.saveGState()
    transform?()
    image.draw(
        in: probeRect,
        from: NSRect(origin: .zero, size: image.size),
        operation: .sourceOver,
        fraction: 1.0
    )
    ctx.restoreGState()
    nsCtx.flushGraphics()
}

func renderTintedPng(
    image: NSImage,
    probeRect: NSRect,
    probeSize: Int,
    bboxCenterX: Double,
    bboxCenterY: Double,
    bboxMaxDim: Double,
    targetSize: Int,
    paddingPx: Int,
    rgb: (UInt8, UInt8, UInt8),
    outputPath: String
) throws {
    guard let (ctx, buffer) = makeBitmapContext(size: targetSize) else {
        throw NSError(domain: "TrayIconGen", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create CGContext"])
    }
    defer { buffer.deallocate() }

    let innerSize = Double(targetSize - 2 * paddingPx)
    let scale = innerSize / max(1.0, bboxMaxDim)
    let halfTarget = Double(targetSize) / 2.0

    drawVector(image: image, into: ctx, probeRect: probeRect) {
        ctx.translateBy(x: halfTarget, y: halfTarget)
        ctx.scaleBy(x: scale, y: scale)
        ctx.translateBy(x: -bboxCenterX, y: -bboxCenterY)
    }

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: targetSize,
        pixelsHigh: targetSize,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .calibratedRGB,
        bitmapFormat: .alphaNonpremultiplied,
        bytesPerRow: targetSize * 4,
        bitsPerPixel: 32
    ), let dst = rep.bitmapData else {
        throw NSError(domain: "TrayIconGen", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to create NSBitmapImageRep"])
    }

    let pixelCount = targetSize * targetSize
    for i in 0..<pixelCount {
        let offset = i * 4
        let alpha = buffer[offset + 3]
        if alpha == 0 {
            dst[offset] = 0
            dst[offset + 1] = 0
            dst[offset + 2] = 0
            dst[offset + 3] = 0
        } else {
            dst[offset] = rgb.0
            dst[offset + 1] = rgb.1
            dst[offset + 2] = rgb.2
            dst[offset + 3] = alpha
        }
    }

    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        throw NSError(domain: "TrayIconGen", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to encode PNG"])
    }
    try pngData.write(to: URL(fileURLWithPath: outputPath))
}

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Usage: rasterize.swift <config.json>\n", stderr)
    exit(1)
}

let configData = try Data(contentsOf: URL(fileURLWithPath: args[1]))
let config = try JSONDecoder().decode(RasterConfig.self, from: configData)
let probeSize = 256

for job in config.jobs {
    let svgData = try Data(contentsOf: URL(fileURLWithPath: job.svgPath))
    guard let image = NSImage(data: svgData),
          image.size.width.isFinite, image.size.height.isFinite,
          image.size.width > 0, image.size.height > 0 else {
        fputs("ERROR: Failed to decode SVG for \(job.providerId) at \(job.svgPath)\n", stderr)
        exit(1)
    }

    let fitScale = Double(probeSize) / max(Double(image.size.width), Double(image.size.height))
    let drawW = Double(image.size.width) * fitScale
    let drawH = Double(image.size.height) * fitScale
    let probeRect = NSRect(
        x: (Double(probeSize) - drawW) / 2.0,
        y: (Double(probeSize) - drawH) / 2.0,
        width: drawW,
        height: drawH
    )

    guard let (probeCtx, probeBuf) = makeBitmapContext(size: probeSize) else {
        fputs("ERROR: Failed to create probe context for \(job.providerId)\n", stderr)
        exit(1)
    }
    drawVector(image: image, into: probeCtx, probeRect: probeRect)

    var minX = probeSize
    var minY = probeSize
    var maxX = -1
    var maxY = -1
    for y in 0..<probeSize {
        let rowOffset = y * probeSize * 4
        for x in 0..<probeSize {
            let alpha = probeBuf[rowOffset + x * 4 + 3]
            if alpha > 8 {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
    }
    probeBuf.deallocate()

    guard maxX >= minX, maxY >= minY else {
        fputs("ERROR: Blank SVG render for \(job.providerId)\n", stderr)
        exit(1)
    }

    let bboxW = Double(maxX - minX + 1)
    let bboxH = Double(maxY - minY + 1)
    let bboxCenterX = (Double(minX) + Double(maxX + 1)) / 2.0
    let bboxCenterY = Double(probeSize) - (Double(minY) + Double(maxY + 1)) / 2.0
    let bboxMaxDim = max(bboxW, bboxH)

    try renderTintedPng(
        image: image,
        probeRect: probeRect,
        probeSize: probeSize,
        bboxCenterX: bboxCenterX,
        bboxCenterY: bboxCenterY,
        bboxMaxDim: bboxMaxDim,
        targetSize: config.templateSize,
        paddingPx: config.paddingPx,
        rgb: (0, 0, 0),
        outputPath: job.templateOutPath
    )

    try renderTintedPng(
        image: image,
        probeRect: probeRect,
        probeSize: probeSize,
        bboxCenterX: bboxCenterX,
        bboxCenterY: bboxCenterY,
        bboxMaxDim: bboxMaxDim,
        targetSize: config.nonMacSize,
        paddingPx: config.paddingPx,
        rgb: (config.nonMacRgb[0], config.nonMacRgb[1], config.nonMacRgb[2]),
        outputPath: job.nonMacOutPath
    )
}
`;

function decodeRgbaPng(bytes: Uint8Array): {
	width: number;
	height: number;
	rgba: Uint8Array;
} {
	const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	for (let i = 0; i < PNG_SIG.length; i += 1) {
		if (bytes[i] !== PNG_SIG[i]) {
			throw new Error("Invalid PNG signature");
		}
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 8;
	let width = 0;
	let height = 0;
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
			const bitDepth = data[8];
			const colorType = data[9];
			if (bitDepth !== 8 || colorType !== 6) {
				throw new Error(
					`Unexpected PNG format: bitDepth=${bitDepth}, colorType=${colorType}`,
				);
			}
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

	return { width, height, rgba };
}

function findSwiftcBinary(): string {
	const candidates = [
		process.env.SWIFTC_BIN,
		"/Users/alikia/.swiftly/bin/swiftc",
		"/usr/bin/swiftc",
		"swiftc",
	].filter((c): c is string => Boolean(c));
	for (const candidate of candidates) {
		if (candidate === "swiftc" || existsSync(candidate)) {
			return candidate;
		}
	}
	return "swiftc";
}

function resolveCodexBarResourcesDir(): string {
	const argIdx = process.argv.indexOf("--codexbar-dir");
	if (argIdx >= 0 && process.argv[argIdx + 1]) {
		return resolve(process.argv[argIdx + 1] ?? DEFAULT_CODEXBAR_RESOURCES_DIR);
	}
	return resolve(DEFAULT_CODEXBAR_RESOURCES_DIR);
}

function main() {
	const codexBarDir = resolveCodexBarResourcesDir();
	if (!existsSync(codexBarDir)) {
		throw new Error(
			`CodexBar resources directory not found: ${codexBarDir}. Pass --codexbar-dir <path> or set CODEXBAR_RESOURCES_DIR.`,
		);
	}

	mkdirSync(OUTPUT_DIR, { recursive: true });
	const workDir = mkdtempSync(join(tmpdir(), "coding-tokens-tray-gen-"));

	try {
		const jobs: RasterJob[] = [];
		for (const providerId of QUOTA_PROVIDER_IDS) {
			const sourceName = CODEXBAR_ICON_MAP[providerId];
			const sourcePath = join(codexBarDir, sourceName);
			if (!existsSync(sourcePath)) {
				throw new Error(
					`Missing source SVG for provider "${providerId}": ${sourcePath}`,
				);
			}
			const rawSvg = readFileSync(sourcePath, "utf8");
			const normalizedSvg = normalizeSvgForRasterization(providerId, rawSvg);
			const tempSvgPath = join(workDir, `${providerId}.svg`);
			writeFileSync(tempSvgPath, normalizedSvg, "utf8");

			jobs.push({
				providerId,
				svgPath: tempSvgPath,
				templateOutPath: join(
					OUTPUT_DIR,
					getProviderBrandIconFilename(providerId, true),
				),
				nonMacOutPath: join(
					OUTPUT_DIR,
					getProviderBrandIconFilename(providerId, false),
				),
			});
		}

		const configPath = join(workDir, "config.json");
		const swiftPath = join(workDir, "rasterize.swift");
		writeFileSync(
			configPath,
			JSON.stringify(
				{
					templateSize: TRAY_ICON_RETINA_SIZE,
					nonMacSize: TRAY_ICON_NON_MAC_SIZE,
					paddingPx: OPTICAL_PADDING_PX,
					nonMacRgb: [...NON_MAC_RGB],
					jobs,
				},
				null,
				2,
			),
			"utf8",
		);
		writeFileSync(swiftPath, SWIFT_RASTERIZER_SOURCE, "utf8");

		const swiftcBin = findSwiftcBinary();
		const binaryPath = join(workDir, "rasterize");
		execFileSync(
			swiftcBin,
			["-O", "-framework", "AppKit", swiftPath, "-o", binaryPath],
			{ stdio: "inherit" },
		);
		execFileSync(binaryPath, [configPath], { stdio: "inherit" });

		// Verify all generated PNGs.
		let failures = 0;
		for (const job of jobs) {
			for (const variant of [
				{
					label: "template@2x",
					path: job.templateOutPath,
					expectedSize: TRAY_ICON_RETINA_SIZE,
					expectedRgb: [0, 0, 0] as const,
				},
				{
					label: "non-mac",
					path: job.nonMacOutPath,
					expectedSize: TRAY_ICON_NON_MAC_SIZE,
					expectedRgb: NON_MAC_RGB,
				},
			]) {
				const bytes = readFileSync(variant.path);
				const decoded = decodeRgbaPng(bytes);
				if (
					decoded.width !== variant.expectedSize ||
					decoded.height !== variant.expectedSize
				) {
					console.error(
						`FAIL ${job.providerId} (${variant.label}): size ${decoded.width}x${decoded.height} != ${variant.expectedSize}x${variant.expectedSize}`,
					);
					failures += 1;
					continue;
				}
				let visiblePixels = 0;
				let badRgbPixels = 0;
				const totalPixels = decoded.width * decoded.height;
				for (let i = 0; i < totalPixels; i += 1) {
					const o = i * 4;
					const a = decoded.rgba[o + 3] ?? 0;
					if (a > 0) {
						visiblePixels += 1;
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
				if (coveragePct <= 5 || coveragePct >= 95 || badRgbPixels > 0) {
					console.error(
						`FAIL ${job.providerId} (${variant.label}): coverage=${coveragePct.toFixed(1)}%, badRgb=${badRgbPixels}`,
					);
					failures += 1;
				} else if (variant.label === "template@2x") {
					console.log(
						`OK ${job.providerId.padEnd(14)} ${decoded.width}x${decoded.height} coverage=${coveragePct.toFixed(1)}% (${bytes.length} B)`,
					);
				}
			}
		}

		if (failures > 0) {
			throw new Error(`Icon verification failed with ${failures} error(s)`);
		}
		console.log(
			`\nGenerated and verified ${jobs.length * 2} provider tray icons in ${OUTPUT_DIR}`,
		);
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

main();
