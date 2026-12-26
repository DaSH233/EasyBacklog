import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";

export function checkSource(env, latest) {
	const { RELEASE_TAG: tag, EXPECTED_COMMIT: commit, GITHUB_REF: ref, GITHUB_SHA: sha, RESUME_TAG: resume } = env;
	if (!/^[a-f0-9]{40}$/.test(commit) || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag))
		throw Error("Invalid release tag or prepared SHA");
	if (resume) {
		if (
			ref !== "refs/heads/main" ||
			resume !== tag ||
			latest?.tag_name !== tag ||
			latest.draft !== false ||
			latest.prerelease !== false ||
			!latest.published_at
		)
			throw Error("Only the latest published stable release may be resumed from main");
	} else if (ref !== "refs/tags/" + tag || sha !== commit) throw Error("Expected the prepared release tag");
}

export function checkPackage(result, version, commit, launcher = false) {
	if (result.error || result.signal) throw Error("npm lookup failed");
	const json = JSON.parse(result.stdout);
	if (result.status !== 0) {
		if (launcher && result.status === 1 && json?.error?.code === "E404" && !json.version && !json.gitHead)
			return "missing";
		throw Error("npm could not verify package metadata");
	}
	const pkg = Array.isArray(json) && json.length === 1 ? json[0] : json;
	if (pkg?.version !== version || pkg.gitHead !== commit || pkg.error) throw Error("Unexpected npm version or gitHead");
	return "verified";
}

const platforms = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "windows-x64", "windows-arm64"];
export async function checkPlatforms(lookup, version, commit, attempts = 1) {
	for (const platform of platforms) {
		const name = "easybacklog-" + platform;
		for (let n = 1; n <= attempts; n++) {
			const result = lookup(name);
			if (result.status !== 0 && n < attempts) {
				await wait(15000);
				continue;
			}
			checkPackage(result, version, commit);
			console.log("Verified", name, version, commit);
			break;
		}
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { RELEASE_TAG, EXPECTED_COMMIT, RESUME_TAG } = process.env;
	const version = RELEASE_TAG.slice(1);
	const lookup = (name) =>
		spawnSync("npm", ["view", name + "@" + version, "version", "gitHead", "--json", "--prefer-online"], {
			encoding: "utf8",
		});
	switch (process.argv[2]) {
		case "source":
			checkSource(process.env, RESUME_TAG ? JSON.parse(readFileSync(0, "utf8")) : undefined);
			break;
		case "platforms":
			await checkPlatforms(lookup, version, EXPECTED_COMMIT, RESUME_TAG ? 1 : 40);
			break;
		case "launcher":
			console.log(checkPackage(lookup("easybacklog"), version, EXPECTED_COMMIT, true));
			break;
		default:
			throw Error("Unknown release check");
	}
}
