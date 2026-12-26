import { afterEach, beforeEach, expect, it } from "bun:test";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
import { taskRow } from "../server/task-rows.ts";
import { buildTaskUpdateInput } from "../utils/task-edit-builder.ts";
import { getTestCliPath } from "./test-cli.ts";
import { createTestDirOutsideRepository, initializeFilesystemTestProject, safeCleanup } from "./test-utils.ts";

let dir: string;
let core: Core;
const run = (...args: string[]) => $`bun ${getTestCliPath()} ${args}`.cwd(dir).quiet().nothrow();

beforeEach(async () => {
	dir = await createTestDirOutsideRepository("explicit-changes");
	core = new Core(dir);
	await initializeFilesystemTestProject(core, "Changes");
});
afterEach(async () => {
	core.disposeContentStore();
	await safeCleanup(dir);
});

it("changes one dependency and one file without replacing the rest, and rejects conflicting edits", async () => {
	const a = (await core.createTaskFromInput({ title: "A" })).task;
	const b = (await core.createTaskFromInput({ title: "B" })).task;
	const c = (
		await core.createTaskFromInput({ title: "C", dependencies: [a.id], modifiedFiles: ["a", "b"], assignee: ["alex"] })
	).task;
	const edit = (...args: string[]) => run("task", "edit", c.id, ...args);
	expect(
		(
			await edit(
				"--remove-dep",
				"01",
				"--add-dep",
				b.id,
				"--remove-modified-file",
				"a",
				"--add-modified-file",
				"c",
				"--clear-assignees",
			)
		).exitCode,
	).toBe(0);
	const read = () => core.filesystem.loadTask(c.id);
	expect(await read()).toMatchObject({ dependencies: [b.id], modifiedFiles: ["b", "c"], assignee: [] });
	for (const args of [
		["--clear-deps", "--add-dep", a.id],
		["--dep", a.id, "--remove-dep", b.id],
		["--add-dep", "001", "--remove-dep", a.id],
		["--modified-file", "x", "--add-modified-file", "c"],
	]) {
		expect((await edit("--title", "changed", ...args)).exitCode).not.toBe(0);
		expect((await read())?.title).toBe("C");
	}
	expect((await edit("--dep", "", "--clear-modified-files")).stderr.toString()).toContain("--clear-deps");
	expect((await read())?.dependencies).toEqual([]);
	expect((await read())?.modifiedFiles ?? []).toEqual([]);
});

it("keeps omitted content, rejects conflicting flags and distinguishes blank creation from clearing", async () => {
	expect((await run("doc", "create", "Blank", "--content", "")).exitCode).toBe(0);
	const read = async () => (await core.getDocument("doc-1"))?.rawContent;
	expect(await read()).toBe("");
	await core.updateDocumentFromInput({ id: "doc-1", content: "Keep" });
	expect((await run("doc", "update", "doc-1", "--title", "New")).exitCode).toBe(0);
	expect((await run("doc", "update", "doc-1", "--content", "Oops", "--clear-content")).exitCode).not.toBe(0);
	expect(await read()).toBe("Keep");
	expect((await run("doc", "update", "doc-1", "--clear-content")).exitCode).toBe(0);
	expect(await read()).toBe("");
});

it("gives runnable repeated check flags for more than one unchecked item", async () => {
	const { task } = await core.createTaskFromInput({
		title: "Pending",
		acceptanceCriteria: [{ text: "First" }, { text: "Second" }],
	});
	const edit = (...args: string[]) => run("task", "edit", task.id, "--status", "Done", ...args);
	const result = await edit();
	expect(result.stderr.toString()).toContain("--check-ac 1 --check-ac 2");
	expect((await edit("--check-ac", "1", "--check-ac", "2")).exitCode).toBe(0);
});

it("preflights a batch and checks the final merged AC and DoD before any write", async () => {
	const first = (await core.createTaskFromInput({ title: "A" })).task;
	const checklist = { title: "B", acceptanceCriteria: [{ text: "Check" }], definitionOfDoneAdd: ["Ship"] };
	await expect(core.createTaskFromInput({ ...checklist, status: "Done" })).rejects.toThrow("--force");
	const task = (await core.createTaskFromInput(checklist)).task;
	expect(taskRow(task).rowSummary?.hasUncheckedItems).toBe(true);
	const ids = [first.id, task.id];
	const batch = await run("task", "edit", ...ids, "-s", "Done");
	expect(batch.exitCode).not.toBe(0);
	expect(batch.stderr.toString()).toContain("--check-dod 1");
	await expect(core.moveTasksToStatus({ taskIds: ids, targetStatus: "Done" })).rejects.toThrow("--check-ac 1");
	await expect(core.reorderTask({ taskId: task.id, orderedTaskIds: [task.id], targetStatus: "Done" })).rejects.toThrow(
		"--force",
	);
	for (const id of ids) expect((await core.filesystem.loadTask(id))?.status).toBe("To Do");
	expect((await run("task", "edit", task.id, "-s", "Done", "--check-ac", "1", "--check-dod", "1")).exitCode).toBe(0);
	await core.updateTaskFromInput(task.id, { status: "To Do", uncheckAcceptanceCriteria: [1] });
	expect((await run("task", "edit", task.id, "-s", "Done", "--force")).exitCode).toBe(0);
	const result = await core.updateTaskFromInput(task.id, buildTaskUpdateInput({ title: "After", status: "Done" }));
	expect(result.acceptanceCriteriaItems?.[0]?.checked).toBe(false);
	expect(result.status).toBe("Done");
});

it("rejects unknown or ambiguous assignments while preserving historical task values", async () => {
	const a = await core.filesystem.createMilestone("Same");
	await core.filesystem.createMilestone("Same");
	await expect(core.createTaskFromInput({ title: "bad", milestone: "Same" })).rejects.toThrow("Ambiguous");
	const { task } = await core.createTaskFromInput({ title: "ok", milestone: a.id });
	await expect(core.updateTaskFromInput(task.id, { title: "changed", milestone: "Missing" })).rejects.toThrow(
		"Milestone not found",
	);
	expect((await core.filesystem.loadTask(task.id))?.title).toBe("ok");
	await core.filesystem.saveTask({ ...task, milestone: "Historical" });
	expect((await core.updateTaskFromInput(task.id, { title: "kept" })).milestone).toBe("Historical");
	const result = await run("milestone", "list", "--max-count", "1", "--json");
	expect(result.exitCode).toBe(0);
	const list = JSON.parse(result.stdout.toString());
	expect(list.kind).toBe("milestone-list");
	expect(list.milestones).toHaveLength(1);
	expect(list.nextSkip).toBe(1);
});

it("reserves active and archived milestone numbers across local branches with remote operations disabled", async () => {
	await $`git init -b main`.cwd(dir).quiet();
	const config = await core.filesystem.loadConfig();
	if (!config) throw new Error("missing config");
	await core.filesystem.saveConfig({ ...config, filesystemOnly: false, remoteOperations: false });
	const commit = async () => {
		await $`git add backlog`.cwd(dir).quiet();
		await $`git -c user.name=Test -c user.email=test@example.invalid commit -m fixture`.cwd(dir).quiet();
	};
	await commit();
	await $`git switch -c feature`.cwd(dir).quiet();
	const first = await core.filesystem.createMilestone("First");
	await commit();
	await $`git switch main`.cwd(dir).quiet();
	const second = await core.filesystem.createMilestone("Second");
	expect(first.id).toBe("m-0");
	expect(second.id).toBe("m-1");
	// The frontmatter, including in another branch's archive, owns the number.
	await core.filesystem.archiveMilestone(second.id);
	const archived = await core.filesystem.getMilestoneFilePath(second.id, "archived");
	if (!archived) throw new Error("Missing archived milestone");
	await Bun.write(archived, (await Bun.file(archived).text()).replace("id: m-1", "id: m-07"));
	await commit();
	await $`git switch feature`.cwd(dir).quiet();
	expect((await core.filesystem.createMilestone("Third")).id).toBe("m-8");
});

it("reserves uncommitted milestone numbers across linked worktrees", async () => {
	await $`git init -b main`.cwd(dir).quiet();
	const config = await core.filesystem.loadConfig();
	if (!config) throw new Error("missing config");
	await core.filesystem.saveConfig({ ...config, filesystemOnly: false, remoteOperations: false });
	await $`git add backlog`.cwd(dir).quiet();
	await $`git -c user.name=Test -c user.email=test@example.invalid commit -m base`.cwd(dir).quiet();
	await $`git worktree add -b second linked`.cwd(dir).quiet();
	const other = new Core(join(dir, "linked"));
	try {
		const created = await other.filesystem.createMilestone("On second");
		expect(created.id).toBe("m-0");
		expect((await core.filesystem.createMilestone("On main")).id).toBe("m-1");
		await core.filesystem.archiveMilestone("m-1");
		expect((await other.filesystem.createMilestone("Next")).id).toBe("m-2");
	} finally {
		other.disposeContentStore();
	}
});

it("keeps a single task identity after squash and amend on a branch with the same task path", async () => {
	await $`git init -b main`.cwd(dir).quiet();
	await $`git config user.name Test`.cwd(dir).quiet();
	await $`git config user.email test@example.invalid`.cwd(dir).quiet();
	const config = await core.filesystem.loadConfig();
	if (!config) throw new Error("missing config");
	await core.filesystem.saveConfig({
		...config,
		filesystemOnly: false,
		remoteOperations: false,
		checkActiveBranches: true,
	});
	await $`git add backlog`.cwd(dir).quiet();
	await $`git commit -m base`.cwd(dir).quiet();
	await $`git switch -c feature`.cwd(dir).quiet();
	const { task } = await core.createTaskFromInput({ title: "Squashed", description: "First" }, false);
	await $`git add backlog`.cwd(dir).quiet();
	await $`git commit -m create`.cwd(dir).quiet();
	await $`git switch main`.cwd(dir).quiet();
	await $`git merge --squash feature`.cwd(dir).quiet();
	await core.filesystem.saveTask({ ...task, description: "Squash edit" });
	await $`git add backlog`.cwd(dir).quiet();
	await $`git commit -m squash`.cwd(dir).quiet();
	const verify = async () => {
		const reader = new Core(dir);
		try {
			const store = await reader.getContentStore();
			expect(store.getTaskCorpusSnapshot().branchStateEntries?.some((entry) => entry.branch === "feature")).toBe(true);
			expect(store.resolveTaskForRead(task.id).status).toBe("found");
			expect(store.getTasks()).toHaveLength(1);
		} finally {
			reader.disposeContentStore();
		}
	};
	await verify();
	await core.filesystem.saveTask({ ...task, description: "Amend edit" });
	await $`git add backlog`.cwd(dir).quiet();
	await $`git commit --amend --no-edit`.cwd(dir).quiet();
	await verify();
});

it("rejects multiline defaults and DoD before writing even through the low-level serializers", async () => {
	const config = await core.filesystem.loadConfig();
	if (!config) throw new Error("missing config");
	await expect(
		core.filesystem.saveConfig({ ...config, projectName: "changed", definitionOfDone: ["invalid\n"] }),
	).rejects.toThrow("single line");
	expect((await core.filesystem.loadConfig())?.projectName).toBe("Changes");
	const { task } = await core.createTaskFromInput({ title: "Original" });
	await expect(
		core.filesystem.saveTask({
			...task,
			title: "changed",
			definitionOfDoneItems: [{ index: 1, text: "one\ntwo", checked: false }],
		}),
	).rejects.toThrow("single line");
	expect((await core.filesystem.loadTask(task.id))?.title).toBe("Original");
});
