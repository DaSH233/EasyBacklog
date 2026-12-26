import blessed from "neo-neo-bblessed";
import { DEFAULT_STATUSES } from "../constants/index.ts";
import type { Task } from "../types/index.ts";
import { openQuestionCount } from "../utils/task-questions.ts";
import { isTerminalStatus } from "../utils/terminal-status.ts";
import { formatAcceptanceCriteriaProgress } from "./acceptance-criteria-progress.ts";
import { formatColoredStatus, wrapStatusColor } from "./status-icon.ts";
import { stripBlessedFgTags } from "./utils/strip-tags.ts";

const { unicode } = blessed as unknown as { unicode: { strWidth(value: string): number } };

/** Cells a segment occupies once blessed has consumed its color tags. */
function displayWidth(segment: string): number {
	return unicode.strWidth(stripBlessedFgTags(segment));
}

function widestSegment(tasks: Task[], segment: (task: Task) => string): number {
	return tasks.reduce((widest, task) => Math.max(widest, displayWidth(segment(task))), 0);
}

/** A column no row fills is dropped entirely, separator included. */
function pad(segment: string, width: number): string {
	return width === 0 ? "" : `${segment}${" ".repeat(width - displayWidth(segment) + 1)}`;
}

export type TaskRowPrefix = (task: Task) => string;

/**
 * Build the prefix that precedes the task id in one-line TUI summaries: the status, on
 * surfaces that do not already name it, then acceptance progress and unanswered questions.
 *
 * Each segment is padded to the widest one across `tasks`, so ids line up down the render
 * while no row pays for width nothing on screen uses -- a list without progress, or with
 * only single-digit counts, spends nothing on the three-digit case. The segments carry
 * their own color tags, so callers must place the prefix outside any row-level tag: a
 * bare {/} closes the enclosing color, not just its own.
 */
export function createTaskRowPrefix(
	tasks: Task[],
	options: { showStatus: boolean; statuses?: readonly string[] },
): TaskRowPrefix {
	const status = (task: Task) =>
		options.showStatus
			? formatColoredStatus(task.status, isTerminalStatus(task.status, options.statuses ?? DEFAULT_STATUSES))
			: "";
	const statusWidth = widestSegment(tasks, status);
	const progressWidth = widestSegment(tasks, formatAcceptanceCriteriaProgress);

	const feedback = (task: Task) => {
		const count = openQuestionCount(task);
		return count ? wrapStatusColor(`?${count}`, "yellow") : "";
	};
	const feedbackWidth = widestSegment(tasks, feedback);
	return (task) =>
		pad(status(task), statusWidth) +
		pad(formatAcceptanceCriteriaProgress(task), progressWidth) +
		pad(feedback(task), feedbackWidth);
}
