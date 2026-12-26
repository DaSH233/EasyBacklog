import { taskAcceptanceCriteria } from "../markdown/task-body.ts";
import type { Task } from "../types/index.ts";
import { getAcceptanceCriteriaProgressCounts } from "../utils/checklist-progress.ts";

/** Only the detail endpoint supplies editable Markdown and revision data. */
export function taskRow(task: Task): Task {
	return {
		id: task.id,
		title: task.title,
		status: task.status,
		assignee: task.assignee,
		createdDate: task.createdDate,
		updatedDate: task.updatedDate,
		dueDate: task.dueDate,
		labels: task.labels,
		milestone: task.milestone,
		dependencies: task.dependencies,
		parentTaskId: task.parentTaskId,
		parentTaskTitle: task.parentTaskTitle,
		subtasks: task.subtasks,
		priority: task.priority,
		type: task.type,
		project: task.project,
		ordinal: task.ordinal,
		branch: task.branch,
		source: task.source,
		rowSummary: {
			acceptance: getAcceptanceCriteriaProgressCounts({ acceptanceCriteriaItems: taskAcceptanceCriteria(task) }),
		},
	};
}
