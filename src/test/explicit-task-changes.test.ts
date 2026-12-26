import { afterEach, beforeEach, expect, it } from "bun:test";
import { Core } from "../core/backlog.ts";
import { createTestDirOutsideRepository, initializeFilesystemTestProject, safeCleanup } from "./test-utils.ts";

let dir: string;
let core: Core;

beforeEach(async () => {
	dir = await createTestDirOutsideRepository("explicit-changes");
	core = new Core(dir);
	await initializeFilesystemTestProject(core, "Changes");
});
afterEach(async () => {
	core.disposeContentStore();
	await safeCleanup(dir);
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
