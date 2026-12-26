import { afterEach, beforeEach, expect, it } from "bun:test";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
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
