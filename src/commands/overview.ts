import type { Core } from "../core/backlog.ts";
import { loadProjectOverview } from "../core/overview.ts";
import { getTaskStatistics } from "../core/statistics.ts";
import { createLoadingScreen } from "../ui/loading.ts";
import { renderOverviewTui } from "../ui/overview-tui.ts";
import { formatBranchTaskIdWarning } from "../utils/duplicate-detection.ts";

function formatTime(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	return `${(ms / 1000).toFixed(1)}s`;
}

export async function runOverviewCommand(core: Core): Promise<void> {
	const startTime = performance.now();

	// Load tasks with loading screen
	const loadingScreen = await createLoadingScreen("Loading project statistics");

	try {
		// Use the shared task loading logic
		const loadStart = performance.now();
		const {
			tasks: activeTasks,
			drafts,
			statuses,
			priorities,
		} = await core.loadAllTasksForStatistics((msg) =>
			loadingScreen?.update(`${msg} in ${formatTime(performance.now() - loadStart)}`),
		);

		loadingScreen?.close();

		// Calculate statistics
		const statsStart = performance.now();
		const statistics = getTaskStatistics(activeTasks, drafts, statuses, priorities);
		const statsTime = Math.round(performance.now() - statsStart);

		// Display the TUI
		const totalTime = Math.round(performance.now() - startTime);
		console.log(`\nPerformance summary: Total time ${totalTime}ms (stats calculation: ${statsTime}ms)`);

		const config = await core.fs.loadConfig();
		await renderOverviewTui(statistics, config?.projectName || "Project", statuses);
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
	section(
		"Needs feedback",
		data.questions.map((q) => ({ ...q, title: `${q.title} · Q${q.index} ${q.body}${q.more ? ` (+${q.more})` : ""}` })),
	);
	section("In progress", data.inProgress);
	section("Up next", data.upNext);
	section("Blocked", data.blocked);
	section("Proposed decisions", data.proposed);
	section("Drafts", data.drafts);
	section("Recently completed", data.recentlyCompleted);
}
