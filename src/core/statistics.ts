import type { Document, Task } from "../types/index.ts";
import { getPriorityValues, normalizePriorityValue } from "../utils/priority-config.ts";
import { createReadinessGraph, getTaskReadiness, type ReadinessGraph } from "../utils/readiness.ts";
import { needsFeedback } from "../utils/task-questions.ts";
import { createStatusResolver, isInitialStatus, isTerminalStatus } from "../utils/terminal-status.ts";
import { parseStoredUtcDate } from "../utils/utc-timestamp.ts";

const day = 86400000;
export function statisticsDays(value: string | undefined): number | null {
	if (value === undefined || value === "all") return null;
	if (!/^[1-9]\d*$/.test(value) || Number(value) > 3650) throw new Error("Use --days 1-3650 or all.");
	return Number(value);
}

// Earlier observed completions count even after a reopen. Never interpolate missing transitions.
export function lastCompletion(task: Task, statuses: readonly string[], now: Date): number | undefined {
	if (task.workflowHistoryError || !task.workflowHistory?.length) return;
	const created = parseStoredUtcDate(task.createdDate)?.getTime();
	let previous: number | undefined;
	let last: number | undefined;
	let state: string | undefined;
	for (const event of task.workflowHistory) {
		if (event.status === undefined) continue;
		if (!event.status.trim()) return;
		if (state && event.from && event.from.trim().toLowerCase() !== state.trim().toLowerCase()) return;
		const at = parseStoredUtcDate(event.at)?.getTime();
		if (
			at === undefined ||
			!Number.isFinite(at) ||
			at > now.getTime() ||
			(created !== undefined && at < created) ||
			(previous !== undefined && at < previous)
		)
			return;
		previous = at;
		const from = event.from ?? state;
		state = event.status;
		if (isTerminalStatus(state, statuses) && !isTerminalStatus(from, statuses)) last = at;
	}
	return state?.trim().toLowerCase() === task.status.trim().toLowerCase() ? last : undefined;
}

export function pendingWork(tasks: Task[], documents: Document[], drafts: Task[], graph: ReadinessGraph) {
	const proposals = documents.filter(
		(d) => !d.archived && d.type === "decision" && d.decisionStatus === "proposed",
	).length;
	const waiting = { questions: 0, proposals, drafts: drafts.length, total: 0 };
	const candidates = new Map<
		string,
		{ id: string; title: string; status: string; blocked: boolean; needsFeedback: boolean; count: number }
	>();
	const counts = new Map<string, number>();
	const remaining = new Map<string, number>();
	const reverse = new Map<string, string[]>();
	const queue: string[] = [];
	const readiness = new Map<Task, ReturnType<typeof getTaskReadiness>>();
	for (const task of tasks) {
		if (task.source === "archived") continue;
		const feedback = needsFeedback(task);
		if (feedback) waiting.questions++;
		if (isTerminalStatus(task.status, graph.statuses)) continue;
		const ready = getTaskReadiness(task, graph);
		readiness.set(task, ready);
		if (graph.isAmbiguous(task.id)) continue;
		// Readiness resolves every alias to the stored ID. Count each prerequisite once.
		const key = task.id;
		const blockers = new Set(ready.blockingDependencies);
		remaining.set(key, blockers.size);
		if (!blockers.size) queue.push(key);
		for (const blocker of blockers) {
			const dependents = reverse.get(blocker) ?? [];
			dependents.push(key);
			reverse.set(blocker, dependents);
		}
		candidates.set(key, {
			id: task.id,
			title: task.title,
			status: task.status,
			blocked: ready.isBlocked,
			needsFeedback: feedback,
			count: 0,
		});
		if (!isInitialStatus(task.status, graph.statuses) || ready.missingDependencies.length) continue;

		const blocker = blockers.values().next().value;
		if (blocker && blockers.size === 1 && blocker !== key) counts.set(blocker, (counts.get(blocker) ?? 0) + 1);
	}
	waiting.total = waiting.questions + waiting.proposals + waiting.drafts;
	// Resolve from leaves so cycles and tasks depending on cycles never advertise a gain.
	for (const key of queue) {
		for (const dependent of reverse.get(key) ?? []) {
			const count = (remaining.get(dependent) ?? 0) - 1;
			remaining.set(dependent, count);
			if (count === 0) queue.push(dependent);
		}
	}
	const unblockers = [];
	for (const [key, count] of counts) {
		const item = candidates.get(key);
		if (item && remaining.get(key) === 0) unblockers.push({ ...item, count });
	}
	unblockers.sort(
		(a, b) =>
			Number(a.blocked) - Number(b.blocked) ||
			b.count - a.count ||
			a.id.localeCompare(b.id, undefined, { numeric: true }),
	);
	return { readiness, summary: { waiting, unblockers, unblockerCount: unblockers.length } };
}
type WorkSummary = ReturnType<typeof pendingWork>["summary"];
export interface TaskStatistics extends WorkSummary {
	period: {
		days: number | null;
		asOf: string;
		created: number;
		completed: number;
		unknown: number;
		durationSamples: number;
		averageDays: number | null;
	};
	boardTasks: number;
	statusCounts: Map<string, number>;
	priorityCounts: Map<string, number>;
	noPriorityCount: number;
	totalTasks: number;
	completedTasks: number;
	completionPercentage: number;
	draftCount: number;
	recentActivity: {
		created: Task[];
		updated: Task[];
	};
	projectHealth: {
		averageTaskAge: number;
		ageSamples: number;
		staleCount: number;
		blockedCount: number;
		staleTasks: Task[];
		blockedTasks: (Task & { missingDependencies?: string[] })[];
	};
}

/**
 * Calculate comprehensive task statistics for the overview
 */
export function getTaskStatistics(
	tasks: Task[],
	drafts: Task[],
	statuses: string[],
	priorityOrder?: readonly string[],
	options: { ambiguousIds?: ReadonlySet<string>; now?: Date; days?: number | null; documents?: Document[] } = {},
): TaskStatistics {
	const resolveStatus = createStatusResolver(statuses);
	const statusCounts = new Map<string, number>();
	const priorityCounts = new Map<string, number>();

	// Initialize status counts
	for (const status of statuses) {
		statusCounts.set(status, 0);
	}

	// Initialize priority counts
	for (const priority of getPriorityValues(priorityOrder)) {
		priorityCounts.set(priority, 0);
	}

	let completedTasks = 0;
	let noPriorityCount = 0;
	const graph = createReadinessGraph({ tasks, statuses, ambiguousIds: options.ambiguousIds });
	const { readiness: readinessByTask, summary: pending } = pendingWork(tasks, options.documents ?? [], drafts, graph);
	const now = options.now ?? new Date();
	const days = options.days ?? null;
	const cutoff = days === null ? Number.NEGATIVE_INFINITY : now.getTime() - days * day;
	const period: TaskStatistics["period"] = {
		days,
		asOf: now.toISOString(),
		created: 0,
		completed: 0,
		unknown: 0,
		durationSamples: 0,
		averageDays: null,
	};
	let durationMs = 0;
	let boardTasks = 0;
	const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
	const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

	const recentlyCreated: Task[] = [];
	const recentlyUpdated: Task[] = [];
	const staleTasks: Task[] = [];
	const blockedTasks: TaskStatistics["projectHealth"]["blockedTasks"] = [];
	let totalAge = 0;
	let taskCount = 0;

	// Count board tasks and archived final-status work. Dependencies still use the full corpus.
	for (const task of tasks) {
		const completed = isTerminalStatus(task.status, statuses);
		const created = parseStoredUtcDate(task.createdDate)?.getTime();
		const completion =
			task.workflowHistory?.length && !graph.isAmbiguous(task.id) ? lastCompletion(task, statuses, now) : undefined;
		if (created !== undefined && created >= cutoff && created <= now.getTime()) period.created++;
		if (completion !== undefined && completion >= cutoff) {
			period.completed++;
			if (created !== undefined && Number.isFinite(created) && created <= completion) {
				period.durationSamples++;
				durationMs += completion - created;
			}
		}
		if (completed && completion === undefined) period.unknown++;
		if (!task.status || (task.source === "archived" && !completed)) {
			continue;
		}

		if (task.source !== "archived") boardTasks++;
		// Count by status
		const status = resolveStatus(task.status);
		statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);

		// Count completed tasks
		if (completed) {
			completedTasks++;
		}

		// Count by priority
		const priority = normalizePriorityValue(task.priority);
		if (priority) {
			const priorityCount = priorityCounts.get(priority) || 0;
			priorityCounts.set(priority, priorityCount + 1);
		} else {
			noPriorityCount++;
		}

		if (created !== undefined && Number.isFinite(created) && created <= now.getTime()) {
			if (created >= oneWeekAgo.getTime()) recentlyCreated.push(task);
			const end = completed ? completion : now.getTime();
			if (end !== undefined) {
				totalAge += Math.floor((end - created) / day);
				taskCount++;
			}
		}
		const updated = parseStoredUtcDate(task.updatedDate)?.getTime();
		if (updated !== undefined && updated >= oneWeekAgo.getTime() && updated <= now.getTime())
			recentlyUpdated.push(task);
		// Identify unfinished tasks whose last update was over 30 days ago.
		if (!completed) {
			const lastDate = task.updatedDate || task.createdDate;
			if (lastDate) {
				const date = parseStoredUtcDate(lastDate) ?? new Date(Number.NaN);
				if (date < oneMonthAgo) {
					staleTasks.push(task);
				}
			}
		}

		const readiness = readinessByTask.get(task);
		if (readiness?.isBlocked)
			blockedTasks.push(
				readiness.missingDependencies.length ? { ...task, missingDependencies: readiness.missingDependencies } : task,
			);
	}

	// Sort recent activity by date
	recentlyCreated.sort((a, b) => {
		const dateA = parseStoredUtcDate(a.createdDate) ?? new Date(0);
		const dateB = parseStoredUtcDate(b.createdDate) ?? new Date(0);
		return dateB.getTime() - dateA.getTime();
	});

	recentlyUpdated.sort((a, b) => {
		const dateA = parseStoredUtcDate(a.updatedDate) ?? new Date(0);
		const dateB = parseStoredUtcDate(b.updatedDate) ?? new Date(0);
		return dateB.getTime() - dateA.getTime();
	});

	// Calculate average task age
	const averageTaskAge = taskCount > 0 ? Math.round(totalAge / taskCount) : 0;

	// Calculate completion percentage (only count tasks with valid status)
	const totalTasks = Array.from(statusCounts.values()).reduce((sum, count) => sum + count, 0);
	const completionPercentage = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

	if (period.durationSamples) period.averageDays = Number((durationMs / day / period.durationSamples).toFixed(2));

	return {
		...pending,
		unblockers: pending.unblockers.slice(0, 5),
		period,
		boardTasks,
		statusCounts,
		priorityCounts,
		noPriorityCount,
		totalTasks,
		completedTasks,
		completionPercentage,
		draftCount: drafts.length,
		recentActivity: {
			created: recentlyCreated.slice(0, 5), // Top 5 most recent
			updated: recentlyUpdated.slice(0, 5), // Top 5 most recent
		},
		projectHealth: {
			averageTaskAge,
			ageSamples: taskCount,
			staleCount: staleTasks.length,
			blockedCount: blockedTasks.length,
			staleTasks: staleTasks.slice(0, 5), // Top 5 stale tasks
			blockedTasks: blockedTasks.slice(0, 5), // Top 5 blocked tasks
		},
	};
}
