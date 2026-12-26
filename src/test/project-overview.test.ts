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
		[row("DRAFT-1", "Draft")],
	);
	expect(data.statuses.map((s) => s.count)).toEqual([3, 1, 1]);
	expect(data.total).toBe(5);
	expect(data.done).toBe(1);
	expect(data.upNext.map((t) => t.id)).toEqual([ready.id]);
	expect(data.inProgress.map((t) => t.id)).toEqual([working.id]);
	expect(data.blocked.map((t) => t.id)).toEqual(["TASK-3", "TASK-5"]);
	expect(data.questions).toMatchObject([{ index: 3, body: "Q3", more: 2 }]);
	expect(data.drafts[0]?.id).toBe("DRAFT-1");
	expect(data.proposed).toEqual([{ id: "doc-1", title: "Proposed" }]);
	expect(data.recentlyCompleted.map((t) => t.id)).toEqual(["TASK-4"]);
});
