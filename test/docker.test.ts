import { describe, expect, it } from "vitest";
import {
	compareDockerTags,
	dockerTagVersion,
	fromDocker,
	normalizeDockerRepository,
} from "@/lib/docker";

describe("Docker image declarations", () => {
	it("reduces multiple FROM instructions to public candidates", () => {
		const source = [
			"# syntax=docker/dockerfile:1",
			"ARG BUILD_IMAGE=alpine:3.12",
			"fRoM --platform=$BUILDPLATFORM index.docker.io/library/node:20-alpine AS Build",
			"FROM BUILD AS second",
			`FROM \${BUILD_IMAGE}`,
			"FROM scratch AS empty",
			"FROM ghcr.io/org/private:1.2.3",
			"FROM localhost:5000/private:1.2.3",
			"FROM alpine:3.18@sha256:0123456789",
			"FROM registry-1.docker.io/redis:7.0",
		].join("\n");
		expect(fromDocker(source, "Dockerfile.dev")).toEqual({
			packageManager: "docker",
			dependencies: [
				{ name: "library/node", requirement: "20-alpine", alias: "Build" },
				{ name: "library/redis", requirement: "7.0" },
			],
		});
	});

	it("honors escape directives, continuations and Dockerfile heredocs", () => {
		const source = [
			"# escape=`",
			"FROM --platform=linux/amd64 `",
			"  alpine:3.18 AS base",
			"RUN <<-'TEXT' <<END",
			"FROM internal-doc:9.0",
			"\tTEXT",
			"FROM internal-hidden:8.0",
			"END",
			"RUN echo line `",
			"FROM fake-continuation:6.0",
			"COPY <<COPYEND /text",
			"FROM fake-copied:7.0",
			"COPYEND",
			'RUN echo "quoted <<NOT_A_HEREDOC"',
			"ONBUILD RUN cat 4<<'END WITH SPACE'",
			"FROM fake-onbuild:9.0",
			"END WITH SPACE",
			"FROM redis:7 AS final",
		].join("\n");
		expect(fromDocker(source, "image.Dockerfile")?.dependencies).toEqual([
			{ name: "library/alpine", requirement: "3.18", alias: "base" },
			{ name: "library/redis", requirement: "7", alias: "final" },
		]);
	});

	it("reads direct Compose service images and excludes builds and unresolved references", () => {
		const source =
			"x-image: &public redis:7.2-alpine\nservices:\n" +
			"  web: { image: docker.io/example/public:v2.1.0-bookworm }\n" +
			"  cache: { image: *public }\n" +
			"  floating: { image: nginx }\n" +
			"  opaque: { image: debian:bookworm }\n" +
			"  local: { image: local-build:1, build: . }\n" +
			"  private: { image: registry.example.com/example/private:1 }\n" +
			`  dynamic: { image: 'redis:\${REDIS_TAG}' }\n` +
			"  pinned: { image: 'nginx@sha256:ad0987ab' }\n";
		expect(
			fromDocker(source, "docker-compose.override.yml")?.dependencies,
		).toEqual([
			{ name: "example/public", requirement: "v2.1.0-bookworm", alias: "web" },
			{ name: "library/redis", requirement: "7.2-alpine", alias: "cache" },
			{ name: "library/nginx", requirement: "latest", alias: "floating" },
			{ name: "library/debian", requirement: "bookworm", alias: "opaque" },
		]);
	});

	it("limits Compose alias expansion and rejects unsupported document types", () => {
		const repeated = Array.from(
			{ length: 33 },
			(_, i) => `  image${i}: { image: *image }`,
		).join("\n");
		expect(() =>
			fromDocker(
				`x-preset: &image redis:7\nservices:\n${repeated}`,
				"compose.yml",
			),
		).toThrow("Invalid Docker Compose file");
		expect(() =>
			fromDocker("services: !!js/function 'noop'", "compose.yml"),
		).toThrow("Invalid Docker Compose file");
		expect(fromDocker("services: {}", "pnpm-lock.yaml")).toBeNull();
	});

	it("compares numeric tags only when precision, prefix and variant match", () => {
		expect(compareDockerTags("v21-alpine3.19", "v20-alpine3.19")).toBe(1);
		expect(compareDockerTags("7.10", "7.9")).toBe(1);
		expect(compareDockerTags("7.2.1", "7.2")).toBeUndefined();
		expect(compareDockerTags("7.2-slim", "7.2-bookworm-slim")).toBeUndefined();
		expect(compareDockerTags("7.2", "v7.2")).toBeUndefined();
		for (const tag of [
			"latest",
			"next",
			"bookworm",
			"12.1.0-rc1",
			"12.2-beta.3",
			"9007199254740992.2.1",
			"01.2",
		])
			expect(dockerTagVersion(tag)).toBeUndefined();
	});

	it.each([
		"example.com/name",
		"example.com:5000/name",
		"localhost/image",
		"../image",
		"docker.io//image",
		"https://docker.io/image",
		"docker.io/team/name/inner",
	])("rejects unsupported repository %s", (name) => {
		expect(normalizeDockerRepository(name)).toBeUndefined();
	});
});
