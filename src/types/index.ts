export type TaskStatus = string;

/** Explicit "any" widens a label search. CLI, MCP, and web multi-label filters require all labels. */
export type LabelMatchMode = "any" | "all";

/**
 * Entity types in the backlog system.
 * Used for ID generation and prefix resolution.
 */
export enum EntityType {
	Task = "task",
	Draft = "draft",
	Document = "document",
}

// Structured Acceptance Criterion (domain-level)
export interface AcceptanceCriterion {
	index: number; // 1-based
	text: string;
	checked: boolean;
}

export interface AcceptanceCriterionInput {
	text: string;
	checked?: boolean;
}

export interface TaskComment {
	index: number;
	body: string;
	createdDate: string;
	author?: string;
}

export interface TaskQuestionMessage {
	body: string;
	createdDate: string;
	author?: string;
}

export interface TaskQuestion extends TaskQuestionMessage {
	/** Derived on detail reads from the decision document. */
	decisionId?: string;
	index: number;
	answer?: TaskQuestionMessage;
}

export interface TaskCommentInput {
	body: string;
	author?: string;
	createdDate?: string;
}

/** Checklist items by their 1-based number in the list as the command saved it. A later removal renumbers the list. */
export interface ChecklistItemNumbers {
	/** Acceptance criteria. */
	ac?: number[];
	/** Definition of Done items. */
	dod?: number[];
}

/**
 * One Backlog command that put a task on the board or changed its status or checkboxes. The rules
 * that write entries live in `src/core/workflow-history.ts`. An entry never names who ran the command.
 */
export interface WorkflowHistoryEntry {
	/** When the command saved the task, UTC to the second. */
	at: string;
	/**
	 * The status before a status change. Absent when the task entered the board (created, or promoted
	 * from a draft) and on entries that only change checkboxes.
	 */
	from?: string;
	/** The status after the change. Present only when the status changed or the task entered the board. */
	status?: string;
	checked?: ChecklistItemNumbers;
	unchecked?: ChecklistItemNumbers;
}

export interface Task {
	/** Ordered events for this file only. Old files have no inferred events. */
	workflowHistory?: WorkflowHistoryEntry[];
	workflowHistoryError?: string;
	id: string;
	title: string;
	status: TaskStatus;
	assignee: string[];
	reporter?: string;
	createdDate: string;
	updatedDate?: string;
	dueDate?: string;
	labels: string[];
	milestone?: string;
	dependencies: string[];
	references?: string[];
	documentation?: string[];
	decisions?: string[];
	modifiedFiles?: string[];
	/** Internal list reads keep the Markdown until a detail or text search needs its sections. */
	readonly bodyDeferred?: boolean;
	/** Browser rows have no Markdown. Their checklist counts come from the selected revision. */
	readonly rowSummary?: {
		openQuestion?: { question: TaskQuestion; more: number };
		decisionReferences?: string[];
		hasUncheckedItems?: boolean;
		acceptance: { checked: number; total: number } | null;
	};
	readonly rawContent?: string; // Raw markdown content without frontmatter (read-only: do not modify directly)
	description?: string;
	implementationPlan?: string;
	implementationNotes?: string;
	comments?: TaskComment[];
	questions?: TaskQuestion[];
	finalSummary?: string;
	/** Structured acceptance criteria parsed from body (checked state + text + index) */
	acceptanceCriteriaItems?: AcceptanceCriterion[];
	/** Structured Definition of Done checklist parsed from body (checked state + text + index) */
	definitionOfDoneItems?: AcceptanceCriterion[];
	parentTaskId?: string;
	parentTaskTitle?: string;
	subtasks?: string[];
	subtaskSummaries?: Array<{ id: string; title: string }>;
	priority?: string;
	/** Semantic task type (e.g. bug, feature). Allowed values come from config `types` (defaults to DEFAULT_TASK_TYPES); absent means untyped. */
	type?: string;
	/** Monorepo project/component this task belongs to. Allowed values come from config `projects`; absent config means the field is unusable. */
	project?: string;
	branch?: string;
	ordinal?: number;
	filePath?: string;
	/** Revision of the file read or written; conditional edits use it, and Markdown never stores it. */
	revision?: string;
	// Metadata fields
	lastModified?: Date;
	source?: "local" | "remote" | "archived" | "local-branch";
	/** Optional per-task callback command to run on status change (overrides global config) */
	onStatusChange?: string;
}

export interface MilestoneBucket {
	key: string;
	label: string;
	milestone?: string;
	isNoMilestone: boolean;
	isCompleted: boolean;
	tasks: Task[];
	statusCounts: Record<string, number>;
	total: number;
	doneCount: number;
	progress: number;
}

export interface MilestoneSummary {
	milestones: string[];
	buckets: MilestoneBucket[];
}

/**
 * Check if a task record comes from the local working copy, on the board or in the archive, rather
 * than from a remote or another local branch. It says where the record lives, not whether it can
 * be changed; see {@link isReadOnlyTask} for that.
 */
export function isWorkingCopyTask(task: Task): boolean {
	return task.source === undefined || task.source === "local" || task.source === "archived";
}

/**
 * Check if a task can be shown but not changed here: it belongs to another branch, or it is
 * archived. Every surface asks this one question before it offers or attempts a change.
 */
export function isReadOnlyTask(task: Task): boolean {
	return !isWorkingCopyTask(task) || Boolean(task.branch) || task.source === "archived";
}

export interface TaskCreateInput {
	force?: boolean;
	title: string;
	dueDate?: string;
	description?: string;
	status?: TaskStatus;
	priority?: string;
	type?: string;
	project?: string;
	ordinal?: number;
	milestone?: string;
	labels?: string[];
	assignee?: string[];
	dependencies?: string[];
	references?: string[];
	documentation?: string[];
	decisions?: string[];
	modifiedFiles?: string[];
	parentTaskId?: string;
	implementationPlan?: string;
	implementationNotes?: string;
	finalSummary?: string;
	acceptanceCriteria?: AcceptanceCriterionInput[];
	definitionOfDoneAdd?: string[];
	disableDefinitionOfDoneDefaults?: boolean;
	rawContent?: string;
}

export interface TaskUpdateInput {
	attachmentRevision?: string;
	force?: boolean;
	expectedRevision?: string;
	title?: string;
	dueDate?: string | null;
	description?: string;
	status?: TaskStatus;
	priority?: string;
	type?: string;
	project?: string | null;
	milestone?: string | null;
	labels?: string[];
	addLabels?: string[];
	removeLabels?: string[];
	assignee?: string[];
	ordinal?: number;
	dependencies?: string[];
	addDependencies?: string[];
	removeDependencies?: string[];
	references?: string[];
	addModifiedFiles?: string[];
	removeModifiedFiles?: string[];
	addReferences?: string[];
	removeReferences?: string[];
	documentation?: string[];
	decisions?: string[];
	addDecisions?: string[];
	removeDecisions?: string[];
	addDocumentation?: string[];
	removeDocumentation?: string[];
	modifiedFiles?: string[];
	implementationPlan?: string;
	appendImplementationPlan?: string[];
	clearImplementationPlan?: boolean;
	implementationNotes?: string;
	appendImplementationNotes?: string[];
	clearImplementationNotes?: boolean;
	appendComments?: Array<TaskCommentInput | string>;
	askQuestion?: { body: string; author?: string };
	answerQuestion?: { index: number; body: string; author?: string };
	finalSummary?: string;
	appendFinalSummary?: string[];
	clearFinalSummary?: boolean;
	acceptanceCriteria?: AcceptanceCriterionInput[];
	addAcceptanceCriteria?: Array<AcceptanceCriterionInput | string>;
	removeAcceptanceCriteria?: number[];
	checkAcceptanceCriteria?: number[];
	uncheckAcceptanceCriteria?: number[];
	addDefinitionOfDone?: Array<AcceptanceCriterionInput | string>;
	removeDefinitionOfDone?: number[];
	checkDefinitionOfDone?: number[];
	uncheckDefinitionOfDone?: number[];
	rawContent?: string;
}

export interface TaskRemovalPreview {
	id: string;
	operation: "delete" | "demote";
	revision: string;
	affected: {
		id: string;
		kind: "task" | "archived" | "draft" | "archivedDraft";
		milestone?: boolean;
		dependency: boolean;
		reference: boolean;
		becomesReady: boolean;
	}[];
}

export interface TaskListFilter {
	needsFeedback?: boolean;
	/** Matches any of these when several are given, mirroring `excludeStatus`. */
	status?: string | string[];
	excludeStatus?: string | string[];
	type?: string | string[];
	assignee?: string;
	unassigned?: boolean;
	priority?: string;
	project?: string | string[];
	milestone?: string;
	parentTaskId?: string;
	labels?: string[];
	/** Defaults to "any"; callers passing an explicitly typed label list use "all". */
	labelMatch?: LabelMatchMode;
}

export interface Milestone {
	id: string;
	title: string;
	dueDate?: string;
	description: string;
	readonly rawContent: string; // Raw markdown content without frontmatter
}

export const DOCUMENT_TYPE_VALUES = ["readme", "guide", "specification", "other", "decision"] as const;
export type DocumentType = (typeof DOCUMENT_TYPE_VALUES)[number];
export const DECISION_STATUSES = ["proposed", "accepted", "rejected", "superseded"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export type DecisionSource = { taskId: string; index: number; askedAt: string };
export type PromoteAnswerInput = { title?: string; decision?: string; expectedRevision?: string };

export interface DecisionFields {
	context: string;
	decision: string;
	consequences: string;
	alternatives?: string;
}
export interface Decision extends DecisionFields {
	id: string;
	title: string;
	status: DecisionStatus;
	date: string;
	updatedDate?: string;
	supersededBy?: string;
	sourceQuestion?: DecisionSource;
	revision?: string;
	rawContent: string;
	path?: string;
	archived?: boolean;
	legacyId?: string;
	legacyPath?: string;
	tags?: string[];
	// Shared display fields for the existing localized review and statistics views.
	type: "decision";
	decisionStatus: DecisionStatus;
	createdDate: string;
}
export type DecisionInput = Partial<DecisionFields> & {
	title?: string;
	status?: string;
	supersededBy?: string;
	content?: string;
	expectedRevision?: string;
};
export interface Document {
	sourceQuestion?: DecisionSource;
	revision?: string;
	id: string;
	title: string;
	type: DocumentType;
	decisionStatus?: DecisionStatus;
	supersededBy?: string;
	createdDate: string;
	updatedDate?: string;
	rawContent: string; // Raw markdown content without frontmatter
	tags?: string[];
	// Web UI specific fields
	name?: string;
	path?: string;
	lastModified?: string;
	/**
	 * True when the document's file is in the archive folder for documents. `path` is then relative
	 * to that folder instead of the docs folder. An archived document can be viewed but not changed.
	 */
	archived?: boolean;
}

export type DocumentCreateInput = {
	title: string;
	content?: string;
	type?: Document["type"];
	decisionStatus?: DecisionStatus;
	supersededBy?: string;
	path?: string;
	tags?: string[];
};

export type DocumentUpdateInput = {
	clearContent?: boolean;
	expectedRevision?: string;
	id: string;
	content?: string;
	title?: string;
	type?: Document["type"];
	decisionStatus?: DecisionStatus;
	supersededBy?: string;
	path?: string | null;
	tags?: string[];
};

export type SearchResultType = "task" | "document" | "decision";

export type SearchPriorityFilter = string;

export interface SearchMatch {
	key?: string;
	indices: Array<[number, number]>;
	value?: unknown;
}

export interface SearchFilters {
	needsFeedback?: boolean;
	status?: string | string[];
	excludeStatus?: string | string[];
	type?: string | string[];
	priority?: SearchPriorityFilter | SearchPriorityFilter[];
	project?: string | string[];
	assignee?: string | string[];
	labels?: string | string[];
	/** Defaults to "any"; callers passing an explicitly typed label list use "all". */
	labelMatch?: LabelMatchMode;
	modifiedFiles?: string | string[];
}

export interface SearchOptions {
	query?: string;
	limit?: number;
	types?: SearchResultType[];
	filters?: SearchFilters;
}

export interface TaskSearchResult {
	type: "task";
	score: number | null;
	task: Task;
	matches?: SearchMatch[];
}

export interface DocumentSearchResult {
	type: "document";
	score: number | null;
	document: Document;
	matches?: SearchMatch[];
}

export interface DecisionSearchResult {
	type: "decision";
	score: number | null;
	decision: Decision;
	matches?: SearchMatch[];
}
export type SearchResult = TaskSearchResult | DocumentSearchResult | DecisionSearchResult;

/**
 * Configuration for ID prefixes used in task files.
 * Allows customization of task prefix (e.g., "JIRA-", "issue-", "bug-").
 * Note: Draft prefix is always "draft" and not configurable.
 */
export interface PrefixConfig {
	/** Prefix for task IDs (default: "task") - produces IDs like TASK-1, TASK-2 */
	task: string;
}

export interface BacklogConfig {
	/** Permission for agents to autonomously create and manage tasks; absent means false. */
	automaticTaskManagement?: boolean;
	projectName: string;
	/** Assignees applied to new tasks when none are provided. Empty or unset means no default. */
	defaultAssignee?: string[];
	defaultReporter?: string;
	statuses: string[];
	labels: string[];
	/** Allowed task types. Defaults to DEFAULT_TASK_TYPES when not configured. */
	types?: string[];
	/** Ordered task priority labels. Defaults to High, Medium, Low when not configured. */
	priorities?: string[];
	/** Allowed monorepo project/component values. No default; the `project` field is unusable until this is configured. */
	projects?: string[];
	/** @deprecated Milestones are sourced from milestone files, not config. */
	milestones?: string[];
	definitionOfDone?: string[];
	defaultStatus?: string;
	dateFormat: string;
	maxColumnWidth?: number;
	taskResolutionStrategy?: "most_recent" | "most_progressed";
	defaultEditor?: string;
	autoOpenBrowser?: boolean;
	defaultPort?: number;
	/** When true, hide board columns whose status has no tasks. Columns reappear while a task is being dragged so they remain valid drop targets. Defaults to false. */
	hideEmptyColumns?: boolean;
	remoteOperations?: boolean;
	autoCommit?: boolean;
	/** Disable all Git integration for filesystem-only projects. */
	filesystemOnly?: boolean;
	zeroPaddedIds?: number;
	includeDateTimeInDates?: boolean; // Whether to include time in new dates
	bypassGitHooks?: boolean;
	checkActiveBranches?: boolean; // Check task states across active branches (default: true)
	activeBranchDays?: number; // How many days a branch is considered active (default: 30)
	/** Project-relative backlog folder when config is stored at project root in backlog.config.yml. */
	backlogDirectory?: string;
	/** Global callback command to run on any task status change. Supports $TASK_ID, $OLD_STATUS, $NEW_STATUS, $TASK_TITLE variables. */
	onStatusChange?: string;
	/** ID prefix configuration for tasks and drafts. Defaults to { task: "task", draft: "draft" } */
	prefixes?: PrefixConfig;
	mcp?: {
		http?: {
			host?: string;
			port?: number;
			auth?: {
				type?: "bearer" | "basic" | "none";
				token?: string;
				username?: string;
				password?: string;
			};
			cors?: {
				origin?: string | string[];
				credentials?: boolean;
			};
			enableDnsRebindingProtection?: boolean;
			allowedHosts?: string[];
			allowedOrigins?: string[];
		};
	};
}

export interface ParsedMarkdown {
	frontmatter: Record<string, unknown>;
	content: string;
}
