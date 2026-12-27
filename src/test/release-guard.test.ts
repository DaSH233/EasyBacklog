import { expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { checkCI, checksums, releaseNotes, releaseVersion } from "../../.github/scripts/github-release.mjs";
import { checkPackage, checkPlatforms, checkSource } from "../../.github/scripts/release-guard.mjs";

const sha = "a".repeat(40);
const version = "1.2.3";
const tag = "v1.2.3";
const source = { EXPECTED_COMMIT: sha, RELEASE_TAG: tag, GITHUB_REF: "refs/tags/v1.2.3", GITHUB_SHA: sha };
const latest = { tag_name: tag, prerelease: false, draft: false, published_at: "2026-01-01" };
const resume = { ...source, GITHUB_REF: "refs/heads/main", RESUME_TAG: tag, GITHUB_SHA: "b".repeat(40) };
const pkg = { version, gitHead: sha };
const result = (value: unknown, status = 0) => ({ status, stdout: JSON.stringify(value) });
it("allows only the prepared tag or a main resume for the latest stable release", () => {
	checkSource(source);
	checkSource(resume, latest);
	expect(() => checkSource({ ...source, GITHUB_SHA: "other" })).toThrow();
	expect(() => checkSource({ ...resume, GITHUB_REF: "refs/heads/topic" }, latest)).toThrow();
	for (const delta of [{ tag_name: "v2.0.0" }, { draft: true }, { prerelease: true }, { published_at: null }])
		expect(() => checkSource(resume, { ...latest, ...delta })).toThrow();
	expect(() =>
		checkSource({ ...resume, RESUME_TAG: "v1.2.3-rc", RELEASE_TAG: "v1.2.3-rc" }, { ...latest, tag_name: "v1.2.3-rc" }),
	).toThrow();
});
it("accepts only one exact version and source, only launcher E404 permits publishing", () => {
	for (const value of [pkg, [pkg]]) expect(checkPackage(result(value), version, sha, true)).toBe("verified");
	for (const value of [[], [pkg, pkg], { version }, null, { ...pkg, version: "1" }, { ...pkg, gitHead: "other" }])
		expect(() => checkPackage(result(value), version, sha, true)).toThrow();
	const missing = result({ error: { code: "E404" } }, 1);
	expect(checkPackage(missing, version, sha, true)).toBe("missing");
	expect(() => checkPackage(missing, version, sha)).toThrow();
	expect(() => checkPackage(result({ error: { code: "ETIMEDOUT" } }, 1), version, sha, true)).toThrow();
	expect(() => checkPackage({ status: 1, stdout: "" }, version, sha, true)).toThrow();
});
it("requires all platform packages from the prepared source", async () => {
	const names = new Set<string>();
	await checkPlatforms(
		(name: string) => {
			names.add(name);
			return result(pkg);
		},
		version,
		sha,
	);
	expect([...names].sort()).toEqual(
		["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"].map(
			(n) => `easybacklog-${n}`,
		),
	);
	await expect(checkPlatforms(() => result({ version }), version, sha)).rejects.toThrow();
});
it("keeps macOS ARM64 out of routine CI and requires all six builds for previews and releases", () => {
	const load = (name: string) =>
		parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8"), {
			maxAliasCount: 500,
		});
	const ci = load("ci");
	const release = load("release");
	const matrix = load("binaries");
	expect(ci.on.push.branches).toEqual(["main"]);
	expect(ci.on).toHaveProperty("workflow_dispatch");
	expect(ci.jobs.test.strategy.matrix.include.map(({ os }: { os: string }) => os)).toEqual([
		"ubuntu-latest",
		"macos-26-intel",
		"windows-latest",
	]);
	expect(ci.jobs["build-test"].with?.tag).toBeUndefined();
	expect(matrix.on.workflow_call.inputs.tag.default).toBe("");
	expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
	expect(release.on.workflow_dispatch.inputs.tag.required).toBe(true);
	expect(release.jobs.binaries.with.tag).toMatch(/^\$\{\{\s*inputs\.tag\s*\}\}$/);
	expect(release.on.workflow_dispatch.inputs.publish.default).toBe(false);
	expect(release.jobs.publish.if).toContain("inputs.publish == true");
	expect(release.jobs.publish.if).toContain("refs/heads/main");
	expect(release.jobs.publish.needs).toBe("binaries");
	expect(release.jobs.binaries.uses).toBe(ci.jobs["build-test"].uses);
	expect(matrix.jobs.build.strategy.matrix.include).toEqual([
		{ os: "ubuntu-latest", target: "bun-linux-x64" },
		{ os: "ubuntu-24.04-arm", target: "bun-linux-arm64" },
		{ os: "macos-26-intel", target: "bun-darwin-x64" },
		{ os: "windows-latest", target: "bun-windows-x64" },
		{ os: "windows-11-arm", target: "bun-windows-arm64" },
	]);
	const arm = matrix.jobs["build-macos-arm64"];
	expect(arm.if).toBe("inputs.tag != ''");
	expect(arm.strategy.matrix.include).toEqual([{ os: "macos-latest", target: "bun-darwin-arm64" }]);
	expect(arm.env).toEqual(matrix.jobs.build.env);
	expect(arm.steps).toEqual(matrix.jobs.build.steps);
	expect(matrix.jobs.verify.if).toBe(arm.if);
	expect(matrix.jobs.verify.needs).toEqual(["build", "build-macos-arm64"]);
	expect(JSON.stringify(matrix.jobs.build.steps)).toContain("smoke-compiled-build.ts");
	expect(JSON.stringify([ci, release, matrix])).not.toMatch(/npm publish|id-token|--force-with-lease/);
	expect(JSON.stringify(release.jobs.publish.steps)).toContain("check-ci");
});
it("rejects stale, missing or failed CI and invalid tags", () => {
	const run = { event: "push", head_branch: "main", head_sha: sha, status: "completed", conclusion: "success" };
	checkCI({ workflow_runs: [run] }, sha);
	for (const delta of [
		{ head_sha: "other" },
		{ event: "pull_request" },
		{ head_branch: "topic" },
		{ status: "queued" },
		{ conclusion: "failure" },
	])
		expect(() => checkCI({ workflow_runs: [{ ...run, ...delta }, run] }, sha)).toThrow();
	expect(() => checkCI({ workflow_runs: [] }, sha)).toThrow();
	expect(releaseVersion(tag)).toBe(version);
	for (const bad of ["1.2.3", "v01.2.3", "v1.2.3-rc", "v1.0.0\nother"]) expect(() => releaseVersion(bad)).toThrow();
});
it("requires exactly six nonempty assets and generates Chinese release notes", () => {
	const dir = mkdtempSync(join(tmpdir(), "release-"));
	try {
		for (const os of ["linux", "windows", "darwin"])
			for (const cpu of ["x64", "arm64"])
				writeFileSync(join(dir, `backlog-${os}-${cpu}${os === "windows" ? ".exe" : ""}`), "abc");
		const sums = checksums(dir);
		expect(sums.trim().split("\n")).toHaveLength(6);
		expect(sums).toContain(
			"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  backlog-windows-arm64.exe",
		);
		writeFileSync(join(dir, "backlog-linux-x64"), "");
		expect(() => checksums(dir)).toThrow("Empty");
		rmSync(join(dir, "backlog-linux-x64"));
		expect(() => checksums(dir)).toThrow("six");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	expect(releaseNotes(tag, sha, "", [])).toContain("首个正式版本");
	expect(releaseNotes(tag, sha, "v1.2.2", ["优化检索", "记录提交链接"])).toContain("- 优化检索");
	expect(releaseNotes(tag, sha, "v1.2.2", ["记录提交链接"])).not.toContain("记录提交链接");
});
