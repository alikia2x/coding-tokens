#!/usr/bin/env bun
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const ENTRYPOINT = path.join(ROOT, "src", "cli.ts");
const ARTIFACTS_DIR = path.join(ROOT, "artifacts");

type CompilerPreference = "auto" | "scriptc" | "bun";
type ResolvedCompiler = "scriptc" | "bun";

function platformLabel(platform: NodeJS.Platform): string {
	if (platform === "darwin") return "macos";
	if (platform === "win32") return "win";
	return platform;
}

function binaryFilename(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string {
	const ext = platform === "win32" ? ".exe" : "";
	return `coding-tokens-cli-${platformLabel(platform)}-${arch}${ext}`;
}

function parseCompilerPreference(): CompilerPreference {
	const args = process.argv.slice(2);
	let raw: string | undefined = process.env.CODING_TOKENS_CLI_COMPILER;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (!arg) continue;
		if (arg.startsWith("--compiler=")) {
			raw = arg.slice("--compiler=".length);
		} else if (arg === "--compiler") {
			raw = args[i + 1];
			i += 1;
		}
	}
	const normalized = (raw ?? "auto").trim().toLowerCase();
	if (
		normalized !== "auto" &&
		normalized !== "scriptc" &&
		normalized !== "bun"
	) {
		console.error(
			`Unsupported --compiler "${raw}". Expected auto, scriptc, or bun.`,
		);
		process.exit(2);
	}
	return normalized;
}

function resolveInstalledScriptc(): string | null {
	const explicit = process.env.CODING_TOKENS_SCRIPTC_BIN?.trim();
	if (explicit) return explicit;
	return Bun.which("scriptc");
}

function resolveCompiler(pref: CompilerPreference): ResolvedCompiler {
	if (pref === "bun" || pref === "scriptc") return pref;
	if (
		(process.platform === "darwin" || process.platform === "linux") &&
		resolveInstalledScriptc() !== null
	) {
		return "scriptc";
	}
	return "bun";
}

function buildCommand(compiler: ResolvedCompiler, outFile: string): string[] {
	if (compiler === "bun") {
		return ["bun", "build", ENTRYPOINT, "--compile", "--outfile", outFile];
	}
	const installed = resolveInstalledScriptc();
	if (installed) {
		return [installed, "build", ENTRYPOINT, "-o", outFile, "--strip"];
	}
	const npxBin = Bun.which("npx");
	if (npxBin) {
		return [
			npxBin,
			"--yes",
			"scriptc",
			"build",
			ENTRYPOINT,
			"-o",
			outFile,
			"--strip",
		];
	}
	console.error(
		"scriptc was requested, but neither scriptc nor npx could be found in PATH.",
	);
	process.exit(1);
}

mkdirSync(ARTIFACTS_DIR, { recursive: true });
const outFile = path.join(ARTIFACTS_DIR, binaryFilename());
const preference = parseCompilerPreference();
const compiler = resolveCompiler(preference);
const cmd = buildCommand(compiler, outFile);

console.log(`Building standalone CLI binary (${compiler}): ${outFile}`);
const proc = Bun.spawnSync(cmd, {
	cwd: ROOT,
	stdout: "inherit",
	stderr: "inherit",
});

if (proc.exitCode !== 0) {
	console.error(
		`Failed to build CLI binary with ${compiler} (exit code ${proc.exitCode})`,
	);
	process.exit(proc.exitCode || 1);
}

const sizeMb = (statSync(outFile).size / (1024 * 1024)).toFixed(2);
console.log(`CLI binary ready (${compiler}): ${outFile} (${sizeMb} MB)`);
