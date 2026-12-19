import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const LS_UI_ELEMENT_ENTRY_RE =
	/(<key>\s*LSUIElement\s*<\/key>\s*)(<(?:true|false)\s*\/>|<string>[^<]*<\/string>)/;

/**
 * Ensure a macOS Info.plist XML document sets `LSUIElement` to `<true/>`.
 * Safe and idempotent: leaves already-true plists unchanged.
 */
export function ensureLsUiElementInPlist(xml: string): string {
	const existing = LS_UI_ELEMENT_ENTRY_RE.exec(xml);
	if (existing) {
		const [, prefix = "", valueTag = ""] = existing;
		if (/^<true\s*\/>$/.test(valueTag)) {
			return xml;
		}
		return xml.replace(LS_UI_ELEMENT_ENTRY_RE, `${prefix}<true/>`);
	}

	const dictCloseIndex = xml.lastIndexOf("</dict>");
	if (dictCloseIndex === -1) {
		return xml;
	}

	const before = xml.slice(0, dictCloseIndex);
	const after = xml.slice(dictCloseIndex);
	const indentMatch = /\n([ \t]+)<key>/.exec(before);
	const indent = indentMatch?.[1] ?? "    ";
	const needsLeadingNewline = before.length > 0 && !before.endsWith("\n");
	const insertion = `${needsLeadingNewline ? "\n" : ""}${indent}<key>LSUIElement</key>\n${indent}<true/>\n`;
	return `${before}${insertion}${after}`;
}

export function patchPlistFile(plistPath: string): boolean {
	if (!existsSync(plistPath)) {
		return false;
	}
	const original = readFileSync(plistPath, "utf8");
	const updated = ensureLsUiElementInPlist(original);
	if (updated === original) {
		return false;
	}
	writeFileSync(plistPath, updated, "utf8");
	return true;
}

export function resolvePlistPathsFromEnv(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const targetOs = env.ELECTROBUN_OS?.trim().toLowerCase();
	if (targetOs) {
		if (targetOs !== "macos" && targetOs !== "darwin") {
			return [];
		}
	} else if (platform !== "darwin") {
		return [];
	}

	const wrapperBundle = env.ELECTROBUN_WRAPPER_BUNDLE_PATH?.trim();
	if (wrapperBundle) {
		const candidate = path.join(wrapperBundle, "Contents", "Info.plist");
		return existsSync(candidate) ? [candidate] : [];
	}

	const buildDir = env.ELECTROBUN_BUILD_DIR?.trim();
	if (!buildDir || !existsSync(buildDir)) {
		return [];
	}

	const found: string[] = [];
	for (const entry of readdirSync(buildDir, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.endsWith(".app")) {
			continue;
		}
		const candidate = path.join(buildDir, entry.name, "Contents", "Info.plist");
		if (existsSync(candidate)) {
			found.push(candidate);
		}
	}
	return found;
}

/**
 * Electrobun/Hutch lifecycle hook entrypoint.
 * Hutch executes hooks by importing the module and calling its default export,
 * not by running the file as `import.meta.main`.
 */
export default function patchMacOsPlist(): void {
	const plistPaths = resolvePlistPathsFromEnv();
	for (const plistPath of plistPaths) {
		const changed = patchPlistFile(plistPath);
		console.log(
			changed
				? `Patched LSUIElement=true in ${plistPath}`
				: `LSUIElement=true already present in ${plistPath}`,
		);
	}
}

if (import.meta.main) {
	patchMacOsPlist();
}
