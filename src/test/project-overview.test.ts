import { expect, test } from "bun:test";
import { computeProjectOverview } from "../core/overview.ts";
import type { BacklogConfig, Task } from "../types/index.ts";

const row = (id: string, status: string, dependencies: string[] = []): Task => ({
	id,
	status,
	title: id,
	dependencies,
	assignee: [],
	labels: [],
	createdDate: "2026-03-05",
});

test("overview follows configured status order and includes archived dependencies without counting them", () => {
	const ready = row("TASK-1", "open", ["TASK-7"]);
	const working = row("TASK-2", "Done");
	working.questions = [1, 2, 3].map((index) => ({ index, body: `Q${index}`, createdDate: working.createdDate }));
	const tasks = [
		ready,
		working,
		row("TASK-3", "open", ["TASK-2"]),
		row("TASK-4", "Closed"),
		row("TASK-5", "Open", ["TASK-999"]),
	];
	const data = computeProjectOverview(
		{
			tasks,
			activeTasks: tasks,
			archivedTasks: [row("TASK-7", "Closed")],
			config: { statuses: ["Open", "Done", "Closed"] } as BacklogConfig,
		},
		[
			{
				id: "doc-1",
				title: "Proposed",
				type: "decision",
				decisionStatus: "proposed",
				createdDate: "",
				rawContent: "body",
			},
			{
				id: "doc-2",
				title: "Accepted",
				type: "decision",
				decisionStatus: "accepted",
				createdDate: "",
				rawContent: "hidden",
			},
		],
		[row("DRAFT-1", "Draft"), row("DRAFT-2", "Draft")],
	);
	expect(data.statuses.map((s) => s.count)).toEqual([3, 1, 1]);
	expect(data.total).toBe(5);
	expect(data.done).toBe(1);
	expect(data.upNext.map((t) => t.id)).toEqual([ready.id]);
	expect(data.inProgress.map((t) => t.id)).toEqual([working.id]);
	expect(data.blocked.map((t) => t.id)).toEqual(["TASK-3", "TASK-5"]);
	expect(data.questions).toMatchObject([{ index: 3, body: "Q3", more: 2 }]);
	expect(data.drafts[0]?.id).toBe("DRAFT-1");
	expect(data.waiting).toEqual({ questions: 1, proposals: 1, drafts: 2, total: 4 });
	expect(data.proposed).toEqual([{ id: "doc-1", title: "Proposed" }]);
	expect(data.recentlyCompleted.map((t) => t.id)).toEqual(["TASK-4"]);
});
test("ranks direct gains and excludes cycles, duplicates and unresolved dependencies", () => {
	const tasks = [
		row("TASK-1", "To Do"),
		row("TASK-2", "To Do", ["TASK-1", "TASK-01"]),
		row("TASK-3", "To Do", ["TASK-1"]),
		row("TASK-4", "To Do", ["TASK-1", "TASK-2"]),
		row("TASK-5", "To Do", ["TASK-6"]),
		row("TASK-6", "To Do", ["TASK-5"]),
		row("TASK-7", "To Do", ["TASK-1", "TASK-999"]),
	];
	const data = computeProjectOverview(
		{ tasks, activeTasks: tasks, archivedTasks: [], config: { statuses: ["To Do", "Doing", "Done"] } as BacklogConfig },
		[],
		[],
	);
	expect(data.unblockers.map((t) => [t.id, t.count])).toEqual([["TASK-1", 2]]);
});
test("sorts by last observed completion instead of later edits", () => {
	const tasks = [1, 2, 3].map((i) => ({
		...row(`TASK-${i}`, "Done"),
		createdDate: "2020-01-01",
		updatedDate: `2020-01-2${4 - i}`,
		workflowHistory: i === 3 ? undefined : [{ at: `2020-01-0${i}T12:00:00Z`, status: "Done" }],
	}));
	const data = computeProjectOverview(
		{ tasks, activeTasks: tasks, archivedTasks: [], config: { statuses: ["Open", "Done"] } as BacklogConfig },
		[],
		[],
	);
	expect(data.recentlyCompleted.map((t) => t.id)).toEqual(["TASK-2", "TASK-1", "TASK-3"]);
	expect(data.recentlyCompleted[2]?.completedAt).toBeUndefined();
});
