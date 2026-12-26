import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { Core } from "../core/backlog.ts";
import {
	createUniqueTestDir,
	initializeFilesystemTestProject,
	initializeTestProject,
	safeCleanup,
} from "./test-utils.ts";

let dir: string;
let core: Core;
beforeEach(async () => {
	dir = createUniqueTestDir("record-guards");
	await mkdir(dir, { recursive: true });
	core = new Core(dir);
	await initializeFilesystemTestProject(core, "Records");
});
afterEach(async () => {
	await safeCleanup(dir);
});
it("rejects a checkout switch during fetch even with the same revision", async () => {
	const git = (...args: string[]) => {
		const p = Bun.spawnSync(
			["git", "-c", "user.email=test@example.invalid", "-c", "user.name=Test", "-c", "commit.gpgsign=false", ...args],
			{ cwd: dir },
		);
		if (p.exitCode) throw Error(p.stderr.toString());
	};
	git("init", "-q", "-b", "main");
	await initializeTestProject(core, "Check");
	const config = await core.fs.loadConfig();
	if (!config) throw Error("config");
	await core.fs.saveConfig({
		...config,
		filesystemOnly: false,
		remoteOperations: false,
		checkActiveBranches: true,
		autoCommit: false,
	});
	const { task } = await core.createTaskFromInput({ title: "Original" }, false);
	await core.fs.saveConfig({ ...config, filesystemOnly: false, checkActiveBranches: true, remoteOperations: true });
	git("add", "backlog");
	git("commit", "-qm", "fixture");
	git("switch", "-qc", "feature");
	const e = new Core(dir);
	const rev = (await e.fs.loadTask(task.id))?.revision;
	e.gitOps.fetch = async () => {
		git("switch", "-q", "main");
	};
	await expect(e.editTaskOrDraft(task.id, { title: "Edited", expectedRevision: rev }, false)).rejects.toThrow(
		"checkout changed",
	);
	expect((await e.fs.loadTask(task.id))?.title).toBe("Original");
	const current = await e.fs.loadTask(task.id);
	const before = await Bun.file(current?.filePath ?? "").text();
	e.openEditor = async () => {
		git("switch", "-q", "--detach", "HEAD");
		return true;
	};
	await expect(
		e.editTaskInTui(task.id, {} as Parameters<Core["editTaskInTui"]>[1], current ?? undefined),
	).rejects.toThrow("checkout changed");
	expect(await Bun.file(current?.filePath ?? "").text()).toBe(before);
});
it("keeps a task reopened before the cleanup lock on the board", async () => {
	const { task } = await core.createTaskFromInput({ title: "finished", status: "Done" }, false);
	const take = core.fs.withTaskLock.bind(core.fs);
	core.fs.withTaskLock = async (row, run) => {
		await new Core(dir).updateTaskFromInput(task.id, { status: "To Do" }, false);
		return take(row, run);
	};
	const result = await core.archiveTerminalStatusTasks([task.id]);
	expect(result.skipped).toHaveLength(1);
	expect((await core.fs.loadTask(task.id))?.status).toBe("To Do");
});
it("uses one locked recheck for a batch and keeps unrelated records moving on contention", async () => {
	const rows = [];
	for (let i = 0; i < 4; i++)
		rows.push((await core.createTaskFromInput({ title: String(i), status: "Done" }, false)).task);
	const ids = rows.map((t) => t.id);
	const list = core.fs.listTasks.bind(core.fs);
	let reads = 0;
	core.fs.listTasks = async (options) => {
		reads++;
		return list(options);
	};
	const result = await core.archiveTerminalStatusTasks(ids.slice(0, 2));
	expect(result.archivedTaskIds).toEqual(ids.slice(0, 2));
	expect(reads).toBe(2);
	const locked = rows[2];
	if (!locked?.filePath) throw Error("fixture");
	const partial = await core.fs.withTaskLock(locked, () => core.archiveTerminalStatusTasks(ids.slice(2)));
	expect(partial.failures.map((f) => f.taskId)).toEqual([locked.id]);
	expect(partial.archivedTaskIds).toEqual(ids.slice(3));
});
it("includes archived drafts in previews and cleans them in place", async () => {
	const { task: a } = await core.createTaskFromInput({ title: "old" });
	const { task: b } = await core.createTaskFromInput({
		title: "draft",
		dependencies: [a.id],
		references: [a.id, "https://example.org"],
	});
	await core.demoteTask(b.id, false);
	await core.archiveDraft("draft-1", false);
	await core.archiveTask(a.id, false);
	const impact = await core.previewTaskRemoval(a.id, "delete");
	expect(impact.affected).toMatchObject([{ kind: "archivedDraft", dependency: true, reference: true }]);
	await core.deleteTask(a.id, false, { expectedImpact: impact.revision });
	expect(await core.fs.listDrafts()).toHaveLength(0);
	await core.restoreAuxiliaryRecord("draft", "draft-1", false);
	expect(await core.fs.loadDraft("draft-1")).toMatchObject({ dependencies: [], references: ["https://example.org"] });
});
it("clears deleted milestones and rejects stale impact", async () => {
	const m = await core.fs.createMilestone("Alpha");
	const { task } = await core.createTaskFromInput({ title: "one", milestone: m.id });
	await core.archiveMilestone(m.id, false);
	const plan = await core.previewAuxiliaryDeletion("milestone", m.id);
	expect(plan.affected[0]?.milestone).toBe(true);
	await core.updateTaskFromInput(task.id, { title: "changed" }, false);
	await expect(core.deleteAuxiliaryRecord("milestone", m.id, false, plan.revision)).rejects.toThrow("preview");
	await core.deleteAuxiliaryRecord("milestone", m.id, false);
	expect((await core.fs.loadTask(task.id))?.milestone).toBeFalsy();
});
it("invalidates promotion previews after allocation or a new reference", async () => {
	const { task } = await core.createTaskFromInput({ title: "draft" });
	await core.demoteTask(task.id, false);
	const preview = await core.previewDraftPromotion("DRAFT-1");
	await core.createTaskFromInput({ title: "new", references: ["DRAFT-1"] });
	await expect(core.promoteDraft("DRAFT-1", false, false, preview.revision)).rejects.toThrow("impact changed");
	expect(await core.fs.listDrafts()).toHaveLength(1);
	expect(await core.fs.listTasks()).toHaveLength(1);
});
it.each(["delete", "promote", "edit"])("handles exact draft links during %s", async (mode) => {
	const { task: a } = await core.createTaskFromInput({ title: "one" });
	await core.demoteTask(a.id, false);
	const { task: b } = await core.createTaskFromInput({ title: "two", references: ["DRAFT-01", "path/DRAFT-1"] });
	let next: string | undefined;
	if (mode === "delete") {
		await core.archiveDraft("draft-1", false);
		await core.deleteAuxiliaryRecord("draft", "draft-1", false);
	} else if (mode === "edit") {
		next = (await core.editTaskOrDraft("draft-1", { status: "To Do" }, false)).task.id;
	} else {
		const preview = await core.previewDraftPromotion("draft-1");
		expect(preview.affected).toEqual([b.id]);
		next = (await core.promoteDraft("draft-1", false, false, preview.revision))?.newId;
	}
	expect((await core.fs.loadTask(b.id))?.references).toEqual(next ? [next, "path/DRAFT-1"] : ["path/DRAFT-1"]);
});
