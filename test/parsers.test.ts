import { describe, expect, it } from "vitest";
import { parseManifest } from "@/lib/parsers";

function deps(content: string, fileName?: string) {
	return parseManifest(content, fileName).dependencies;
}

describe("package.json parser", () => {
	it("merges dependencies, devDependencies, peer and optional deps", () => {
		const content = JSON.stringify({
			dependencies: { a: "1.0.0" },
			devDependencies: { b: "^2.0.0" },
			peerDependencies: { c: ">=3" },
			optionalDependencies: { d: "~4.1.0" },
		});
		expect(deps(content, "package.json")).toEqual({
			a: "1.0.0",
			b: "^2.0.0",
			c: ">=3",
			d: "~4.1.0",
		});
	});

	it("ignores non-string versions", () => {
		const content = JSON.stringify({
			dependencies: { a: "1.0.0", b: { version: "1" }, c: 18, d: null },
		});
		expect(deps(content, "package.json")).toEqual({ a: "1.0.0" });
	});

	it("uses peer requirements only when no installed declaration exists", () => {
		const content = JSON.stringify({
			dependencies: { react: "18.2.0" },
			devDependencies: { "react-dom": "18.2.0" },
			peerDependencies: {
				react: "^18",
				"react-dom": "^18",
				"peer-only": "^1",
				"optional-peer": "^2",
			},
			optionalDependencies: { "optional-peer": "2.1.0" },
		});
		expect(deps(content, "package.json")).toEqual({
			react: "18.2.0",
			"react-dom": "18.2.0",
			"peer-only": "^1",
			"optional-peer": "2.1.0",
		});
	});

	it("ignores dependency sections that are not objects", () => {
		const content = JSON.stringify({
			name: "x",
			version: "1.0.0",
			dependencies: "abc",
			devDependencies: ["a", "b"],
		});
		expect(deps(content, "package.json")).toEqual({});
	});
});

describe("requirements.txt parser", () => {
	it.each([
		["requests==2.28.0", { requests: "==2.28.0" }],
		["requests==2.28.0  # pinned for py3.8", { requests: "==2.28.0" }],
		["flask==3.0.0 ; python_version >= '3.8'", { flask: "==3.0.0" }],
		["django==4.0 \\", { django: "==4.0" }],
		["django==4.0 --hash=sha256:abc", { django: "==4.0" }],
		["requests[security]==2.28.0", { requests: "==2.28.0" }],
		["numpy>=1.26,<2", { numpy: ">=1.26,<2" }],
		["foo<3,>=1", { foo: "<3,>=1" }],
		["httpx[http2] !=1,==2", { httpx: "!=1,==2" }],
		["httpx==0.28.1", { httpx: "==0.28.1" }],
		["httplib2", { httplib2: "" }],
		["https://example.com/pkg.whl", {}],
		["ftp://example.com/private/pkg.whl", {}],
		["file:///private/pkg.whl", {}],
		["./local/pkg", {}],
		["C:\\private\\pkg", {}],
		["pkg @ file:///private/pkg.whl", { pkg: "url" }],
		["pkg@https://example.com/pkg.whl", { pkg: "url" }],
		["zope.interface==6.0", { "zope.interface": "==6.0" }],
		["requests==2.28.0\r", { requests: "==2.28.0" }],
		["flask", { flask: "" }],
		["pkg @ https://example.com/pkg.whl", { pkg: "url" }],
		["-r base.txt", {}],
		["    --hash=sha256:def", {}],
		["# just a comment", {}],
	])("parses %j", (line, expected) => {
		expect(deps(`${line}\n`, "requirements.txt")).toEqual(expected);
	});
});

describe("pubspec.yaml parser", () => {
	it("extracts hosted, plain and empty constraints, skipping sdk/git/path", () => {
		const content = [
			"name: demo",
			"dependencies:",
			"  flutter:",
			"    sdk: flutter",
			"  provider: ^6.0.0",
			"  any_pkg:",
			"  hosted_pkg:",
			"    hosted: https://pub.example.com",
			"    version: ^1.2.0",
			"  git_pkg:",
			"    git: https://github.com/x/y",
			"dev_dependencies:",
			"  lints: ^4.0.0",
		].join("\n");
		expect(deps(content, "pubspec.yaml")).toEqual({
			provider: "^6.0.0",
			any_pkg: "any",
			hosted_pkg: "^1.2.0",
			lints: "^4.0.0",
		});
	});
});

describe("parseManifest detection", () => {
	it("detects formats without a file name and reports the package manager", () => {
		expect(parseManifest('{"dependencies":{"a":"1"}}').packageManager).toBe(
			"npm",
		);
		expect(parseManifest("requests==2.28.0\n").packageManager).toBe("pip");
		expect(
			parseManifest("name: x\ndependencies:\n  a: ^1.0.0\n").packageManager,
		).toBe("pub");
	});

	it("lets later dev/peer/optional keys override dependencies", () => {
		const content = JSON.stringify({
			dependencies: { a: "1", b: "1" },
			devDependencies: { a: "2" },
			optionalDependencies: { a: "3" },
		});
		const result = parseManifest(content).dependencies;
		expect(result).toEqual({ a: "3", b: "1" });
		expect(Object.keys(result)).toEqual(["a", "b"]);
	});

	it("keeps the original error messages", () => {
		expect(() => parseManifest("  ")).toThrow("File content is empty");
		expect(() => parseManifest("{bad")).toThrow(
			"Invalid JSON format - file may be corrupted",
		);
		expect(() => parseManifest('{"x":1}')).toThrow(
			/^Valid JSON but it doesn't/,
		);
		expect(() => parseManifest("hello")).toThrow(
			"Unable to detect file type. Supported formats: package.json, requirements.txt, pubspec.yaml",
		);
		expect(() => parseManifest("{bad", "package.json")).toThrow(
			/^Failed to parse package\.json: /,
		);
	});

	it("falls back to requirements parsing for a bare specifier", () => {
		expect(parseManifest("foo<=1.0").dependencies).toEqual({ foo: "<=1.0" });
	});
});
