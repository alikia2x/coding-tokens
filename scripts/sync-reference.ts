#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const REFERENCE_REPOS: Record<string, string> = {
	codexbar: "https://github.com/steipete/CodexBar.git",
	codex: "https://github.com/openai/codex.git",
	"gemini-cli": "https://github.com/google-gemini/gemini-cli.git",
	opencode: "https://github.com/anomalyco/opencode.git",
};

const ROOT = resolve(import.meta.dir, "..");
const REFS_DIR = join(ROOT, ".references");

function runGit(args: string[]): void {
	const proc = Bun.spawnSync(["git", ...args], {
		stdio: ["inherit", "inherit", "inherit"],
	});
	if (proc.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")} failed with code ${proc.exitCode}`);
	}
}

function main(): void {
	const [name, explicitUrl] = process.argv.slice(2);
	if (!name || name === "--help" || name === "-h") {
		console.log("Usage: bun scripts/sync-reference.ts <name> [git-url]");
		console.log("Known references:");
		for (const [key, url] of Object.entries(REFERENCE_REPOS)) {
			console.log(`  ${key.padEnd(14)} ${url}`);
		}
		process.exit(name ? 0 : 1);
	}

	const url = explicitUrl ?? REFERENCE_REPOS[name];
	if (!url) {
		console.error(
			`Unknown reference "${name}". Pass an explicit git URL or add it to REFERENCE_REPOS in scripts/sync-reference.ts.`,
		);
		process.exit(1);
	}

	mkdirSync(REFS_DIR, { recursive: true });
	const targetDir = join(REFS_DIR, name);

	if (existsSync(join(targetDir, ".git"))) {
		console.log(`Updating ${name} in ${targetDir}...`);
		runGit(["-C", targetDir, "fetch", "--depth", "1", "origin"]);
		runGit(["-C", targetDir, "reset", "--hard", "FETCH_HEAD"]);
		return;
	}

	console.log(`Cloning ${url} into ${targetDir}...`);
	runGit(["clone", "--depth", "1", url, targetDir]);
}

main();
