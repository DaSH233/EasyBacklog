import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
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
it("gates publication on source, metadata and both three-OS installation matrices", () => {
	const { jobs } = parse(readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"), {
		maxAliasCount: 500,
	});
	expect(jobs.build.if).toBe("inputs.resume_launcher_for == ''");
	for (const key of ["publish-binaries", "github-release"]) expect(jobs[key].needs).toBe("build");
	const verify = jobs["verify-platform-packages"];
	expect(verify.needs).toEqual(["verify-source", "publish-binaries"]);
	expect(verify.if).toContain("needs.verify-source.result == 'success'");
	expect(verify.if).toContain("needs.publish-binaries.result == 'skipped'");
	for (const job of [verify, jobs["install-sanity"]]) {
		expect(job.strategy.matrix.os).toEqual(["ubuntu-latest", "macos-latest", "windows-latest"]);
		expect(JSON.stringify(job.steps)).toContain("RELEASE_TAG");
	}
	const launcher = jobs["npm-publish"];
	expect(launcher.needs).toBe("verify-platform-packages");
	expect(launcher.if).toContain("needs.verify-platform-packages.result == 'success'");
	expect(launcher.steps.at(-1).if).toBe("steps.launcher.outputs.state == 'missing'");
	expect(jobs["install-sanity"].needs).toBe("npm-publish");
	expect(jobs["sync-version"].if).toContain("needs.install-sanity.result == 'success'");
});
