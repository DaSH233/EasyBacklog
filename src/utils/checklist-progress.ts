import type { Task } from "../types/index.ts";

export function getAcceptanceCriteriaProgressCounts(
	task: Pick<Task, "acceptanceCriteriaItems" | "rowSummary">,
): { checked: number; total: number } | null {
	if (task.rowSummary) return task.rowSummary.acceptance;
	const criteria = task.acceptanceCriteriaItems ?? [];
	if (criteria.length === 0) return null;

	return {
		checked: criteria.reduce((total, criterion) => total + Number(criterion.checked), 0),
		total: criteria.length,
	};
}
