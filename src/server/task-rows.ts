import { hasUncheckedItems } from "../core/task-completion.ts";
import { taskAcceptanceCriteria } from "../markdown/task-body.ts";
import type { Task } from "../types/index.ts";
import { getAcceptanceCriteriaProgressCounts } from "../utils/checklist-progress.ts";
import { decisionReferenceKey } from "../utils/decision-id.ts";
import { documentReferenceKey } from "../utils/document-id.ts";
import { newestOpenQuestion } from "../utils/task-questions.ts";

/** Only the detail endpoint supplies editable Markdown and revision data. */
export function taskRow(task: Task): Task {
	const acceptanceCriteriaItems = taskAcceptanceCriteria(task);
	const decisionReferences = [
		...(task.references ?? []),
		...(task.documentation ?? []),
		...(task.decisions ?? []),
	].filter((value) => documentReferenceKey(value) || decisionReferenceKey(value));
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
			...(hasUncheckedItems(task, acceptanceCriteriaItems) && { hasUncheckedItems: true }),
			...(decisionReferences?.length && { decisionReferences }),
			openQuestion: newestOpenQuestion(task),
			acceptance: getAcceptanceCriteriaProgressCounts({ acceptanceCriteriaItems }),
		},
	};
}
