import { describe, expect, test } from "bun:test";
import { parseChatLinkHref } from "../../app/components/markdown/parse-link";

describe("parseChatLinkHref", () => {
	test("parses file:// URIs with URI encoding and line ranges", () => {
		expect(
			parseChatLinkHref(
				"file:///Users/dev/repo/my%20file.ts#L12-L34",
				"/Users/dev/repo",
			),
		).toEqual({
			kind: "file",
			path: "/Users/dev/repo/my file.ts",
			cwd: "/Users/dev/repo",
			lineStart: 12,
			lineEnd: 34,
			href: "file:///Users/dev/repo/my%20file.ts#L12-L34",
		});

		expect(parseChatLinkHref("file://localhost/tmp/notes.md#L7", null)).toEqual(
			{
				kind: "file",
				path: "/tmp/notes.md",
				cwd: null,
				lineStart: 7,
				lineEnd: undefined,
				href: "file://localhost/tmp/notes.md#L7",
			},
		);
	});

	test("parses absolute POSIX, Windows, and home-relative paths", () => {
		expect(parseChatLinkHref("/tmp/test.log#L5", "/repo")).toEqual({
			kind: "file",
			path: "/tmp/test.log",
			cwd: "/repo",
			lineStart: 5,
			lineEnd: undefined,
			href: "/tmp/test.log#L5",
		});

		expect(parseChatLinkHref("~/Code/app/index.ts#L10-L20", "/repo")).toEqual({
			kind: "file",
			path: "~/Code/app/index.ts",
			cwd: "/repo",
			lineStart: 10,
			lineEnd: 20,
			href: "~/Code/app/index.ts#L10-L20",
		});

		expect(parseChatLinkHref("C:\\repo\\src\\main.ts:42", null)).toEqual({
			kind: "file",
			path: "C:\\repo\\src\\main.ts",
			cwd: null,
			lineStart: 42,
			lineEnd: undefined,
			href: "C:\\repo\\src\\main.ts:42",
		});
	});

	test("parses relative workspace paths with #L and :line suffixes", () => {
		expect(parseChatLinkHref("./bar.py#L10-L20", "/workspace/app")).toEqual({
			kind: "file",
			path: "./bar.py",
			cwd: "/workspace/app",
			lineStart: 10,
			lineEnd: 20,
			href: "./bar.py#L10-L20",
		});

		expect(parseChatLinkHref("foo/bar.ts:15", "/workspace/app")).toEqual({
			kind: "file",
			path: "foo/bar.ts",
			cwd: "/workspace/app",
			lineStart: 15,
			lineEnd: undefined,
			href: "foo/bar.ts:15",
		});

		expect(parseChatLinkHref("package.json#L2", "/workspace/app")).toEqual({
			kind: "file",
			path: "package.json",
			cwd: "/workspace/app",
			lineStart: 2,
			lineEnd: undefined,
			href: "package.json#L2",
		});

		expect(parseChatLinkHref("package.json:10", "/workspace/app")).toEqual({
			kind: "file",
			path: "package.json",
			cwd: "/workspace/app",
			lineStart: 10,
			lineEnd: undefined,
			href: "package.json:10",
		});

		expect(parseChatLinkHref("my%20notes.md:10", "/workspace/app")).toEqual({
			kind: "file",
			path: "my notes.md",
			cwd: "/workspace/app",
			lineStart: 10,
			lineEnd: undefined,
			href: "my%20notes.md:10",
		});
	});

	test("parses conversation:// links as subagent targets", () => {
		expect(
			parseChatLinkHref("conversation://sub-abc-123", "/workspace/app"),
		).toEqual({
			kind: "subagent",
			sessionId: "sub-abc-123",
			href: "conversation://sub-abc-123",
		});
	});

	test("keeps http(s) links external and ignores non-file schemes and anchors", () => {
		expect(parseChatLinkHref("https://example.com/docs#L10", "/repo")).toEqual({
			kind: "external",
			href: "https://example.com/docs#L10",
		});
		expect(parseChatLinkHref("http://localhost:3000/test", "/repo")).toEqual({
			kind: "external",
			href: "http://localhost:3000/test",
		});
		expect(parseChatLinkHref("mailto:user@example.com", "/repo")).toBeNull();
		expect(parseChatLinkHref("tel:+15551234567", "/repo")).toBeNull();
		expect(parseChatLinkHref("vscode://file/tmp/a.ts", "/repo")).toBeNull();
		expect(parseChatLinkHref("#heading-anchor", "/repo")).toBeNull();
		expect(parseChatLinkHref("plainword", "/repo")).toBeNull();
		expect(parseChatLinkHref("", "/repo")).toBeNull();
	});
});
