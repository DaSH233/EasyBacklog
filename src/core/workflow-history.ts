import { taskAcceptanceCriteria, taskDefinitionOfDone } from "../markdown/task-body.ts";
import type { AcceptanceCriterion, ChecklistItemNumbers, Task, WorkflowHistoryEntry } from "../types/index.ts";

/** Use the actual source file, never history merged from another branch or sent by an editor. */
export function recordWorkflowChange(
	previous: Task | undefined,
	task: Task,
	action: "create" | "edit" | "promote" | "demote" | "draft",
) {
	if (previous?.workflowHistoryError) throw new Error(previous.workflowHistoryError);
	const history = previous?.workflowHistory;
	const entering = action === "create" || action === "promote";
	const status = action === "demote" || action === "draft" ? "Draft" : task.status;
	const from = action === "draft" ? "Draft" : previous?.status;
	const entry: WorkflowHistoryEntry = { at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") };
	if (entering || from !== status) {
		entry.status = status;
		if (!entering && from !== undefined) entry.from = from;
	}
	if (previous) {
		const ac = checklistFlips(taskAcceptanceCriteria(previous), taskAcceptanceCriteria(task));
		const dod = checklistFlips(taskDefinitionOfDone(previous), taskDefinitionOfDone(task));
		const checked = itemNumbers(ac.checked, dod.checked);
		const unchecked = itemNumbers(ac.unchecked, dod.unchecked);
		if (checked) entry.checked = checked;
		if (unchecked) entry.unchecked = unchecked;
	}
	if (entry.status !== undefined || entry.checked || entry.unchecked)
		task.workflowHistory = [...(history ?? []), entry];
	else if (history) task.workflowHistory = history;
	else delete task.workflowHistory;
}

/**
 * An item counts as ticked or cleared only when its text is unchanged; added, removed or reworded
 * items are not recorded. Items are matched by text and reported by their number in the saved list.
 */
function checklistFlips(
	before: AcceptanceCriterion[] | undefined,
	after: AcceptanceCriterion[] | undefined,
): { checked: number[]; unchecked: number[] } {
	// Items with the same text pair up in list order.
	const earlier = new Map<string, AcceptanceCriterion[]>();
	for (const item of before ?? []) earlier.set(item.text, [...(earlier.get(item.text) ?? []), item]);

	const flips = { checked: [] as number[], unchecked: [] as number[] };
	// The saved list is numbered 1, 2, 3... in index order.
	const saved = [...(after ?? [])].sort((a, b) => a.index - b.index);
	saved.forEach((item, position) => {
		const match = earlier.get(item.text)?.shift();
		if (!match || match.checked === item.checked) return;
		(item.checked ? flips.checked : flips.unchecked).push(position + 1);
	});
	return flips;
}

function itemNumbers(ac: number[], dod: number[]): ChecklistItemNumbers | undefined {
	if (!ac.length && !dod.length) return undefined;
	const numbers: ChecklistItemNumbers = {};
	if (ac.length) numbers.ac = ac;
	if (dod.length) numbers.dod = dod;
	return numbers;
}
