import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function releaseVersion(tag) {
	if (!stable.test(tag)) throw new Error("Expected a stable vMAJOR.MINOR.PATCH tag");
	return tag.slice(1);
}

export function checkCI(result, sha) {
	const run = result.workflow_runs?.[0];
	if (!run || run.head_branch !== "main" || run.head_sha !== sha ||
		!["push","workflow_dispatch"].includes(run.event) || run.status !== "completed" || run.conclusion !== "success")
		throw new Error("The latest main CI run must have passed for this exact commit");
}

const files = ["linux", "darwin", "windows"].flatMap(os =>
	["x64", "arm64"].map(cpu => "backlog-" + os + "-" + cpu + (os === "windows" ? ".exe" : "")));

export function checksums(directory) {
	const names = readdirSync(directory);
	if (names.length !== files.length || files.some(name => !names.includes(name))) throw new Error("Expected exactly six release binaries");
	return files.map(name => {
		const data = readFileSync(join(directory, name));
		if (!data.length) throw new Error("Empty binary: " + name);
		return createHash("sha256").update(data).digest("hex") + "  " + name + "\n";
	}).join("");
}

export function releaseNotes(tag, sha, previous, subjects) {
	const changes = subjects.filter(s => !/^(?:chore: (?:sync package.json|prepare v)|.*记录.*提交链接)/i.test(s))
		.map(s => "- " + s.replace(/[\\`*_[\]<>#@]/g, "\\$&")).join("\n");
	const summary = previous ? changes || "维护更新，详见提交记录。" : [
		"首个正式版本支持在本地使用 Markdown 管理任务、草稿、文档和独立决策。",
		"",
		"- 在中文看板中管理里程碑、依赖和待回答问题，查看项目概览与任务变更历史。",
		"- 从任务问答创建决策，追溯替代关系，兼容旧文档编号和链接。",
		"- 通过命令行、终端界面、浏览器或 MCP 访问同一项目。"
	].join("\n");
	return [
		"## EasyBacklog " + tag, "", "### 更新内容", "", summary, "",
		"### 下载与验证", "",
		"按系统选择 linux、darwin（macOS）或 windows，再选择 x64 或 arm64。Windows 文件扩展名为 .exe。",
		"将下载文件的 SHA-256 与 SHA256SUMS 中对应的值比对，确认一致后重命名为 backlog（Windows 为 backlog.exe）。",
		"macOS 和 Linux 用户请运行 `chmod +x backlog`，再运行 `./backlog --version`。Windows 用户请在 PowerShell 运行 `.\\backlog.exe --version`。",
		"", "源码提交 `" + sha + "`", ""
	].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { RELEASE_TAG, GITHUB_SHA } = process.env;
	const tag = RELEASE_TAG || "v" + JSON.parse(readFileSync("package.json", "utf8")).version;
	const version = releaseVersion(tag);
	if (process.argv[2] === "version" && process.env.TARGET) {
		const host = `bun-${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
		if (host !== process.env.TARGET) throw new Error(`Expected ${process.env.TARGET}, running on ${host}`);
	}
	switch (process.argv[2]) {
		case "version":
			console.log(version);
			break;
		case "check-ci":
			checkCI(JSON.parse(readFileSync(0, "utf8")), GITHUB_SHA);
			break;
		case "prepare": {
			const sha = git("rev-parse", "HEAD");
			if (sha !== GITHUB_SHA) throw new Error("Unexpected checkout");
			const previous = git("tag", "--merged", "HEAD", "--sort=-version:refname").split("\n").find(t => stable.test(t));
			if (RELEASE_TAG && previous && version.localeCompare(releaseVersion(previous), "en", { numeric: true }) <= 0)
				throw new Error("Choose a version newer than " + previous);
			const subjects = previous ? git("log", "--first-parent", "--format=%s", previous + "..HEAD").split("\n").filter(Boolean).reverse() : [];
			writeFileSync("binaries/SHA256SUMS", checksums("binaries"));
			writeFileSync("binaries/RELEASE_NOTES.md", releaseNotes(tag, sha, previous, subjects));
			break;
		}
		default: throw new Error("Unknown release operation");
	}
}
