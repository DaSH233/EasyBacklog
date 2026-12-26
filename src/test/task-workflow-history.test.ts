import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import assert from "node:assert/strict";
import { Core } from "../core/backlog.ts";
import { loadTaskDetail } from "../core/task-detail.ts";
import { taskViewJson } from "../formatters/json-output.ts";
import { formatTaskPlainText } from "../formatters/task-plain-text.ts";
import { parseTask } from "../markdown/parser.ts";
import { taskRow } from "../server/task-rows.ts";
import { createTestDirOutsideRepository, initializeFilesystemTestProject, safeCleanup } from "./test-utils.ts";

describe("Task workflow history", () => {
	let dir: string;
	let core: Core;
	beforeEach(async () => {
		dir = await createTestDirOutsideRepository("workflow-history");
		core = new Core(dir);
		await initializeFilesystemTestProject(core, "History");
	});
	afterEach(async () => {
		core.disposeContentStore();
		await safeCleanup(dir);
	});
	const make = async () =>
		(
			await core.createTaskFromInput(
				{ title: "Test", acceptanceCriteria: [{ text: "A" }, { text: "B" }], definitionOfDoneAdd: ["D"] },
				false,
			)
		).task;
	it("groups status and checklist changes, including repeated visits and archival, outside list rows", async () => {
		const { id } = await make();
		await core.updateTaskFromInput(id, { status: "In Progress" }, false);
		await core.updateTaskFromInput(
			id,
			{ status: "Done", checkAcceptanceCriteria: [1, 2], checkDefinitionOfDone: [1] },
			false,
		);
		await core.updateTaskFromInput(id, { status: "In Progress", uncheckAcceptanceCriteria: [1] }, false);
		await core.updateTaskFromInput(id, { status: "Done", checkAcceptanceCriteria: [1] }, false);
		await core.updateTaskFromInput(id, { status: "Done", title: "Renamed", checkAcceptanceCriteria: [1] }, false);
		await core.archiveTask(id, false);
		const task = (await core.filesystem.listArchivedTasks())[0];
		assert(task?.workflowHistory);
		const history = task.workflowHistory;
		expect(history.map((e) => e.status)).toEqual(["To Do", "In Progress", "Done", "In Progress", "Done"]);
		expect(history[2]).toMatchObject({ from: "In Progress", checked: { ac: [1, 2], dod: [1] } });
		expect(history[3]?.unchecked).toEqual({ ac: [1] });
		expect(history.every((e) => e.at.endsWith("Z") && !Object.hasOwn(e, "author"))).toBe(true);
		expect(taskRow(task)).not.toHaveProperty("workflowHistory");
		const detail = await loadTaskDetail(core, task);
		expect(taskViewJson(detail, dir).task.workflowHistory).toHaveLength(5);
		expect(formatTaskPlainText(detail)).toContain("Done -> In Progress");
	});
	it("does not infer history or successful checks on older or force-completed tasks", async () => {
		const a = await make();
		const file = a.filePath;
		assert(file);
		const raw = (await Bun.file(file).text()).replace(/workflow_history:[\s\S]*?(?=^---$)/m, "owner_note: legacy\n");
		await Bun.write(file, raw);
		await core.updateTaskFromInput(a.id, { title: "New" }, false);
		const legacy = await core.fs.loadTask(a.id);
		assert(legacy);
		expect(legacy.workflowHistory).toBeUndefined();
		expect(formatTaskPlainText(await loadTaskDetail(core, legacy))).toContain("Earlier history is unknown");
		await expect(core.updateTaskFromInput(a.id, { status: "Done" }, false)).rejects.toThrow();
		await core.updateTaskFromInput(a.id, { status: "Done", force: true }, false);
		const stored = await core.fs.loadTask(a.id);
		expect(stored?.workflowHistory).toHaveLength(1);
		expect(stored?.workflowHistory?.[0]?.checked).toBeUndefined();
		expect(await Bun.file(file).text()).toContain("owner_note: legacy");
	});
	it("keeps the same history through demotion and both kinds of promotion", async () => {
		const { id } = await make();
		const draft = await core.demoteTask(id, false);
		assert(draft.newId);
		const promoted = await core.promoteDraft(draft.newId, false);
		assert(promoted);
		const moved = await core.editTaskOrDraft(promoted.newId, { status: "Draft" }, false);
		const next = await core.editTaskOrDraft(moved.task.id, { status: "In Progress" }, false);
		expect(next.task.workflowHistory?.map((e) => e.status)).toEqual([
			"To Do",
			"Draft",
			"To Do",
			"Draft",
			"In Progress",
		]);
	});
	it("appends once per task in a board move and ignores ordinal and title changes", async () => {
		const a = await make();
		const b = await make();
		await core.moveTasksToStatus({ taskIds: [a.id, b.id], targetStatus: "In Progress", autoCommit: false });
		for (const task of [a, b]) {
			await core.updateTaskFromInput(task.id, { title: "edited", ordinal: 90 }, false);
			expect((await core.fs.loadTask(task.id))?.workflowHistory?.map((e) => e.status)).toEqual([
				"To Do",
				"In Progress",
			]);
		}
	});
	it("uses saved positions without rewriting past checklist numbers", async () => {
		const { id } = await make();
		await core.updateTaskFromInput(id, { checkAcceptanceCriteria: [2], checkDefinitionOfDone: [1] }, false);
		await core.updateTaskFromInput(id, { removeAcceptanceCriteria: [1] }, false);
		await core.updateTaskFromInput(id, { uncheckAcceptanceCriteria: [1], uncheckDefinitionOfDone: [1] }, false);
		const entries = (await core.fs.loadTask(id))?.workflowHistory;
		expect(entries).toHaveLength(3);
		expect(entries?.[1]?.checked).toEqual({ ac: [2], dod: [1] });
		expect(entries?.[2]?.unchecked).toEqual({ ac: [1], dod: [1] });
		expect(entries?.[2]?.status).toBeUndefined();
	});
	it("keeps the saved local history when a caller supplies another branch's events", async () => {
		const initial = await make();
		const local = await core.fs.loadTask(initial.id);
		assert(local);
		const config = await core.fs.loadConfig();
		assert(config);
		await core.fs.saveConfig({ ...config, statuses: ["To Do", "Review", "Done"] });
		await core.updateTask(
			{
				...local,
				status: "Review",
				workflowHistory: [{ at: "2020-01-01T00:00:00Z", status: "Foreign" }],
			},
			false,
		);
		const stored = await core.fs.loadTask(initial.id);
		expect(stored?.workflowHistory?.map((entry) => entry.status)).toEqual(["To Do", "Review"]);
	});
	it("keeps a stale or locked writer from appending an event", async () => {
		const initial = await make();
		const other = new Core(dir);
		try {
			const stale = await other.fs.loadTask(initial.id);
			assert(stale?.revision);
			await core.fs.withTaskLock(stale, async () => {
				await expect(other.updateTaskFromInput(initial.id, { status: "In Progress" }, false)).rejects.toThrow(
					/modified|lock/i,
				);
			});
			await core.updateTaskFromInput(initial.id, { checkAcceptanceCriteria: [1] }, false);
			await expect(
				other.updateTaskFromInput(initial.id, { expectedRevision: stale.revision, status: "In Progress" }, false),
			).rejects.toThrow();
			const saved = await core.fs.loadTask(initial.id);
			expect(saved?.workflowHistory?.map((event) => event.status)).toEqual(["To Do", undefined]);
			expect(saved?.workflowHistory?.[1]?.checked).toEqual({ ac: [1] });
		} finally {
			other.disposeContentStore();
		}
	});
	it("refuses to overwrite incompatible history", async () => {
		const task = await make();
		assert(task.filePath);
		const before = (await Bun.file(task.filePath).text()).replace(
			/workflow_history:[\s\S]*?(?=^---$)/m,
			"workflow_history: invalid\n",
		);
		await Bun.write(task.filePath, before);
		await expect(core.updateTaskFromInput(task.id, { title: "unsafe" }, false)).rejects.toThrow(/workflow_history/);
		expect(await Bun.file(task.filePath).text()).toBe(before);
	});
	it("preserves same-second transitions from imported files", () => {
		const raw =
			"---\nid: TASK-1\nworkflow_history:\n  - {at: '2026-02-12T00:00:12Z', status: Review}\n  - {at: '2026-02-12T00:00:12Z', status: Review}\n---\n";
		expect(parseTask(raw).workflowHistory?.map((e) => e.at)).toEqual(["2026-02-12T00:00:12Z", "2026-02-12T00:00:12Z"]);
	});
});
