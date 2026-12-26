import { afterEach, beforeEach, expect, it } from "bun:test";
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
