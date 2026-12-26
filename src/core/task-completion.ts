import { taskAcceptanceCriteria, taskDefinitionOfDone } from "../markdown/task-body.ts";
import type { Task } from "../types/index.ts";
import { isTerminalStatus } from "../utils/terminal-status.ts";

type TaskChecklists = Pick<
	Task,
	"acceptanceCriteriaItems" | "definitionOfDoneItems" | "rowSummary" | "rawContent" | "bodyDeferred"
>;

function uncheckedIndexes(items: { checked: boolean; index: number }[]) {
	return items.filter((item) => !item.checked).map((item) => item.index);
}

/** A browser row has no checklists. It carries the answer the server computed here. */
export function hasUncheckedItems(task: TaskChecklists, criteria = taskAcceptanceCriteria(task)): boolean {
	if (task.rowSummary) return !!task.rowSummary.hasUncheckedItems;
	return criteria.some((item) => !item.checked) || taskDefinitionOfDone(task).some((item) => !item.checked);
}

/** Boards can ask before submitting a move using just the displayed task. */
export function needsCompletionOverride(
	task: TaskChecklists,
	targetStatus: string,
	statuses: readonly string[],
	previousStatus?: string,
): boolean {
	if (!isTerminalStatus(targetStatus, statuses) || isTerminalStatus(previousStatus, statuses)) return false;
	return hasUncheckedItems(task);
}

export class TaskCompletionConflict extends Error {
	/** Names the open items only. The message adds the options of `task edit`, the prompt adds a question. */
	readonly reason: string;
	readonly unchecked: { id: string; acceptanceCriteria: number[]; definitionOfDone: number[] }[];
	readonly prompt: string;

	constructor(tasks: (TaskChecklists & Pick<Task, "id">)[], status: string) {
		const unchecked = tasks.map((task) => ({
			id: task.id,
			acceptanceCriteria: uncheckedIndexes(taskAcceptanceCriteria(task)),
			definitionOfDone: uncheckedIndexes(taskDefinitionOfDone(task)),
		}));
		const reasons: string[] = [];
		const instructions: string[] = [];
		for (const { id, acceptanceCriteria, definitionOfDone } of unchecked) {
			const lists = [];
			if (acceptanceCriteria.length) lists.push(`Unchecked acceptance criteria: ${acceptanceCriteria.join(", ")}.`);
			if (definitionOfDone.length) lists.push(`Unchecked Definition of Done items: ${definitionOfDone.join(", ")}.`);
			const reason = `${id} — ${lists.join(" ")}`;
			const flags = [
				...acceptanceCriteria.map((i) => `--check-ac ${i}`),
				...definitionOfDone.map((i) => `--check-dod ${i}`),
			];
			reasons.push(reason);
			instructions.push(`${reason} Check them with ${flags.join(" ")}.`);
		}
		super(`${instructions.join("\n")} Or use --force to finish anyway.`);
		this.reason = reasons.join("\n");
		this.unchecked = unchecked;
		this.prompt = `${this.reason} Move to "${status}" anyway?`;
	}
}

/** Check the final checklist state, only on entry to the configured final column. */
export function assertCompletion(
	task: Task,
	status: string,
	statuses: readonly string[],
	previous?: string,
	force?: boolean,
) {
	if (force !== true && needsCompletionOverride(task, status, statuses, previous)) {
		throw new TaskCompletionConflict([task], status);
	}
}

/** Batch status changes cannot edit checklists. Name every affected task before allowing a single override. */
export function assertBatchCompletion(tasks: Task[], status: string, statuses: readonly string[], force?: boolean) {
	if (force === true) return;
	const pending = tasks.filter((task) => needsCompletionOverride(task, status, statuses, task.status));
	if (pending.length) throw new TaskCompletionConflict(pending, status);
}
