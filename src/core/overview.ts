import { DEFAULT_STATUSES } from "../constants/index.ts";
import type { Document, Task } from "../types/index.ts";
import { createReadinessGraph } from "../utils/readiness.ts";
import { newestOpenQuestion } from "../utils/task-questions.ts";
import { sortTasks } from "../utils/task-sorting.ts";
import { createStatusResolver, isTerminalStatus } from "../utils/terminal-status.ts";
import { parseStoredUtcDate } from "../utils/utc-timestamp.ts";
import type { Core } from "./backlog.ts";
import type { TaskCorpusSnapshot } from "./content-store.ts";
import { lastCompletion, pendingWork } from "./statistics.ts";

function summary({ id, title, status, priority, createdDate, updatedDate }: Task) {
	return { id, title, status, priority, createdDate, updatedDate };
}
export type OverviewItem = ReturnType<typeof summary> & { completedAt?: string; missingDependencies?: string[] };

/** Use the same resolved board snapshot for workflow counts, questions and readiness.
 * Archived dependencies can satisfy a task but never contribute to board totals. */
export function computeProjectOverview(corpus: TaskCorpusSnapshot, documents: Document[], drafts: Task[]) {
	const { config, identityIndex } = corpus;
	const statuses = config?.statuses?.length ? config.statuses : DEFAULT_STATUSES;
	const resolve = createStatusResolver(statuses);
	const tasks = sortTasks([...corpus.tasks], undefined, config?.priorities);
	const graph = createReadinessGraph({
		tasks,
		statuses,
		ambiguousIds: identityIndex?.getContestedIds(),
		archivedTasks: identityIndex?.getTasks(true).filter((t) => t.source === "archived") ?? corpus.archivedTasks,
	});
	const { readiness: readinessByTask, summary: pending } = pendingWork(tasks, documents, drafts, graph);
	const counts = new Map<string, number>(statuses.map((status) => [status, 0]));
	const now = new Date();
	const completed: OverviewItem[] = [];
	const inProgress: OverviewItem[] = [];
	const upNext: OverviewItem[] = [];
	const blocked: OverviewItem[] = [];
	const questions: (OverviewItem & { index: number; body: string; more: number })[] = [];
	for (const task of tasks) {
		const status = resolve(task.status);
		counts.set(status, (counts.get(status) ?? 0) + 1);
		if (isTerminalStatus(status, statuses)) {
			const at = graph.isAmbiguous(task.id) ? undefined : lastCompletion(task, statuses, now);
			completed.push({ ...summary(task), completedAt: at === undefined ? undefined : new Date(at).toISOString() });
		} else {
			const readiness = readinessByTask.get(task);
			if (readiness?.isBlocked) blocked.push({ ...summary(task), missingDependencies: readiness.missingDependencies });
			if (readiness?.isReady) upNext.push(summary(task));
			if (status !== statuses[0]) inProgress.push(summary(task));
		}
		const open = newestOpenQuestion(task);
		if (open)
			questions.push({ ...summary(task), index: open.question.index, body: open.question.body, more: open.more });
	}
	return {
		...pending,
		statuses: Array.from(counts, ([status, count]) => ({ status, count })),
		total: tasks.length,
		done: completed.length,
		questions,
		inProgress,
		blocked,
		upNext,
		recentlyCompleted: completed
			.sort(
				(a, b) =>
					(b.completedAt ?? "").localeCompare(a.completedAt ?? "") ||
					(parseStoredUtcDate(b.updatedDate || b.createdDate)?.getTime() ?? 0) -
						(parseStoredUtcDate(a.updatedDate || a.createdDate)?.getTime() ?? 0) ||
					b.id.localeCompare(a.id, undefined, { numeric: true }),
			)
			.slice(0, 5),
		proposed: documents
			.filter((doc) => !doc.archived && doc.type === "decision" && doc.decisionStatus === "proposed")
			.map(({ id, title }) => ({ id, title })),
		drafts: [...drafts]
			.sort((a, b) => a.createdDate.localeCompare(b.createdDate) || a.id.localeCompare(b.id))
			.map(summary),
	};
}

export async function loadProjectOverview(core: Core) {
	const store = await core.getContentStore();
	const corpus = store.getTaskCorpusSnapshot();
	const [drafts, branch] = await Promise.all([
		core.filesystem.listDrafts(),
		corpus.config?.filesystemOnly ? "" : core.gitOps.getCurrentBranch().catch(() => ""),
	]);
	return { ...computeProjectOverview(corpus, await core.allDecisions(), drafts), branch };
}
export type ProjectOverviewData = Awaited<ReturnType<typeof loadProjectOverview>>;
