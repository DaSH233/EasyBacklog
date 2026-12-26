import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createMilestoneLaneResolver, getMilestoneLabel, milestoneKey, sortTasksForStatus } from "./core/milestones.ts";
import type { Milestone, Task } from "./types/index.ts";
import { parseStoredUtcDate } from "./utils/utc-timestamp.ts";

export interface BoardOptions {
	statuses?: string[];
}

export type BoardLayout = "horizontal" | "vertical";
export type BoardFormat = "terminal" | "markdown";

export function buildKanbanStatusGroups(
	tasks: Task[],
	statuses: string[],
): { orderedStatuses: string[]; groupedTasks: Map<string, Task[]> } {
	const canonicalByLower = new Map<string, string>();
	const orderedConfiguredStatuses: string[] = [];
	const configuredSeen = new Set<string>();

	for (const status of statuses ?? []) {
		if (typeof status !== "string") continue;
		const trimmed = status.trim();
		if (!trimmed) continue;
		const lower = trimmed.toLowerCase();
		if (!canonicalByLower.has(lower)) {
			canonicalByLower.set(lower, trimmed);
		}
		if (!configuredSeen.has(trimmed)) {
			orderedConfiguredStatuses.push(trimmed);
			configuredSeen.add(trimmed);
		}
	}

	const groupedTasks = new Map<string, Task[]>();
	for (const status of orderedConfiguredStatuses) {
		groupedTasks.set(status, []);
	}

	for (const task of tasks) {
		const raw = (task.status ?? "").trim();
		if (!raw) continue;
		const canonical = canonicalByLower.get(raw.toLowerCase()) ?? raw;
		if (!groupedTasks.has(canonical)) {
			groupedTasks.set(canonical, []);
		}
		groupedTasks.get(canonical)?.push(task);
	}

	const orderedStatuses: string[] = [];
	const seen = new Set<string>();

	for (const status of orderedConfiguredStatuses) {
		if (seen.has(status)) continue;
		orderedStatuses.push(status);
		seen.add(status);
	}

	for (const status of groupedTasks.keys()) {
		if (seen.has(status)) continue;
		orderedStatuses.push(status);
		seen.add(status);
	}

	return { orderedStatuses, groupedTasks };
}

export function formatBoardExportTimestamp(): string {
	return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export function generateKanbanBoardWithMetadata(tasks: Task[], statuses: string[], projectName: string): string {
	const timestamp = formatBoardExportTimestamp();
	const header = `# Kanban Board Export (powered by EasyBacklog)
Generated on: ${timestamp}
Project: ${projectName}

`;
	return header + generateKanbanBoardTable(tasks, statuses);
}

export function generateKanbanBoardTable(tasks: Task[], statuses: string[]): string {
	const { orderedStatuses, groupedTasks } = buildKanbanStatusGroups(tasks, statuses);
	// Return early if there are no configured statuses and no tasks
	if (orderedStatuses.length === 0) {
		return "No tasks found.";
	}

	// Create table header
	const headerRow = `| ${orderedStatuses.map((status) => status || "No Status").join(" | ")} |`;
	const separatorRow = `| ${orderedStatuses.map(() => "---").join(" | ")} |`;

	// Map for quick lookup by id
	const byId = new Map<string, Task>(tasks.map((t) => [t.id, t]));

	// Group tasks by status and handle parent-child relationships
	const columns: Task[][] = orderedStatuses.map((status) => {
		const items = groupedTasks.get(status) || [];
		const top: Task[] = [];
		const children = new Map<string, Task[]>();

		// Sort items: All columns by updatedDate descending (fallback to createdDate), then by ID as secondary
		const sortedItems = items.sort((a, b) => {
			// Primary sort: updatedDate (newest first), fallback to createdDate if updatedDate is missing
			const dateA = parseStoredUtcDate(a.updatedDate || a.createdDate)?.getTime() ?? Number.NaN;
			const dateB = parseStoredUtcDate(b.updatedDate || b.createdDate)?.getTime() ?? Number.NaN;
			if (dateB !== dateA) {
				return dateB - dateA; // Newest first
			}
			// Secondary sort: ID descending when dates are equal
			const idA = Number.parseInt(a.id.replace("task-", ""), 10);
			const idB = Number.parseInt(b.id.replace("task-", ""), 10);
			return idB - idA; // Highest ID first (newest)
		});

		// Separate top-level tasks from subtasks
		for (const t of sortedItems) {
			const parent = t.parentTaskId ? byId.get(t.parentTaskId) : undefined;
			if (parent && parent.status === t.status) {
				// Subtask with same status as parent - group under parent
				const list = children.get(parent.id) || [];
				list.push(t);
				children.set(parent.id, list);
			} else {
				// Top-level task or subtask with different status
				top.push(t);
			}
		}

		// Build final list depth-first so subtasks of subtasks stay under their parent
		const result: Task[] = [];
		const pushWithChildren = (t: Task) => {
			result.push(t);
			const subs = children.get(t.id) || [];
			subs.sort((a, b) => {
				const idA = Number.parseInt(a.id.replace("task-", ""), 10);
				const idB = Number.parseInt(b.id.replace("task-", ""), 10);
				return idA - idB; // Subtasks in ascending order
			});
			for (const sub of subs) {
				pushWithChildren(sub);
			}
		};
		for (const t of top) {
			pushWithChildren(t);
		}

		return result;
	});

	const maxTasks = Math.max(...columns.map((c) => c.length), 0);
	const rows = [headerRow, separatorRow];

	for (let taskIdx = 0; taskIdx < maxTasks; taskIdx++) {
		const row = orderedStatuses.map((_, cIdx) => {
			const task = columns[cIdx]?.[taskIdx];
			if (!task?.id || !task.title) return "";

			// Check if this is a subtask
			const isSubtask = task.parentTaskId;
			const taskIdPrefix = isSubtask ? "└─ " : "";
			const taskIdUpper = task.id.toUpperCase();

			// Format assignees in brackets or empty string if none
			// Add @ prefix only if not already present
			const assigneesText =
				task.assignee && task.assignee.length > 0
					? ` [${task.assignee.map((a) => (a.startsWith("@") ? a : `@${a}`)).join(", ")}]`
					: "";

			// Format labels with # prefix and italic or empty string if none
			const labelsText =
				task.labels && task.labels.length > 0 ? `<br>*${task.labels.map((label) => `#${label}`).join(" ")}*` : "";

			const dueText = task.dueDate ? ` (due ${task.dueDate})` : "";
			return `${taskIdPrefix}**${taskIdUpper}** - ${task.title}${assigneesText}${dueText}${labelsText}`;
		});
		rows.push(`| ${row.join(" | ")} |`);
	}

	const table = rows.join("\n");
	if (maxTasks === 0) {
		return `${table}\n\nNo tasks found.\n`;
	}

	return `${table}\n`;
}

export function generateMilestoneGroupedBoard(
	tasks: Task[],
	statuses: string[],
	milestoneEntities: Milestone[],
	projectName: string,
	archived: Milestone[] = [],
): string {
	const timestamp = formatBoardExportTimestamp();
	const laneFor = createMilestoneLaneResolver(milestoneEntities, archived);
	const groups = new Map<string, { label: string; tasks: Task[] }>();
	groups.set("", { label: "No Milestone", tasks: [] });
	for (const m of milestoneEntities)
		groups.set(milestoneKey(m.id), { label: getMilestoneLabel(m.id, milestoneEntities), tasks: [] });
	for (const task of tasks) {
		const id = laneFor(task.milestone);
		const key = milestoneKey(id);
		const group = groups.get(key) ?? { label: id, tasks: [] };
		group.tasks.push(task);
		groups.set(key, group);
	}
	const header = `# Kanban Board by Milestone (powered by EasyBacklog)
Generated on: ${timestamp}
Project: ${projectName}

`;

	const sections: string[] = [];

	for (const group of groups.values()) {
		if (group.tasks.length) sections.push(generateMilestoneSection(group.label, group.tasks, statuses));
	}
	if (sections.length === 0) {
		return `${header}No tasks found.\n`;
	}

	return `${header}${sections.join("\n\n")}\n`;
}

function generateMilestoneSection(milestone: string, tasks: Task[], statuses: string[]): string {
	const { orderedStatuses, groupedTasks } = buildKanbanStatusGroups(tasks, statuses);

	const sectionHeader = `## ${milestone} (${tasks.length} tasks)\n`;

	if (orderedStatuses.length === 0) {
		return `${sectionHeader}\nNo tasks.\n`;
	}

	const statusLines = orderedStatuses.map((status) => {
		const statusTasks = sortTasksForStatus(groupedTasks.get(status) ?? [], status, statuses);
		const taskLines = statusTasks.map((t) => {
			const id = t.id.toUpperCase();
			const assignees = t.assignee?.length ? ` [@${t.assignee.join(", @")}]` : "";
			return `  - **${id}** - ${t.title}${assignees}`;
		});
		return `### ${status} (${statusTasks.length})\n${taskLines.length > 0 ? taskLines.join("\n") : "  (empty)"}`;
	});

	return `${sectionHeader}\n${statusLines.join("\n\n")}`;
}

export async function exportKanbanBoardToFile(
	tasks: Task[],
	statuses: string[],
	filePath: string,
	projectName: string,
	_overwrite = false,
): Promise<void> {
	const board = generateKanbanBoardWithMetadata(tasks, statuses, projectName);

	// Ensure directory exists
	try {
		await mkdir(dirname(filePath), { recursive: true });
	} catch {
		// Directory might already exist
	}

	// Write the content (overwrite mode)
	await Bun.write(filePath, board);
}
