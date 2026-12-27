import type {
	ChecklistItemNumbers,
	Decision,
	Document,
	Milestone,
	ParsedMarkdown,
	Task,
	WorkflowHistoryEntry,
} from "../types/index.ts";
import { documentDecisionStatus, parseDecisionSource } from "../utils/document-decision.ts";
import { normalizeDueDate } from "../utils/due-date.ts";
import { normalizePriorityValue } from "../utils/priority-config.ts";
import { getRecordRevision } from "../utils/record-revision.ts";
import { parseStoredUtcDate } from "../utils/utc-timestamp.ts";
import { normalizeYamlOpeningLine, parseFrontmatter, preprocessFrontmatter } from "./frontmatter.ts";
import { getDecisionSections } from "./structured-sections.ts";
import { taskWithDetails } from "./task-body.ts";
import { readTaskQuestions } from "./task-questions.ts";

function normalizeDate(value: unknown): string {
	if (!value) return "";
	if (value instanceof Date) {
		return value.toISOString();
	}
	const str = String(value)
		.trim()
		.replace(/^['"]|['"]$/g, "");
	if (!str) return "";

	// Check for date-only format (YYYY-MM-DD) - backward compatibility
	let match = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
	if (match) {
		return `${match[1]}-${match[2]}-${match[3]}`;
	}

	// Legacy date formats (date-only for backward compatibility)
	match = str.match(/^(\d{2})-(\d{2})-(\d{2})$/);
	if (match) {
		const [day, month, year] = match.slice(1);
		return `20${year}-${month}-${day}`;
	}
	match = str.match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
	if (match) {
		const [day, month, year] = match.slice(1);
		return `20${year}-${month}-${day}`;
	}
	match = str.match(/^(\d{2})\.(\d{2})\.(\d{2})$/);
	if (match) {
		const [day, month, year] = match.slice(1);
		return `20${year}-${month}-${day}`;
	}
	return str;
}

export function parseMarkdown(content: string, dateFields: readonly string[] = []): ParsedMarkdown {
	const source = normalizeYamlOpeningLine(content).replace(
		/^---\r?\n([\s\S]*?)\r?\n---/,
		(_header, fields: string) => `---\n${preprocessFrontmatter(fields)}\n---`,
	);
	const parsed = parseFrontmatter(source, dateFields);
	return {
		frontmatter: parsed.data,
		content: parsed.content.trim(),
	};
}

export class TaskDependenciesParseError extends Error {
	constructor(taskId: string, entryIndex?: number) {
		const location = entryIndex === undefined ? "the field" : `entry ${entryIndex + 1}`;
		super(
			`Invalid dependencies in task ${taskId || "(missing id)"}: ${location} contains a mapping or nested list. Use a list of task IDs in the task Markdown.`,
		);
		this.name = "TaskDependenciesParseError";
	}
}

function isStructuredDependency(value: unknown): boolean {
	return Array.isArray(value) || Object.prototype.toString.call(value) === "[object Object]";
}

/** Fail closed on unknown data without hiding the task from ID allocation or read-only views. */
function readWorkflowHistory(value: unknown, id: string): Pick<Task, "workflowHistory" | "workflowHistoryError"> {
	if (value === undefined) return {};
	const invalid = {
		workflowHistoryError: `Invalid workflow_history in ${id}. Check its entries before editing this record.`,
	};
	if (!Array.isArray(value)) return invalid;
	const history: WorkflowHistoryEntry[] = [];
	for (const raw of value) {
		if (
			!raw ||
			typeof raw !== "object" ||
			Array.isArray(raw) ||
			Object.keys(raw).some((key) => !["at", "from", "status", "checked", "unchecked"].includes(key))
		)
			return invalid;
		const at = raw.at instanceof Date ? raw.at : parseStoredUtcDate(String(raw.at ?? ""));
		if (!at || Number.isNaN(at.getTime())) return invalid;
		const entry: WorkflowHistoryEntry = { at: at.toISOString().replace(/\.000Z$/, "Z") };
		if (raw.from !== undefined) {
			if (typeof raw.from !== "string" || typeof raw.status !== "string") return invalid;
			entry.from = raw.from;
		}
		if (raw.status !== undefined) {
			if (typeof raw.status !== "string") return invalid;
			entry.status = raw.status;
		}
		for (const field of ["checked", "unchecked"] as const) {
			const numbers = raw[field];
			if (numbers === undefined) continue;
			if (!numbers || typeof numbers !== "object" || Array.isArray(numbers) || !Object.keys(numbers).length)
				return invalid;
			const parsed: ChecklistItemNumbers = {};
			for (const [key, items] of Object.entries(numbers)) {
				if (
					(key !== "ac" && key !== "dod") ||
					!Array.isArray(items) ||
					!items.length ||
					!items.every((n) => Number.isSafeInteger(n) && n > 0)
				)
					return invalid;
				parsed[key] = items;
			}
			entry[field] = parsed;
		}
		if (entry.status === undefined && !entry.checked && !entry.unchecked) return invalid;
		history.push(entry);
	}
	return { workflowHistory: history };
}

export function parseTask(content: string, options: { deferBody?: boolean } = {}): Task {
	const { frontmatter, content: rawContent } = parseMarkdown(content, ["created_date", "updated_date"]);
	const id = String(frontmatter.id || "");
	const dependencies = frontmatter.dependencies;
	if (Array.isArray(dependencies)) {
		const invalidIndex = dependencies.findIndex(isStructuredDependency);
		if (invalidIndex !== -1) throw new TaskDependenciesParseError(id, invalidIndex);
	} else if (isStructuredDependency(dependencies)) {
		throw new TaskDependenciesParseError(id);
	}

	const priority = normalizePriorityValue(frontmatter.priority ? String(frontmatter.priority) : undefined);

	const questions = readTaskQuestions(rawContent);
	const summary: Task = {
		...readWorkflowHistory(frontmatter.workflow_history, id),
		...(questions.length > 0 && { questions }),
		bodyDeferred: true,
		revision: getRecordRevision(content),
		id,
		title: String(frontmatter.title || ""),
		status: String(frontmatter.status || ""),
		assignee: Array.isArray(frontmatter.assignee)
			? frontmatter.assignee.map(String)
			: frontmatter.assignee
				? [String(frontmatter.assignee)]
				: [],
		reporter: frontmatter.reporter ? String(frontmatter.reporter) : undefined,
		createdDate: normalizeDate(frontmatter.created_date),
		updatedDate: frontmatter.updated_date ? normalizeDate(frontmatter.updated_date) : undefined,
		dueDate: normalizeDueDate(frontmatter.due_date, "due_date"),
		labels: Array.isArray(frontmatter.labels) ? frontmatter.labels.map(String) : [],
		milestone: frontmatter.milestone ? String(frontmatter.milestone) : undefined,
		dependencies: Array.isArray(dependencies) ? dependencies.map(String) : [],
		references: Array.isArray(frontmatter.references) ? frontmatter.references.map(String) : [],
		decisions: Array.isArray(frontmatter.decisions) ? frontmatter.decisions.map(String) : [],
		documentation: Array.isArray(frontmatter.documentation) ? frontmatter.documentation.map(String) : [],
		modifiedFiles: Array.isArray(frontmatter.modified_files) ? frontmatter.modified_files.map(String) : [],
		rawContent,
		parentTaskId: frontmatter.parent_task_id ? String(frontmatter.parent_task_id) : undefined,
		subtasks: Array.isArray(frontmatter.subtasks) ? frontmatter.subtasks.map(String) : undefined,
		priority,
		type: frontmatter.type ? String(frontmatter.type) : undefined,
		project: frontmatter.project ? String(frontmatter.project) : undefined,
		ordinal: frontmatter.ordinal !== undefined ? Number(frontmatter.ordinal) : undefined,
		onStatusChange: frontmatter.onStatusChange ? String(frontmatter.onStatusChange) : undefined,
	};
	return options.deferBody ? summary : taskWithDetails(summary);
}

export function parseDecision(content: string): Decision {
	const { frontmatter: f, content: rawContent } = parseMarkdown(content, [
		"date",
		"updated_date",
		"source_question_date",
	]);
	const date = normalizeDate(f.date);
	const status = documentDecisionStatus("decision", f.status) ?? "proposed";
	const sections = getDecisionSections(rawContent);
	return {
		id: String(f.id ?? ""),
		title: String(f.title ?? ""),
		date,
		status,
		createdDate: date,
		decisionStatus: status,
		type: "decision",
		updatedDate: f.updated_date ? normalizeDate(f.updated_date) : undefined,
		sourceQuestion: parseDecisionSource(f.source_question, f.source_question_date ?? ""),
		supersededBy: typeof f.superseded_by === "string" ? f.superseded_by : undefined,
		legacyId: typeof f.legacy_document === "string" ? f.legacy_document : undefined,
		legacyPath: typeof f.legacy_document_path === "string" ? f.legacy_document_path : undefined,
		tags: Array.isArray(f.tags) ? f.tags.map(String) : undefined,
		context: sections.context ?? "",
		decision: sections.decision ?? "",
		consequences: sections.consequences ?? "",
		alternatives: sections.alternatives,
		rawContent,
		revision: getRecordRevision(content),
	};
}

export function parseDocument(content: string): Document {
	const { frontmatter, content: rawContent } = parseMarkdown(content, [
		"created_date",
		"updated_date",
		"source_question_date",
	]);
	const type = String(frontmatter.type || "other") as Document["type"];

	return {
		revision: getRecordRevision(content),
		id: String(frontmatter.id || ""),
		title: String(frontmatter.title || ""),
		type,
		...(type === "decision" && {
			decisionStatus: documentDecisionStatus(type, frontmatter.decision_status),
			sourceQuestion: parseDecisionSource(frontmatter.source_question, frontmatter.source_question_date),
			...(typeof frontmatter.superseded_by === "string" &&
				frontmatter.superseded_by.trim() && { supersededBy: frontmatter.superseded_by.trim() }),
		}),
		createdDate: normalizeDate(frontmatter.created_date),
		updatedDate: frontmatter.updated_date ? normalizeDate(frontmatter.updated_date) : undefined,
		rawContent,
		tags: Array.isArray(frontmatter.tags) ? frontmatter.tags.map(String) : undefined,
	};
}

export function parseMilestone(content: string): Milestone {
	const { frontmatter, content: rawContent } = parseMarkdown(content);

	return {
		id: String(frontmatter.id || ""),
		title: String(frontmatter.title || ""),
		dueDate: normalizeDueDate(frontmatter.due_date, "due_date"),
		description: extractSection(rawContent, "Description") || "",
		rawContent,
	};
}

export function extractSection(content: string, sectionTitle: string): string | undefined {
	// Normalize to LF for reliable matching across platforms
	const src = content.replace(/\r\n/g, "\n");
	const regex = new RegExp(`(?:^|\\n)## ${sectionTitle}[\\t ]*(?=\\n|$)([\\s\\S]*?)(?=\\n## |$)`, "i");
	const match = src.match(regex);
	return match?.[1]?.trim();
}
