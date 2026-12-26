import type { Core } from "../core/backlog.ts";
import { loadProjectOverview } from "../core/overview.ts";
import { getTaskStatistics, statisticsDays } from "../core/statistics.ts";
import { createLoadingScreen } from "../ui/loading.ts";
import { renderOverviewTui } from "../ui/overview-tui.ts";
import { formatBranchTaskIdWarning } from "../utils/duplicate-detection.ts";

function formatTime(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export async function runOverviewCommand(
	core: Core,
	options: { days?: string; plain?: boolean; json?: boolean } = {},
): Promise<void> {
	const days = statisticsDays(options.days);
	if (options.json && options.plain) throw new Error("--json cannot be combined with --plain");
	const startTime = performance.now();

	// Load tasks with loading screen
	const loadingScreen =
		options.json || options.plain ? undefined : await createLoadingScreen("Loading project statistics");

	try {
		// Use the shared task loading logic
		const loadStart = performance.now();
		const {
			tasks: activeTasks,
			drafts,
			statuses,
			priorities,
			ambiguousIds,
		} = await core.loadAllTasksForStatistics((msg) =>
			loadingScreen?.update(`${msg} in ${formatTime(performance.now() - loadStart)}`),
		);

		loadingScreen?.close();

		// Calculate statistics
		const statsStart = performance.now();
		const documents = await core.fs.listDocuments();
		const now = new Date();
		const calculate = (days: number | null) =>
			getTaskStatistics(activeTasks, drafts, statuses, priorities, { ambiguousIds, days, documents, now });
		const statistics = calculate(days);
		if (options.json) {
			const compact = ({ id, title, status }: import("../types/index.ts").Task) => ({ id, title, status });
			const { projectHealth, recentActivity } = statistics;
			console.log(
				JSON.stringify({
					schemaVersion: 1,
					kind: "statistics",
					...statistics,
					statusCounts: Object.fromEntries(statistics.statusCounts),
					priorityCounts: Object.fromEntries(statistics.priorityCounts),
					recentActivity: {
						created: recentActivity.created.map(compact),
						updated: recentActivity.updated.map(compact),
					},
					projectHealth: {
						...projectHealth,
						blockedTasks: projectHealth.blockedTasks.map((t) => ({
							...compact(t),
							missingDependencies: t.missingDependencies,
						})),
						staleTasks: projectHealth.staleTasks.map(compact),
					},
				}),
			);
			return;
		}
		const statsTime = Math.round(performance.now() - statsStart);

		// Display the TUI
		const totalTime = Math.round(performance.now() - startTime);
		if (!options.plain)
			console.log(`\nPerformance summary: Total time ${totalTime}ms (stats calculation: ${statsTime}ms)`);

		const config = await core.fs.loadConfig();
		await renderOverviewTui(statistics, config?.projectName || "Project", statuses, options.plain, calculate);
	} catch (error) {
		loadingScreen?.close();
		throw error;
	}
}

export async function printProjectOverview(core: Core): Promise<void> {
	const data = await loadProjectOverview(core);
	const warning = formatBranchTaskIdWarning(core.getContestedTaskIds());
	if (warning) console.error(warning);
	console.log(`Project overview${data.branch ? ` · ${data.branch}` : ""}`);
	console.log(data.statuses.map(({ status, count }) => `${status} (${count})`).join(" · "));
	const section = (name: string, rows: { id: string; title: string }[]) => {
		console.log(`\n${name} (${rows.length})`);
		for (const row of rows) console.log(`  ${row.id} - ${row.title}`);
	};
	console.log(`Waiting for review: ${data.waiting.total}`);
	section(
		"Unblock next",
		data.unblockers.map((t) => ({
			...t,
			title: `${t.title} · ${t.blocked ? "blocked" : t.status}${t.needsFeedback ? " · needs feedback" : ""} → ${t.count}`,
		})),
	);
	section(
		"Needs feedback",
		data.questions.map((q) => ({ ...q, title: `${q.title} · Q${q.index} ${q.body}${q.more ? ` (+${q.more})` : ""}` })),
	);
	section("In progress", data.inProgress);
	section("Up next", data.upNext);
	section(
		"Blocked",
		data.blocked.map((t) => ({
			...t,
			title: t.missingDependencies?.length
				? `${t.title} · Unresolved dependencies ${t.missingDependencies.join(", ")}`
				: t.title,
		})),
	);
	section("Proposed decisions", data.proposed);
	section("Drafts", data.drafts);
	section(
		"Recently completed",
		data.recentlyCompleted.map((t) => ({ ...t, title: `${t.title} · ${t.completedAt ?? "Completion date unknown"}` })),
	);
}
