import { mkdir, rename as moveFile, readFile, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import {
	ARCHIVED_TASK_DIRECTORIES,
	DEFAULT_DIRECTORIES,
	DEFAULT_STATUSES,
	FALLBACK_STATUS,
} from "../constants/index.ts";
import {
	type DraftFileReference,
	DraftIdentityError,
	DraftParseError,
	FileSystem,
	isConfigValueError,
	isTaskLockError,
	newTaskLockError,
} from "../file-system/operations.ts";
import { type GitBranchTip, type GitIndexEntry, GitOperations } from "../git/operations.ts";
import { FrontmatterReferenceError, stringifyFrontmatter } from "../markdown/frontmatter.ts";
import { parseTask } from "../markdown/parser.ts";
import {
	assertSectionInputHasNoMarkerLines,
	assertValidChecklistMarks,
	DECISION_SECTION_KEYS,
	getDecisionSections,
} from "../markdown/structured-sections.ts";
import type { TaskRemovalPreview } from "../types/index.ts";
import {
	type AcceptanceCriterion,
	type BacklogConfig,
	type Decision,
	type DecisionInput,
	type DecisionSource,
	DOCUMENT_TYPE_VALUES,
	type Document,
	type DocumentCreateInput,
	type DocumentType,
	type DocumentUpdateInput,
	EntityType,
	isReadOnlyTask,
	isWorkingCopyTask,
	type Milestone,
	type PromoteAnswerInput,
	type SearchFilters,
	type Task,
	type TaskCommentInput,
	type TaskCreateInput,
	type TaskListFilter,
	type TaskUpdateInput,
} from "../types/index.ts";
import { normalizeAcceptanceCriterionText, normalizeChecklistText } from "../utils/acceptance-criteria.ts";
import { normalizeAssignee } from "../utils/assignee.ts";
import { decisionIndex, decisionReferenceKey } from "../utils/decision-id.ts";
import { documentDecisionStatus, fromAnswer } from "../utils/document-decision.ts";
import {
	documentIdKey,
	documentNotFoundMessage,
	documentReferenceKey,
	findDocumentById,
	normalizeDocumentId,
} from "../utils/document-id.ts";
import { getDocumentSubPathFromRelativePath, normalizeDocumentSubPath } from "../utils/document-path.ts";
import { documentTemplate } from "../utils/document-template.ts";
import { normalizeDueDate } from "../utils/due-date.ts";
import {
	type ContentIdentityReport,
	type DraftIdentityFindings,
	detectContentIdentityIssues,
} from "../utils/duplicate-detection.ts";
import { openInEditor } from "../utils/editor.ts";
import { entityIdKey, isAmbiguousIdError } from "../utils/entity-id.ts";
import { findBacklogRoot } from "../utils/find-backlog-root.ts";
import { generateNextDecisionId, generateNextDocId } from "../utils/id-generators.ts";
import { createMilestoneFilterValueResolver } from "../utils/milestone-filter.ts";
import { resolveMilestoneInputForStorage } from "../utils/milestone-storage.ts";
import {
	buildGlobPattern,
	extractIdFromFilename,
	generateNextId as generateNextPrefixedId,
	generateNextSubtaskId,
	getPrefixForType,
	normalizeId,
} from "../utils/prefix-config.ts";
import { formatValidPriorityValues, resolvePriorityValue } from "../utils/priority-config.ts";
import {
	formatValidProjectValues,
	getProjectValues,
	noProjectsConfiguredMessage,
	resolveProjectValue,
} from "../utils/project-config.ts";
import { createReadinessGraph, getTaskReadiness } from "../utils/readiness.ts";
import { assertRecordRevision, getRecordRevision, RecordChangedError } from "../utils/record-revision.ts";
import { resolveRuntimeCwd } from "../utils/runtime-cwd.ts";
import {
	getCanonicalStatus as resolveCanonicalStatus,
	getValidStatuses as resolveValidStatuses,
} from "../utils/status.ts";
import { executeStatusCallback } from "../utils/status-callback.ts";
import {
	buildDefinitionOfDoneItems,
	normalizeStringList,
	parseDelimitedStringList,
	stringArraysEqual,
	validateDependencies,
} from "../utils/task-builders.ts";
import {
	documentationEntryNamesFile,
	formatDocumentationReferencesMessage,
	isExactTaskReference,
	withoutVacatedTaskLinks,
} from "../utils/task-links.ts";
import {
	AmbiguousTaskIdError,
	canonicalTaskId,
	extractDraftIdFromFilename,
	findDuplicateDraftFilenameGroups,
	getTaskPath,
	LOCAL_TASK_LOOKUP_HINT,
	normalizeTaskId,
	normalizeTaskIdentity,
	taskIdsEqual,
} from "../utils/task-path.ts";
import { applyTaskFilters, createTaskSearchIndex } from "../utils/task-search.ts";
import { sortByOrdinal } from "../utils/task-sorting.ts";
import { attachSubtaskSummaries, findDirectSubtasks } from "../utils/task-subtasks.ts";
import { formatValidTaskTypeValues, resolveTaskTypeValue } from "../utils/task-type-config.ts";
import { upsertTaskUpdatedDate } from "../utils/task-updated-date.ts";
import { isTerminalStatus } from "../utils/terminal-status.ts";
import { formatUtcTimestamp, parseStoredUtcDate } from "../utils/utc-timestamp.ts";
import { moveWithoutReplacing } from "./archived-task-move.ts";
import { migrateConfig, needsMigration } from "./config-migration.ts";
import { ContentStore, type TaskCorpusSnapshot } from "./content-store.ts";
import { decisionLinkChange, legacyDecision, migrationPlan, resolveDecision } from "./decisions.ts";
import {
	applyDuplicateTaskIdRepair,
	type DuplicateRepairPlan,
	type DuplicateRepairResult,
	previewDuplicateTaskIdRepair,
} from "./duplicate-task-repair.ts";
import { createMilestoneLaneResolver, milestoneKey } from "./milestones.ts";
import { migrateDraftPrefixes, needsDraftPrefixMigration } from "./prefix-migration.ts";
import {
	calculateBlockOrdinals,
	calculateNewOrdinal,
	DEFAULT_ORDINAL_STEP,
	resolveOrdinalConflicts,
} from "./reorder.ts";
import { SearchService } from "./search-service.ts";
import { assertBatchCompletion, assertCompletion } from "./task-completion.ts";
import { editAttachments, previewAttachments } from "./task-documents.ts";
import { TaskIdentityIndex, type TaskIdentityRecord } from "./task-identity-index.ts";
import {
	BranchTaskLoader,
	type BranchTaskStateEntry,
	getBranchHistoryCutoff,
	getTaskLoadingMessage,
} from "./task-loader.ts";
import { recordWorkflowChange } from "./workflow-history.ts";

interface BlessedScreen {
	program: {
		/** True while the terminal is reporting mouse events to the program. */
		mouseEnabled?: boolean;
		disableMouse(): void;
		enableMouse(): void;
		hideCursor(): void;
		showCursor(): void;
		input: NodeJS.EventEmitter;
		pause?: () => (() => void) | undefined;
		flush?: () => void;
		put?: {
			keypad_local?: () => void;
			keypad_xmit?: () => void;
		};
	};
	leave(): void;
	enter(): void;
	render(): void;
	clearRegion(x1: number, x2: number, y1: number, y2: number): void;
	width: number;
	height: number;
	emit(event: string): void;
}

interface CreatedTaskWrite {
	filePath: string;
	createdContent: Buffer;
	previousIndexEntries?: GitIndexEntry[];
	generatedIndexEntries?: GitIndexEntry[];
}

interface CreatedTaskRollbackResult {
	indexRestored: boolean;
	workingPathRestored: boolean;
}

const REMOTE_REF_REFRESH_INTERVAL_MS = 60_000;

interface TaskCorpusLoadOptions {
	progressCallback?: (msg: string) => void;
	abortSignal?: AbortSignal;
	includeArchived?: boolean;
	visibleArchived?: boolean;
	/** Set only by the ContentStore corpus loader, whose result becomes the shared cross-branch state. */
	publishSharedState?: boolean;
	/** Set by task ID allocation, which cannot trust the coalesced remote-refresh window. */
	forceRemoteRefresh?: boolean;
}

interface TaskQueryOptions {
	filters?: TaskListFilter;
	query?: string;
	limit?: number;
	includeCrossBranch?: boolean;
	refreshCrossBranch?: boolean;
}

interface TaskReadOptions {
	verifyCheckout?: () => Promise<void>;
	expectedImpact?: string;
	includeCrossBranch?: boolean;
	refreshCrossBranch?: boolean;
}

interface ActiveBranchSnapshot {
	branchTips: readonly GitBranchTip[];
	currentBranch: string;
	fingerprint: string;
	stabilityFingerprint: string;
	settingsKey: string;
}

export type TuiTaskEditFailureReason =
	| "not_found"
	| "read_only"
	| "editor_failed"
	| "identity_conflict"
	| "unreadable"
	| "ambiguous";

export interface TuiTaskEditResult {
	changed: boolean;
	task?: Task;
	reason?: TuiTaskEditFailureReason;
}

/**
 * Sanitized copies of the records that referenced a task ID being vacated, by corpus. A draft
 * carries the ID its file name gives it, which is the identity its lock and its save use.
 */
type VacatedIdCleanup = {
	originals: { tasks: Task[]; archivedTasks: Task[]; drafts: Task[] };
	active: Task[];
	archived: Task[];
	drafts: Array<Task & { filePath: string }>;
};

function draftLinks(task: Task, id: string, replacement?: string): Task | null {
	const matches = (value: string) => isExactTaskReference(value, id);
	if (!task.dependencies.some(matches) && !task.references?.some(matches)) return null;
	const change = (values: string[]) =>
		values.flatMap((value) => (matches(value) ? (replacement ? [replacement] : []) : [value]));
	return { ...task, dependencies: change(task.dependencies), references: task.references && change(task.references) };
}

function vacatedIdCleanupTasks(cleanup: VacatedIdCleanup): Task[] {
	return [...cleanup.active, ...cleanup.archived];
}

function vacatedIdCleanupTargets(cleanup: VacatedIdCleanup): Task[] {
	return [...vacatedIdCleanupTasks(cleanup), ...cleanup.drafts];
}

type LinkChange = (task: Task) => Task | null;
type LinkTarget = { id: string; filePath?: string; kind?: "milestone" | "draft" | "decision" };

/** How many times a vacating operation re-takes its locks before giving up on a stable set. */
const VACATED_ID_CLEANUP_LOCK_ATTEMPTS = 5;

/**
 * Tag a failure that happened after the record had already been moved, so callers report the state
 * the project is actually in instead of an error that reads as "nothing happened" and invites a
 * retry of a mutation that already ran.
 */
function markRecordAlreadyMoved(
	error: unknown,
	state: "archiveState" | "demotionState",
	demotionFailureCause?: "cleanup" | "commit",
	move?: string,
	updated?: string[],
): Error {
	const failure = error instanceof Error ? error : new Error(String(error));
	(failure as Error & Record<string, unknown>)[state] = "moved";
	if (move)
		failure.message = `${move}. ${demotionFailureCause === "commit" ? "Git commit failed" : "Reference cleanup failed"}. ${failure.message}`;
	if (updated?.length) failure.message += `. References updated: ${updated.join(", ")}.`;
	if (state === "demotionState" && demotionFailureCause) {
		(failure as Error & Record<string, unknown>).demotionFailureCause = demotionFailureCause;
	}
	return failure;
}

/**
 * Outcome of an operation that vacates a task ID. `cleanedTaskIds` names the records that lost a
 * stored reference to it, tasks and drafts alike, so every surface can report the change instead
 * of making it silently.
 */
export interface VacatedTaskResult {
	newId?: string;
	success: boolean;
	cleanedTaskIds: string[];
}

/** What {@link Core.archiveTerminalStatusTasks} archived, skipped and could not archive. */
export interface CleanupResult {
	archivedTaskIds: string[];
	skipped: Array<{ taskId: string; reason: string }>;
	failures: Array<{ taskId: string; reason: string }>;
}

/** The lines both `backlog cleanup` and the browser's cleanup show for a cleanup result. */
export function formatCleanupResult(
	result: CleanupResult,
	selectedCount: number,
): { skipped: string[]; failed: string[]; summary: string } {
	return {
		skipped: result.skipped.map(({ taskId, reason }) => `Skipped task ${taskId}: ${reason}`),
		failed: result.failures.map(({ taskId, reason }) => `Failed to archive task ${taskId}: ${reason}`),
		summary: `Successfully archived ${result.archivedTaskIds.length} of ${selectedCount} tasks.`,
	};
}

interface TaskEditResult {
	oldId?: string;
	task: Task;
	cleanedTaskIds: string[];
}

function buildUpdatedDateComparableTask(task: Task): Record<string, unknown> {
	return {
		id: task.id,
		title: task.title,
		status: task.status,
		assignee: task.assignee ?? [],
		reporter: task.reporter,
		createdDate: task.createdDate,
		dueDate: task.dueDate,
		labels: task.labels ?? [],
		milestone: task.milestone,
		dependencies: task.dependencies ?? [],
		references: task.references ?? [],
		documentation: task.documentation ?? [],
		modifiedFiles: task.modifiedFiles ?? [],
		rawContent: task.rawContent ?? "",
		description: task.description,
		implementationPlan: task.implementationPlan,
		implementationNotes: task.implementationNotes,
		comments: task.comments ?? [],
		questions: task.questions ?? [],
		finalSummary: task.finalSummary,
		acceptanceCriteriaItems: task.acceptanceCriteriaItems ?? [],
		definitionOfDoneItems: task.definitionOfDoneItems ?? [],
		parentTaskId: task.parentTaskId,
		subtasks: task.subtasks ?? [],
		priority: task.priority,
		type: task.type,
		project: task.project,
		onStatusChange: task.onStatusChange,
	};
}

function hasUpdatedDateRelevantChanges(originalTask: Task | null, nextTask: Task): boolean {
	if (!originalTask) {
		return true;
	}

	return (
		JSON.stringify(buildUpdatedDateComparableTask(originalTask)) !==
		JSON.stringify(buildUpdatedDateComparableTask(nextTask))
	);
}

function normalizeDocumentTypeInput(type: unknown): DocumentType | undefined {
	if (type === undefined) {
		return undefined;
	}
	if (typeof type === "string" && (DOCUMENT_TYPE_VALUES as readonly string[]).includes(type)) {
		return type as DocumentType;
	}
	throw new Error(`Document type must be one of: ${DOCUMENT_TYPE_VALUES.join(", ")}.`);
}

function formatAvailableIndexHint(items: AcceptanceCriterion[], emptyMessage: string): string {
	if (items.length === 0) {
		return emptyMessage;
	}
	const indexes = items.map((item) => item.index).sort((a, b) => a - b);
	const first = indexes[0] ?? 1;
	const last = indexes[indexes.length - 1] ?? first;
	const range = first === last ? `#${first}` : `#${first}-#${last}`;
	return `Available indexes: ${range}.`;
}

/** Dependencies are validated against the working copy on both the create and the edit path. */
function formatMissingDependenciesError(invalid: string[]): Error {
	return new Error(
		`The following dependencies do not exist: ${invalid.join(", ")}. Please create these tasks first or verify the IDs. ${LOCAL_TASK_LOOKUP_HINT}`,
	);
}

/**
 * A board move rewrites the task file, so a task that belongs to another branch can only be moved
 * from that branch. Returns the reason to report, or null when the task is local and writable.
 */
function crossBranchMoveReason(task: Task, verb: "reordered" | "moved"): string | null {
	if (!task.branch) return null;
	return `Task ${task.id} exists in branch "${task.branch}" and cannot be ${verb} from the current branch. Switch to that branch to modify it.`;
}

/**
 * Structured-section input that contains its own sentinel marker as a whole
 * line is rejected before any write: wrapping it would nest markers and hide
 * the stored content from every reader (GitHub issue #932).
 */
function assertSectionInputsSafe(input: {
	description?: string;
	implementationPlan?: string;
	implementationNotes?: string;
	finalSummary?: string;
	appendImplementationPlan?: string[];
	appendImplementationNotes?: string[];
	appendFinalSummary?: string[];
}): void {
	assertSectionInputHasNoMarkerLines(input.description, "description");
	assertSectionInputHasNoMarkerLines(input.implementationPlan, "implementationPlan");
	assertSectionInputHasNoMarkerLines(input.implementationNotes, "implementationNotes");
	assertSectionInputHasNoMarkerLines(input.finalSummary, "finalSummary");
	for (const value of input.appendImplementationPlan ?? []) {
		assertSectionInputHasNoMarkerLines(value, "implementationPlan");
	}
	for (const value of input.appendImplementationNotes ?? []) {
		assertSectionInputHasNoMarkerLines(value, "implementationNotes");
	}
	for (const value of input.appendFinalSummary ?? []) {
		assertSectionInputHasNoMarkerLines(value, "finalSummary");
	}
}

/**
 * Core refused an operation because of the state a task or document is in.
 * Every interface reports the message as it is.
 */
export class RecordRefusedError extends Error {}

function refuseBrokenFrontmatterReference(error: unknown): never {
	if (error instanceof FrontmatterReferenceError) {
		throw new RecordRefusedError(error.message, { cause: error });
	}
	throw error;
}

/**
 * A change targeted a task that exists only in the archive, where tasks are read-only. Restoring
 * the task is the way to change it, so the message names the command.
 */
export class TaskArchivedError extends RecordRefusedError {
	constructor(taskId: string) {
		super(
			`Task ${taskId} is archived. Archived tasks are read-only. Restore it to the board first: backlog task restore ${taskId}`,
		);
		this.name = "TaskArchivedError";
	}
}

/** A lifecycle operation targeted a task that exists only on another branch; it is read-only here. */
export class TaskOnOtherBranchError extends RecordRefusedError {
	constructor(taskId: string, branch: string | undefined) {
		const where = branch ? `on branch "${branch}"` : "on another branch";
		super(`Task ${taskId} exists only ${where} and is read-only here. Switch to that branch to change it.`);
		this.name = "TaskOnOtherBranchError";
	}
}

/** Archive or restore found a file with the task file's name already in the destination. Nothing was changed. */
export class TaskFileExistsError extends RecordRefusedError {
	constructor(taskId: string, operation: "archive" | "restore", fileName: string) {
		super(
			operation === "archive"
				? `Task ${taskId} cannot be archived: the archive already has a file named ${fileName}.`
				: `Task ${taskId} cannot be restored: the board already has a file named ${fileName}.`,
		);
		this.name = "TaskFileExistsError";
	}
}

/** Delete or restore targeted a task that is on the board; both act on archived tasks only. */
export class TaskNotArchivedError extends RecordRefusedError {
	constructor(taskId: string, operation: "delete" | "restore") {
		super(
			operation === "delete"
				? `Task ${taskId} is not archived. A task must be archived before it can be deleted.`
				: `Task ${taskId} is not archived. It is already on the board.`,
		);
		this.name = "TaskNotArchivedError";
	}
}

/** The words of each operation: the start of its commit subject, what was done, and how it is reported. */
const DOCUMENT_OPERATION_WORDS = {
	archive: { commitVerb: "Archive", done: "archived", reported: "Archived" },
	restore: { commitVerb: "Restore", done: "restored", reported: "Restored" },
	delete: { commitVerb: "Delete", done: "deleted", reported: "Deleted" },
} as const;

type DocumentOperation = keyof typeof DOCUMENT_OPERATION_WORDS;

/**
 * A change targeted a document that is in the archive, where it is read-only: an
 * update, or archiving it a second time. Restoring it is the way to change it, so the message names
 * the command.
 */
export class DocumentArchivedError extends RecordRefusedError {
	constructor(id: string) {
		super(`Document ${id} is archived. Archived documents are read-only. Restore it first: backlog doc restore ${id}`);
		this.name = "DocumentArchivedError";
	}
}

/** Restore or delete targeted a document that is not archived; both act on archived ones only. */
export class DocumentNotArchivedError extends RecordRefusedError {
	constructor(id: string, operation: "restore" | "delete") {
		super(
			operation === "delete"
				? `Document ${id} is not archived. A document must be archived before it can be deleted.`
				: `Document ${id} is not archived, so there is nothing to restore.`,
		);
		this.name = "DocumentNotArchivedError";
	}
}

/**
 * Archive or restore found a file already at the path the record's file would move to. Neither file
 * was moved or changed. `takenPath` is written from the project root.
 */
export class DocumentFileExistsError extends RecordRefusedError {
	constructor(id: string, operation: "archive" | "restore", takenPath: string) {
		super(
			operation === "archive"
				? `Document ${id} cannot be archived: the archive already has a file at ${takenPath}.`
				: `Document ${id} cannot be restored: the docs folder already has a file at ${takenPath}.`,
		);
		this.name = "DocumentFileExistsError";
	}
}

/** The line every view of an archived document shows above the document, on every interface. */
export const ARCHIVED_DOCUMENT_NOTICE = "This document is archived and read-only.";

/**
 * Outcome of archiving, restoring or deleting a document. `listedAsDocumentationBy`
 * includes tasks and drafts with an explicit link to a deleted ID or a path the file is no
 * longer at: the path it left when it was archived or restored, and for a delete also the path it
 * had before it was archived. Core changes none of them, so every interface reports them and a
 * person can update them.
 */
export interface DocumentChangeResult {
	id: string;
	listedAsDocumentationBy: string[];
}

/**
 * What every interface reports after archive, restore or delete of a document, one
 * line each: the confirmation, then the tasks and drafts that still name a path the file is no
 * longer at, when there are any.
 */
export function describeDocumentChange(operation: DocumentOperation, result: DocumentChangeResult): string[] {
	const confirmation = `${DOCUMENT_OPERATION_WORDS[operation].reported} document ${result.id}`;
	const references = formatDocumentationReferencesMessage(result.listedAsDocumentationBy);
	return references ? [confirmation, references] : [confirmation];
}

/** A copy of a record without the `archived` flag, as a record that is listed from its folder is. */
function withoutArchivedFlag(record: Document): Document {
	const copy = { ...record };
	delete copy.archived;
	return copy;
}

/**
 * A change is on disk and only its commit failed. The message says both, so nobody runs the change
 * again: "Task TASK-1 was archived, but committing the change failed: <reason>". The archive,
 * restore and delete operations of tasks and documents throw this one error for that
 * case, and every interface reports the message as it is.
 *
 * `change` is the part before the comma, for example `Task TASK-1 was archived`. Where the browser
 * calls the operation, core tags the error with `markRecordAlreadyMoved` as well, so that the page
 * refreshes instead of offering the change again.
 */
export class ChangeNotCommittedError extends Error {
	constructor(change: string, cause: unknown) {
		const reason = cause instanceof Error ? cause.message : String(cause);
		super(`${change}, but committing the change failed: ${reason}`);
		this.name = "ChangeNotCommittedError";
	}
}

/** The subject of the commit an operation makes, for example `backlog: Archive document doc-2`. */
function documentCommitSubject(operation: DocumentOperation, id: string): string {
	return `backlog: ${DOCUMENT_OPERATION_WORDS[operation].commitVerb} document ${id}`;
}

/** The error for an operation whose change is on disk while its commit failed: "Document doc-2 was archived, but ...". */
function documentNotCommittedError(operation: DocumentOperation, id: string, cause: unknown): ChangeNotCommittedError {
	const change = `Document ${id} was ${DOCUMENT_OPERATION_WORDS[operation].done}`;
	return new ChangeNotCommittedError(change, cause);
}

/**
 * Delete targeted a task that tasks or drafts still name as their parent. A subtask's ID is built
 * on the ID the delete would release, and promoting such a draft gives it an ID built on it too.
 */
export class TaskHasSubtasksError extends RecordRefusedError {
	constructor(taskId: string, subtaskIds: string[]) {
		super(`Task ${taskId} cannot be deleted while its subtasks exist: ${subtaskIds.join(", ")}.`);
		this.name = "TaskHasSubtasksError";
	}
}

/** Delete removed the file, but a later step failed. Every interface must report the applied deletion. */
export class TaskDeletionAppliedError extends Error {}

export class Core {
	public fs: FileSystem;
	public git: GitOperations;
	private contentStore?: ContentStore;
	private searchService?: SearchService;
	private readonly enableWatchers: boolean;
	private branchTaskLoader: BranchTaskLoader;
	private projectGeneration = 0;
	private activeBranchFingerprint: string | null = null;
	private activeBranchSnapshotPromise: {
		generation: number;
		settingsKey: string;
		promise: Promise<ActiveBranchSnapshot>;
	} | null = null;
	private activeBranchRefreshPromise: Promise<void> | null = null;
	private remoteRefRefreshPromise: Promise<void> | null = null;
	private lastRemoteRefRefreshAt = 0;

	constructor(projectRoot: string, options?: { enableWatchers?: boolean }) {
		this.fs = new FileSystem(projectRoot);
		this.git = new GitOperations(projectRoot, null, () => this.fs.loadConfig());
		this.branchTaskLoader = new BranchTaskLoader(this.git);
		// Disable watchers by default for CLI commands (non-interactive)
		// Interactive modes (TUI, browser, MCP) should explicitly pass enableWatchers: true
		this.enableWatchers = options?.enableWatchers ?? false;
		// Note: Config is loaded lazily when needed since constructor can't be async
	}

	private async buildTaskIdentityIndex(
		localTasks: Array<Task & { lastModified?: Date }>,
		archivedTasks: Task[],
		branchRecords: BranchTaskStateEntry[],
		statuses: string[],
		resolutionStrategy: "most_recent" | "most_progressed",
		repositoryRoot?: string | null,
		filesystem = this.fs,
		git = this.git,
	): Promise<TaskIdentityIndex> {
		const records: TaskIdentityRecord[] = [];
		for (const task of localTasks) {
			records.push({
				id: task.id,
				type: "task",
				branch: "local",
				path: task.filePath ?? join(filesystem.tasksDir, task.id),
				lastModified:
					task.lastModified ??
					(task.updatedDate ? (parseStoredUtcDate(task.updatedDate) ?? new Date(Number.NaN)) : new Date(0)),
				task: { ...task, source: "local" },
				workingCopy: true,
			});
		}
		for (const task of archivedTasks) {
			records.push({
				id: task.id,
				type: "archived",
				branch: "local",
				path: task.filePath ?? join(filesystem.archiveTasksDir, task.id),
				lastModified:
					task.lastModified ??
					(task.updatedDate ? (parseStoredUtcDate(task.updatedDate) ?? new Date(Number.NaN)) : new Date(0)),
				task: { ...task, source: "archived" },
				workingCopy: true,
			});
		}
		records.push(...branchRecords);

		return new TaskIdentityIndex(
			records,
			{
				repositoryRoot: repositoryRoot === undefined ? await git.getRepositoryRoot() : repositoryRoot,
				projectRoot: filesystem.rootDir,
				backlogDirectory: filesystem.backlogDirName,
			},
			statuses,
			resolutionStrategy,
		);
	}

	async withCreateLock<T>(fn: () => Promise<T>): Promise<T> {
		return await this.fs.withCreateLock(fn);
	}

	async previewDuplicateTaskIdRepair(options: { includeBranches?: boolean } = {}): Promise<DuplicateRepairPlan> {
		const storeAlreadyReady = this.contentStore?.isInitialized() ?? false;
		const store = await this.getContentStore();
		if (storeAlreadyReady) {
			if (options.includeBranches) await this.refreshTasksForTaskRead();
			else await store.refreshLocalTaskCorpus();
		}
		return await previewDuplicateTaskIdRepair(this, options, store.getTaskCorpusSnapshot());
	}

	async repairDuplicateTaskIds(expectedFingerprint: string): Promise<DuplicateRepairResult> {
		const result = await applyDuplicateTaskIdRepair(this, expectedFingerprint);
		if (this.contentStore) {
			await this.contentStore.refreshTasks();
		}
		return result;
	}

	/** Reports draft files whose numeric identities collide, whose frontmatter drifted from their filename, or that are unreadable. */
	async diagnoseDraftIdentity(): Promise<DraftIdentityFindings> {
		return this.fs.diagnoseDraftIdentity();
	}

	/**
	 * Reports document files whose IDs collide or are missing, so lookups can fail
	 * closed. Archived documents are checked together with the ones in their folder,
	 * because an archived record keeps its ID: one file in each folder with the same ID is a
	 * duplicate.
	 */
	async diagnoseContentIdentity(): Promise<ContentIdentityReport> {
		const unreadableDocuments: string[] = [];
		const unreadableArchivedDocuments: string[] = [];
		const [documents, archivedDocuments] = await Promise.all([
			this.fs.listDocuments(unreadableDocuments),
			this.fs.listArchivedDocuments(unreadableArchivedDocuments),
		]);
		// An empty collected path denotes the content directory itself, which the filesystem reports
		// when it could not be scanned at all.
		const locate = (directory: string, path: string) =>
			path ? `${this.fs.backlogDirName}/${directory}/${path}` : `${this.fs.backlogDirName}/${directory}`;
		const describe = (directory: string, item: { path?: string; title: string }) =>
			item.path ? locate(directory, item.path) : item.title;
		return {
			documents: detectContentIdentityIssues(
				[
					...documents.map((document) => ({ id: document.id, path: describe(DEFAULT_DIRECTORIES.DOCS, document) })),
					...archivedDocuments.map((document) => ({
						id: document.id,
						path: describe(DEFAULT_DIRECTORIES.ARCHIVE_DOCS, document),
					})),
				],
				documentIdKey,
				[
					...unreadableDocuments.map((path) => locate(DEFAULT_DIRECTORIES.DOCS, path)),
					...unreadableArchivedDocuments.map((path) => locate(DEFAULT_DIRECTORIES.ARCHIVE_DOCS, path)),
				],
			),
		};
	}

	private async resolveCreateOrdinal(inputOrdinal: number | undefined, isDraft: boolean): Promise<number | undefined> {
		if (typeof inputOrdinal === "number") {
			return inputOrdinal;
		}
		if (isDraft) {
			return undefined;
		}

		const tasks = await this.fs.listTasks();
		const ordinals = tasks
			.map((task) => task.ordinal)
			.filter((ordinal): ordinal is number => typeof ordinal === "number" && Number.isFinite(ordinal));

		if (ordinals.length === 0) {
			return tasks.length === 0 ? DEFAULT_ORDINAL_STEP : undefined;
		}

		return Math.max(...ordinals) + DEFAULT_ORDINAL_STEP;
	}

	/** A working-copy read should never start a cross-branch scan just to retrieve a warning. */
	getContestedTaskIds(): Set<string> | undefined {
		return this.contentStore?.getContestedTaskIds();
	}

	async getContentStore(progressCallback?: (message: string) => void): Promise<ContentStore> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			let store = this.contentStore;
			if (!store) {
				// Use loadTasks as the task loader to include cross-branch tasks
				store = new ContentStore(
					filesystem,
					(callback, options) => this.loadContentStoreCorpus(callback, options),
					this.enableWatchers,
				);
				this.contentStore = store;
			}

			try {
				await store.ensureInitialized(progressCallback);
			} catch (error) {
				if (
					generation !== this.projectGeneration ||
					filesystem !== this.fs ||
					backlogRoot !== filesystem.backlogDir ||
					store !== this.contentStore
				) {
					continue;
				}
				throw error;
			}
			if (
				generation === this.projectGeneration &&
				filesystem === this.fs &&
				backlogRoot === filesystem.backlogDir &&
				store === this.contentStore
			) {
				return store;
			}
		}
	}

	async getSearchService(): Promise<SearchService> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			const store = await this.getContentStore();
			if (
				generation !== this.projectGeneration ||
				filesystem !== this.fs ||
				backlogRoot !== filesystem.backlogDir ||
				store !== this.contentStore
			) {
				continue;
			}
			let searchService = this.searchService;
			if (!searchService) {
				searchService = new SearchService(store);
				this.searchService = searchService;
			}
			try {
				await searchService.ensureInitialized();
				searchService.setDecisions(await this.fs.listDecisions());
			} catch (error) {
				if (
					generation !== this.projectGeneration ||
					filesystem !== this.fs ||
					backlogRoot !== filesystem.backlogDir ||
					store !== this.contentStore ||
					searchService !== this.searchService
				) {
					continue;
				}
				throw error;
			}
			if (
				generation === this.projectGeneration &&
				filesystem === this.fs &&
				backlogRoot === filesystem.backlogDir &&
				store === this.contentStore &&
				searchService === this.searchService
			) {
				return searchService;
			}
		}
	}

	private async refreshCachedTasksForCrossBranchRead(
		includeCrossBranch: boolean,
		storeAlreadyExisted: boolean,
	): Promise<void> {
		const store = this.contentStore;
		if (!storeAlreadyExisted || !this.enableWatchers || !includeCrossBranch || !store) {
			return;
		}

		await this.refreshTasksForTaskRead();
	}

	private getActiveBranchSettings(config: BacklogConfig | null, filesystem = this.fs) {
		const activeBranchDays = config?.activeBranchDays ?? 30;
		const checkActiveBranches = config?.checkActiveBranches !== false;
		const filesystemOnly = config?.filesystemOnly === true;
		return {
			checkActiveBranches,
			activeBranchDays,
			branchHistoryCutoff:
				checkActiveBranches && !filesystemOnly ? (getBranchHistoryCutoff(activeBranchDays)?.getTime() ?? null) : null,
			remoteOperations: config?.remoteOperations !== false,
			filesystemOnly,
			taskPrefix: config?.prefixes?.task ?? "task",
			taskResolutionStrategy: config?.taskResolutionStrategy ?? "most_progressed",
			statuses: config?.statuses ?? DEFAULT_STATUSES,
			backlogDir: filesystem.backlogDirName,
		};
	}

	private async computeActiveBranchSnapshot(
		config: BacklogConfig | null,
		filesystem = this.fs,
		git = this.git,
	): Promise<ActiveBranchSnapshot> {
		const settings = {
			...this.getActiveBranchSettings(config, filesystem),
		};
		const settingsKey = JSON.stringify(settings);

		git.setConfig(config);
		if (!settings.checkActiveBranches || settings.filesystemOnly) {
			return {
				branchTips: [],
				currentBranch: "",
				fingerprint: settingsKey,
				stabilityFingerprint: settingsKey,
				settingsKey,
			};
		}

		const branchTips = Object.freeze(
			(await git.listRecentBranchTips(settings.activeBranchDays))
				.map((tip) => Object.freeze({ ...tip }))
				.sort(
					(left, right) =>
						left.name.localeCompare(right.name) ||
						left.commit.localeCompare(right.commit) ||
						Number(left.current) - Number(right.current),
				),
		);
		const markedCurrentBranch = branchTips.find((tip) => tip.current && !tip.name.startsWith("origin/"))?.name;
		const currentBranch = markedCurrentBranch ?? (await git.getCurrentBranch()).trim();
		const fingerprintTips = branchTips.map((tip) => (tip.current ? { ...tip, commit: "working-copy" } : tip));
		return {
			branchTips,
			currentBranch,
			fingerprint: JSON.stringify({ ...settings, currentBranch, branchTips: fingerprintTips }),
			stabilityFingerprint: JSON.stringify({ ...settings, currentBranch, branchTips }),
			settingsKey,
		};
	}

	private async getActiveBranchSnapshot(
		config?: BacklogConfig | null,
		generation = this.projectGeneration,
		filesystem = this.fs,
		git = this.git,
	): Promise<ActiveBranchSnapshot> {
		const loadedConfig = config === undefined ? await filesystem.loadConfig() : config;
		const settingsKey = JSON.stringify(this.getActiveBranchSettings(loadedConfig, filesystem));
		if (
			this.activeBranchSnapshotPromise?.generation !== generation ||
			this.activeBranchSnapshotPromise.settingsKey !== settingsKey
		) {
			const snapshotPromise = this.computeActiveBranchSnapshot(loadedConfig, filesystem, git);
			const pending = { generation, settingsKey, promise: snapshotPromise };
			this.activeBranchSnapshotPromise = pending;
			const clearSnapshotPromise = () => {
				if (this.activeBranchSnapshotPromise === pending) this.activeBranchSnapshotPromise = null;
			};
			void snapshotPromise.then(clearSnapshotPromise, clearSnapshotPromise);
		}
		return await this.activeBranchSnapshotPromise.promise;
	}

	private async refreshRemoteRefsForTaskRead(
		config: BacklogConfig | null,
		git = this.git,
		options?: { force?: boolean },
	): Promise<void> {
		if (git !== this.git) return;
		if (
			config?.checkActiveBranches === false ||
			config?.remoteOperations === false ||
			config?.filesystemOnly === true
		) {
			return;
		}
		// Reads may reuse a recent fetch, but task ID allocation may not: an ID that
		// looks free only because remote refs are up to a minute old is an ID another
		// clone has already published.
		const force = options?.force === true;
		if (!force && Date.now() - this.lastRemoteRefRefreshAt < REMOTE_REF_REFRESH_INTERVAL_MS) {
			return;
		}

		// A forced request must observe refs from a fetch that started after the request
		// arrived. Joining a refresh that was already in flight is not enough: it captured
		// remote state before this request, so a push landing while it runs stays invisible
		// and allocation can hand out an ID another clone already published. Waiting that
		// refresh out first leaves the slot empty, so the fetch joined below always starts
		// afterwards. A non-forced request keeps the plain join-or-start behavior.
		if (force && this.remoteRefRefreshPromise) {
			await this.remoteRefRefreshPromise;
			// The project may have been re-pointed while we waited: reinitializeProjectRoot
			// clears this slot and installs a new GitOperations. Starting a fetch for the old
			// project now would publish it into the new project's slot, where a new-project
			// read could join it and skip the refresh it actually needs.
			if (git !== this.git) return;
		}

		if (!this.remoteRefRefreshPromise) {
			const refreshPromise = (async () => {
				git.setConfig(config);
				try {
					await git.fetch();
				} catch (error) {
					console.error("Failed to refresh remote refs:", error);
				} finally {
					if (this.git === git) this.lastRemoteRefRefreshAt = Date.now();
				}
			})();
			this.remoteRefRefreshPromise = refreshPromise;
			const clearRefreshPromise = () => {
				if (this.remoteRefRefreshPromise === refreshPromise) this.remoteRefRefreshPromise = null;
			};
			void refreshPromise.then(clearRefreshPromise, clearRefreshPromise);
		}

		await this.remoteRefRefreshPromise;
	}

	/** Refresh the existing cross-branch store only when relevant config or refs changed. */
	async refreshTasksForTaskRead(): Promise<boolean> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const git = this.git;
			const backlogRoot = filesystem.backlogDir;
			const projectChanged = () =>
				generation !== this.projectGeneration ||
				filesystem !== this.fs ||
				git !== this.git ||
				backlogRoot !== filesystem.backlogDir;
			const config = await filesystem.loadConfig();
			if (projectChanged()) continue;
			await this.refreshRemoteRefsForTaskRead(config, git);
			if (projectChanged()) continue;
			const snapshot = await this.getActiveBranchSnapshot(config, generation, filesystem, git);
			if (projectChanged()) continue;
			if (snapshot.fingerprint === this.activeBranchFingerprint) {
				const store = this.contentStore;
				if (store?.isInitialized()) await store.refreshLocalTaskCorpus();
				if (projectChanged()) continue;
				return false;
			}

			const joinedExistingRefresh = this.activeBranchRefreshPromise !== null;
			if (!this.activeBranchRefreshPromise) {
				const refreshExistingStore = this.contentStore !== undefined;
				const refreshPromise = (async () => {
					const store = await this.getContentStore();
					if (refreshExistingStore) await store.refreshTasks();
				})();
				this.activeBranchRefreshPromise = refreshPromise;
				const clearRefreshPromise = () => {
					if (this.activeBranchRefreshPromise === refreshPromise) {
						this.activeBranchRefreshPromise = null;
					}
				};
				void refreshPromise.then(clearRefreshPromise, clearRefreshPromise);
			}

			const refreshPromise = this.activeBranchRefreshPromise;
			await refreshPromise;
			if (projectChanged()) continue;
			if (joinedExistingRefresh && this.activeBranchFingerprint !== snapshot.fingerprint) continue;
			return true;
		}
	}

	private filterWorkingCopyTasks(tasks: Task[]): Task[] {
		return tasks.filter(isWorkingCopyTask);
	}

	private async requireCanonicalStatus(status: string): Promise<string> {
		const canonical = await resolveCanonicalStatus(status, this);
		if (canonical) {
			return canonical;
		}
		const validStatuses = await resolveValidStatuses(this);
		throw new Error(`Invalid status: ${status}. Valid statuses are: ${validStatuses.join(", ")}`);
	}

	private async normalizePriority(value: string | undefined): Promise<string | undefined> {
		if (value === undefined || value.trim() === "") {
			return undefined;
		}
		const config = await this.fs.loadConfig();
		const normalized = resolvePriorityValue(value, config);
		if (!normalized) {
			throw new Error(`Invalid priority: ${value}. Valid values are: ${formatValidPriorityValues(config)}`);
		}
		return normalized;
	}

	private async normalizeTaskType(value: string | undefined): Promise<string | undefined> {
		if (value === undefined || value === "") {
			return undefined;
		}
		const config = await this.fs.loadConfig();
		const canonical = resolveTaskTypeValue(value, config);
		if (!canonical) {
			throw new Error(`Invalid type: ${value}. Valid types are: ${formatValidTaskTypeValues(config)}`);
		}
		return canonical;
	}

	private async normalizeProject(value: string | undefined): Promise<string | undefined> {
		if (value === undefined || value === "") {
			return undefined;
		}
		const config = await this.fs.loadConfig();
		const configuredProjects = getProjectValues(config);
		if (configuredProjects.length === 0) {
			throw new Error(noProjectsConfiguredMessage(this.fs.configFilePath));
		}
		const canonical = resolveProjectValue(value, config);
		if (!canonical) {
			throw new Error(`Invalid project: ${value}. Valid projects are: ${formatValidProjectValues(config)}`);
		}
		return canonical;
	}

	/**
	 * Collect the records that name a task ID which demoting or deleting is about to vacate.
	 *
	 * Both free the numeric slot for the allocator, so a reference left behind stops meaning
	 * what it said: once the ID is handed to the next created task, the stale reference silently
	 * resolves to an unrelated task instead of failing closed. The scan covers the active working
	 * copy and the archived corpus, because an archived record is still read by the dependency
	 * graph, and the drafts, because a draft keeps its links when it is promoted.
	 *
	 * A draft is included only when its ID resolves to exactly the file it was read from, which is
	 * what a draft edit requires too. A draft whose file is damaged, or whose ID another file also
	 * claims, is left as it is: a draft edit refuses such a draft, and so does this cleanup.
	 */
	private async collectVacatedIdCleanup(id: string, change?: LinkChange): Promise<VacatedIdCleanup> {
		const [tasks, archivedTasks, live, history] = await Promise.all([
			this.fs.listTasks(),
			this.fs.listArchivedTasks(),
			this.fs.listHealthyDrafts(),
			this.fs.listHealthyDrafts({ archived: true }),
		]);
		const drafts = [...live, ...history.map((d) => ({ ...d, source: "archived" as const }))];
		const changes = (rows: Task[]) =>
			rows
				.filter((t) => (change ? !isExactTaskReference(t.id, id) : !taskIdsEqual(t.id, id)))
				.map(change ?? ((task) => withoutVacatedTaskLinks(task, id)))
				.filter((t): t is Task => !!t);
		const cleanedDrafts: VacatedIdCleanup["drafts"] = [];
		for (const d of changes(drafts)) {
			if (!d.filePath) throw new Error(`Missing draft path: ${d.id}`);
			const ref = await this.fs.draftReferenceFromPath(d.filePath);
			const collisions = drafts.filter((v) => entityIdKey("draft", v.id) === entityIdKey("draft", ref.canonicalId));
			if (collisions.length !== 1) {
				// Keep the existing policy for duplicate live drafts. Never select one by iteration order.
				if (!change && collisions.every((v) => v.source !== "archived")) continue;
				throw new Error(`Ambiguous draft ${d.id}`);
			}
			cleanedDrafts.push({ ...d, id: ref.canonicalId, filePath: ref.filePath });
		}
		return {
			originals: { tasks, archivedTasks, drafts },
			active: changes(tasks),
			archived: changes(archivedTasks),
			drafts: cleanedDrafts,
		};
	}

	/** Inspect the exact cleanup without allocating an ID or acquiring write locks. */
	async previewTaskRemoval(
		id: string,
		operation: TaskRemovalPreview["operation"],
		options: TaskReadOptions = {},
	): Promise<TaskRemovalPreview> {
		const target =
			operation === "delete"
				? await this.loadArchivedTask(id, "delete", options)
				: await this.loadTaskForMutation(id, options);
		if (!target) throw new Error(`Task not found: ${id}`);
		const cleanup = await this.collectVacatedIdCleanup(target.id);
		return this.describeRemoval(target.id, operation, cleanup);
	}

	private async describeRemoval(
		id: string,
		operation: TaskRemovalPreview["operation"],
		cleanup: VacatedIdCleanup,
	): Promise<TaskRemovalPreview> {
		const { tasks, archivedTasks } = cleanup.originals;
		const records = [...tasks, ...archivedTasks];
		const matches = records.filter((t) => taskIdsEqual(t.id, id));
		const target = matches[0];
		if (!target || matches.length !== 1 || (operation === "delete") !== archivedTasks.includes(target))
			throw new Error(`Cannot preview ${operation} for ${id}. Verify its identity and status.`);
		if (operation === "delete") this.checkDeletionSubtasks(target, cleanup);
		return this.describeLinkImpact(id, operation, cleanup, target.revision);
	}
	private async describeLinkImpact(
		id: string,
		operation: TaskRemovalPreview["operation"],
		cleanup: VacatedIdCleanup,
		version?: string,
	): Promise<TaskRemovalPreview> {
		const { tasks, archivedTasks, drafts } = cleanup.originals;
		const records = [...tasks, ...archivedTasks];
		const graph = createReadinessGraph({
			tasks,
			archivedTasks,
			statuses: (await this.fs.loadConfig())?.statuses,
			ambiguousIds: this.getContestedTaskIds(),
		});
		const originals = new Map([...records, ...drafts].map((t) => [t.filePath, t]));
		const targets = vacatedIdCleanupTargets(cleanup);
		const affected = targets.map((item, index) => {
			const previous = originals.get(item.filePath);
			if (!previous) throw new Error(`Cannot identify ${item.id} for preview.`);
			const kind =
				index < cleanup.active.length
					? ("task" as const)
					: index < cleanup.active.length + cleanup.archived.length
						? ("archived" as const)
						: item.source === "archived"
							? ("archivedDraft" as const)
							: ("draft" as const);
			return {
				id: item.id,
				kind,
				...(previous.milestone !== item.milestone ? { milestone: true } : {}),
				dependency: previous.dependencies.length !== item.dependencies.length,
				reference: (previous.references?.length ?? 0) !== (item.references?.length ?? 0),
				becomesReady:
					kind === "task" && !getTaskReadiness(previous, graph).isReady && getTaskReadiness(item, graph).isReady,
			};
		});
		const revision = getRecordRevision(
			JSON.stringify([id, operation, version, affected, targets.map((t) => [t.filePath, t.revision])]),
		);
		return { id, operation, revision, affected };
	}

	private checkDeletionSubtasks(current: Task, cleanup: VacatedIdCleanup) {
		const { tasks, archivedTasks, drafts } = cleanup.originals;
		const subtasks = findDirectSubtasks(current, [...tasks, ...archivedTasks, ...drafts]);
		if (subtasks.length)
			throw new TaskHasSubtasksError(
				current.id,
				subtasks.map((t) => t.id),
			);
	}

	private async verifyRemoval(
		id: string,
		operation: TaskRemovalPreview["operation"],
		cleanup: VacatedIdCleanup,
		expected?: string,
	) {
		if (expected === undefined) return;
		if ((await this.describeRemoval(id, operation, cleanup)).revision !== expected) {
			const error = new RecordChangedError("Task", id);
			error.message = `The impact of ${operation} on ${id} has changed. Review the preview again.`;
			throw error;
		}
	}

	/**
	 * Run a vacating operation while holding the record's lock and the lock of every task and
	 * draft that references the ID it is about to free.
	 *
	 * The set cannot be known without reading the corpus, and a set read before the locks are held
	 * is only a guess: a dependent edited in that window would be rewritten from the pre-edit
	 * snapshot, losing that edit, and a task that started referencing the ID in that window would
	 * not be locked and would keep the reference the operation exists to remove. So the scan is
	 * repeated inside the locks, and a scan naming a record the held locks do not cover releases
	 * them and runs again over the wider set. Widening only ever adds records, and the locks are
	 * always taken through {@link FileSystem.withTaskLocks} and then
	 * {@link FileSystem.withDraftLocks}, which sort them. The allocator lock comes last and covers
	 * the final scan and `run`, excluding creates and archive/restore membership moves throughout that span.
	 * Widening exits all three lock wrappers before retrying; it never takes more task or draft locks
	 * while holding the allocator.
	 *
	 * An arbitrary relationship edit to a record outside the locked set can still add a reference
	 * after the final scan. Such edits do not take the allocator lock. The stale reference renders
	 * as an unknown task ID until the allocator hands the number out again.
	 */
	private async withVacatedIdCleanup<T>(
		target: LinkTarget,
		vacatedTaskId: string,
		run: (cleanup: VacatedIdCleanup) => Promise<T>,
		change?: () => Promise<LinkChange>,
	): Promise<T> {
		let candidates = await this.collectVacatedIdCleanup(vacatedTaskId, await change?.());

		for (let attempt = 0; attempt < VACATED_ID_CLEANUP_LOCK_ATTEMPTS; attempt++) {
			const lockedTasks = vacatedIdCleanupTasks(candidates);
			const lockedDrafts = candidates.drafts;
			// Use the same identity relation as the corpus scan. In particular, a bare ID and the
			// configured-prefix spelling it resolves against must not cause pointless widening.
			const coversTask = (task: Task) => lockedTasks.some((candidate) => taskIdsEqual(candidate.id, task.id));
			// A draft is locked as a file, so it is covered when its file is.
			const coversDraft = (draft: Task) => lockedDrafts.some((candidate) => candidate.filePath === draft.filePath);
			// Task locks first, then draft locks, then allocator, on every attempt.
			const outcome = await this.fs.withTaskLocks(target.kind ? lockedTasks : [target, ...lockedTasks], () =>
				this.fs.withDraftLocks(
					[
						...(target.kind === "draft" && target.filePath
							? [{ filePath: target.filePath, canonicalId: target.id }]
							: []),
						...lockedDrafts.map((draft) => ({ filePath: draft.filePath, canonicalId: draft.id })),
					],
					() =>
						this.withCreateLock(async (): Promise<{ value: T } | { widened: VacatedIdCleanup }> => {
							const cleanup = await this.collectVacatedIdCleanup(vacatedTaskId, await change?.());
							if (!vacatedIdCleanupTasks(cleanup).every(coversTask) || !cleanup.drafts.every(coversDraft)) {
								return { widened: cleanup };
							}
							return { value: await run(cleanup) };
						}),
				),
			);
			if ("value" in outcome) return outcome.value;
			candidates = outcome.widened;
		}

		throw new Error(
			`Could not take a stable set of locks to clean references to ${vacatedTaskId}. Retry once the tasks and drafts referencing it stop changing.`,
		);
	}

	/**
	 * Write the sanitized records. Callers hold the locks for every one of them, taken with the
	 * operation's own lock so the mutation is one span.
	 *
	 * Every task is written to the path it was selected from, never through {@link updateTask}:
	 * that path re-resolves the record by ID, which throws on a contested identity and would fail
	 * the cleanup after the target had already been vacated. The scan already chose the exact files,
	 * and an archived record must not go through {@link updateTask} anyway - it would not be found
	 * in the active corpus and the write would look like a brand-new task whose status just changed.
	 *
	 * A draft goes through the save every draft update uses, which names the file after the draft's
	 * ID and title. A draft whose file was named otherwise is therefore saved under the new name.
	 *
	 * `filePaths` is every path the cleanup changed, for a commit: the files it wrote, and the old
	 * path of a draft it saved under a new name.
	 */
	private async writeVacatedIdCleanup(cleanup: VacatedIdCleanup): Promise<{
		cleanedTaskIds: string[];
		filePaths: string[];
	}> {
		const filePaths: string[] = [];
		const written: string[] = [];
		const updatedDate = formatUtcTimestamp();
		const writeAll = async () => {
			for (const task of cleanup.active) {
				const updated = { ...task, updatedDate };
				const savedPath = await this.fs.saveTask(updated);
				filePaths.push(savedPath);
				written.push(task.id);
				this.contentStore?.upsertTask({ ...updated, filePath: savedPath });
			}
			for (const task of cleanup.archived) {
				const updated = { ...task, updatedDate };
				const savedPath = await this.fs.saveTask(updated);
				filePaths.push(savedPath);
				written.push(task.id);
				// The record stays archived, with the reference gone. Refresh exactly this file in any
				// in-process ContentStore: a record elsewhere claiming the same ID is a conflict this
				// cleanup has no business dissolving.
				this.contentStore?.refreshArchivedTask({ ...updated, filePath: savedPath });
			}
			for (const draft of cleanup.drafts) {
				const savedPath = await this.fs.saveDraft({ ...draft, updatedDate });
				filePaths.push(savedPath);
				written.push(draft.id);
				if (draft.filePath !== savedPath) filePaths.push(draft.filePath);
			}
		};
		// One notification for the whole cleanup, as the bulk writer does for a batch of edits.
		try {
			if (this.contentStore) await this.contentStore.batchTaskUpdates(writeAll);
			else await writeAll();
		} catch (error) {
			const pending = vacatedIdCleanupTargets(cleanup)
				.slice(written.length)
				.map((record) => record.id);
			const failure = error instanceof Error ? error : new Error(String(error));
			failure.message += `. References updated: ${written.join(", ") || "none"}. Still to check: ${pending.join(", ") || "none"}.`;
			throw failure;
		}
		return { cleanedTaskIds: written, filePaths };
	}

	/**
	 * Stage a path an operation wrote or removed. A removed file has a removal to stage only when
	 * Git tracks it; asking first, rather than ignoring a failed `git add`, keeps a real staging
	 * failure from passing as "nothing to commit".
	 */
	private async stageChangedPath(path: string): Promise<void> {
		const removed = !(await Bun.file(path).exists());
		if (removed && (await this.git.getIndexEntries(path)).length === 0) return;
		await this.git.addFile(path);
	}

	async queryTasks(options: TaskQueryOptions = {}): Promise<Task[]> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			const projectChanged = () =>
				generation !== this.projectGeneration || filesystem !== this.fs || backlogRoot !== filesystem.backlogDir;
			const { filters, query, limit } = options;
			const trimmedQuery = query?.trim();
			const includeCrossBranch = options.includeCrossBranch ?? true;
			const milestoneResolverPromise = filters?.milestone
				? Promise.all([filesystem.listMilestones(), filesystem.listArchivedMilestones()]).then(
						([activeMilestones, archivedMilestones]) =>
							createMilestoneFilterValueResolver([...activeMilestones, ...archivedMilestones]),
					)
				: undefined;

			const applyFiltersAndLimit = async (collection: Task[]): Promise<Task[]> => {
				const resolveMilestoneLabel = milestoneResolverPromise ? await milestoneResolverPromise : undefined;
				let filtered = filters ? applyTaskFilters(collection, { ...filters, resolveMilestoneLabel }) : [...collection];
				if (!includeCrossBranch) {
					filtered = this.filterWorkingCopyTasks(filtered);
				}
				if (typeof limit === "number" && limit >= 0) {
					return filtered.slice(0, limit);
				}
				return filtered;
			};

			if (!includeCrossBranch) {
				const localTasks = await filesystem.listTasks({ summary: true });
				if (projectChanged()) continue;
				const tasks = trimmedQuery ? createTaskSearchIndex(localTasks).search({ query: trimmedQuery }) : localTasks;
				const filteredTasks = await applyFiltersAndLimit(tasks);
				if (projectChanged()) continue;
				return filteredTasks;
			}

			const storeAlreadyReady = this.contentStore?.isInitialized() ?? false;
			const store = await this.getContentStore();
			if (projectChanged() || store !== this.contentStore) continue;
			await this.refreshCachedTasksForCrossBranchRead(
				includeCrossBranch,
				storeAlreadyReady && options.refreshCrossBranch !== false,
			);
			if (projectChanged() || store !== this.contentStore) continue;

			if (!trimmedQuery) {
				const filteredTasks = await applyFiltersAndLimit(store.getTasks());
				if (projectChanged() || store !== this.contentStore) continue;
				return filteredTasks;
			}

			const searchService = await this.getSearchService();
			if (projectChanged() || store !== this.contentStore) continue;
			const searchFilters: SearchFilters = {};
			if (filters?.needsFeedback) searchFilters.needsFeedback = true;
			if (filters?.status) {
				searchFilters.status = filters.status;
			}
			if (filters?.excludeStatus) {
				searchFilters.excludeStatus = filters.excludeStatus;
			}
			if (filters?.type) {
				searchFilters.type = filters.type;
			}
			if (filters?.project) {
				searchFilters.project = filters.project;
			}
			if (filters?.priority) {
				searchFilters.priority = filters.priority;
			}
			if (filters?.assignee) {
				searchFilters.assignee = filters.assignee;
			}
			if (filters?.labels) {
				searchFilters.labels = filters.labels;
				searchFilters.labelMatch = filters.labelMatch;
			}

			const searchResults = searchService.search({
				query: trimmedQuery,
				limit,
				types: ["task"],
				filters: Object.keys(searchFilters).length > 0 ? searchFilters : undefined,
			});

			const seen = new Set<string>();
			const tasks: Task[] = [];
			for (const result of searchResults) {
				if (result.type !== "task") continue;
				const task = result.task;
				if (seen.has(task.id)) continue;
				seen.add(task.id);
				tasks.push(task);
			}

			const filteredTasks = await applyFiltersAndLimit(tasks);
			if (projectChanged() || store !== this.contentStore) continue;
			return filteredTasks;
		}
	}

	async getTask(taskId: string, options: TaskReadOptions = {}): Promise<Task | null> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			const projectChanged = () =>
				generation !== this.projectGeneration || filesystem !== this.fs || backlogRoot !== filesystem.backlogDir;
			const storeAlreadyReady = this.contentStore?.isInitialized() ?? false;
			const store = await this.getContentStore();
			if (projectChanged() || store !== this.contentStore) continue;
			if (storeAlreadyReady && options.refreshCrossBranch !== false) {
				await this.refreshTasksForTaskRead();
			}
			if (projectChanged() || store !== this.contentStore) continue;
			const identityResolution = store.resolveTaskForRead(taskId);
			if (identityResolution.status === "ambiguous") {
				throw new AmbiguousTaskIdError(taskId, identityResolution.candidates);
			}
			if (identityResolution.status === "found") return identityResolution.task;
			// Diagnose a file skipped during loading without bypassing the identity index's result.
			try {
				await filesystem.loadTask(taskId);
			} catch (error) {
				if (projectChanged()) continue;
				throw error;
			}
			if (projectChanged()) continue;
			return null;
		}
	}

	async getTaskWithSubtasks(taskId: string, localTasks?: Task[], options: TaskReadOptions = {}): Promise<Task | null> {
		while (true) {
			const generation = this.projectGeneration;
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			const task =
				options.includeCrossBranch === false
					? await this.loadWorkingCopyTask(taskId, false, localTasks)
					: await this.getTask(taskId, options);
			if (generation !== this.projectGeneration || filesystem !== this.fs || backlogRoot !== filesystem.backlogDir)
				continue;
			if (!task) return null;

			const tasks = localTasks ?? (await filesystem.listTasks({ summary: true }));
			if (generation !== this.projectGeneration || filesystem !== this.fs || backlogRoot !== filesystem.backlogDir)
				continue;
			return attachSubtaskSummaries(task, tasks);
		}
	}

	async loadTaskById(taskId: string, options: TaskReadOptions = {}): Promise<Task | null> {
		return options.includeCrossBranch === false
			? await this.loadWorkingCopyTask(taskId, false)
			: await this.getTask(taskId, options);
	}

	private async buildWorkingCopyTaskIndex(activeTasks?: Task[]): Promise<TaskIdentityIndex> {
		let suppliedActiveTasks = activeTasks;
		while (true) {
			const filesystem = this.fs;
			const backlogRoot = filesystem.backlogDir;
			const [localTasks, archivedTasks, config] = await Promise.all([
				suppliedActiveTasks ? Promise.resolve(suppliedActiveTasks) : filesystem.listTasks({ summary: true }),
				filesystem.listArchivedTasks({ summary: true }),
				filesystem.loadConfig(),
			]);
			if (this.fs !== filesystem || backlogRoot !== filesystem.backlogDir) {
				suppliedActiveTasks = undefined;
				continue;
			}
			const index = await this.buildTaskIdentityIndex(
				localTasks,
				archivedTasks,
				[],
				config?.statuses ?? [...DEFAULT_STATUSES],
				config?.taskResolutionStrategy ?? "most_progressed",
				null,
				filesystem,
			);
			if (this.fs === filesystem && backlogRoot === filesystem.backlogDir) return index;
			suppliedActiveTasks = undefined;
		}
	}

	async loadWorkingCopyTasks(includeArchived = false): Promise<Task[]> {
		return (await this.buildWorkingCopyTaskIndex()).getTasks(includeArchived);
	}

	private async loadWorkingCopyTask(taskId: string, forMutation: boolean, activeTasks?: Task[]): Promise<Task | null> {
		const resolve = (index: TaskIdentityIndex) =>
			forMutation ? index.resolveForMutation(taskId) : index.resolveForRead(taskId);
		let resolution = resolve(await this.buildWorkingCopyTaskIndex(activeTasks));
		if (resolution.status === "not-found") {
			// A list may skip a file mid-write. The explicit lookup reports parse errors and can
			// see a completed write. Recheck the index so duplicate and archived IDs still fail closed.
			const recovered = await this.fs.loadTask(taskId);
			if (recovered && taskIdsEqual(recovered.id, taskId)) resolution = resolve(await this.buildWorkingCopyTaskIndex());
		}
		if (resolution.status === "ambiguous") throw new AmbiguousTaskIdError(taskId, resolution.candidates);
		if (resolution.status === "archived") throw new TaskArchivedError(resolution.taskId);
		if (resolution.status === "found") return { ...resolution.task };
		return null;
	}

	/**
	 * Load the task a mutation targets. Only a task on the board can be changed: an ambiguous ID
	 * and an archived task both throw, and null means no working-copy record claims the ID.
	 */
	private async loadTaskForMutation(taskId: string, options: TaskReadOptions = {}): Promise<Task | null> {
		if (options.includeCrossBranch === false) {
			return await this.loadWorkingCopyTask(taskId, true);
		}
		const store = await this.getContentStore();
		await store.refreshTasks();
		const resolution = store.resolveTaskForMutation(taskId);
		if (resolution.status === "ambiguous") throw new AmbiguousTaskIdError(taskId, resolution.candidates);
		if (resolution.status === "archived") throw new TaskArchivedError(resolution.taskId);
		if (resolution.status === "found") return { ...resolution.task };
		await this.fs.loadTask(taskId);
		return null;
	}

	/**
	 * Called when a lifecycle operation finds no record for an ID in the working copy. If the
	 * cross-branch read still finds the task, on the board or in the archive of another branch, it is
	 * read-only here and the caller is told that instead of "not found". An ID that several records
	 * claim across branches fails closed as ambiguous, as it does for a read.
	 *
	 * A caller that reads the working copy only (the CLI) never asks. `task edit` does not ask
	 * either: it reports such a task as not found. The store is read as it is, without a refresh,
	 * because every caller has just loaded or refreshed it to look for the working-copy record.
	 */
	private async refuseTaskOnOtherBranch(taskId: string, options: TaskReadOptions): Promise<void> {
		if (options.includeCrossBranch === false) return;
		const resolution = (await this.getContentStore()).resolveTaskForRead(taskId);
		if (resolution.status === "ambiguous") throw new AmbiguousTaskIdError(taskId, resolution.candidates);
		if (resolution.status === "found") {
			throw new TaskOnOtherBranchError(resolution.task.id, resolution.task.branch);
		}
	}

	/**
	 * Load the archived task that delete or restore targets, from the working copy. A task on the
	 * board throws `TaskNotArchivedError` for that operation, a task that exists only on another
	 * branch throws `TaskOnOtherBranchError`, an ambiguous ID throws, and null means no record
	 * claims the ID.
	 */
	private async loadArchivedTask(
		taskId: string,
		operation: "delete" | "restore",
		options: TaskReadOptions,
	): Promise<Task | null> {
		const task = await this.loadWorkingCopyTask(taskId, false);
		if (!task) await this.refuseTaskOnOtherBranch(taskId, options);
		if (task && task.source !== "archived") throw new TaskNotArchivedError(task.id, operation);
		return task;
	}

	async getTaskContent(taskId: string): Promise<string | null> {
		const task = await this.fs.loadTask(taskId);
		const filePath = task?.filePath ?? null;
		if (!filePath) return null;
		return await Bun.file(filePath).text();
	}

	/**
	 * The document an ID names, from the docs folder or from the archive (`archived` is then set).
	 * Every interface resolves a document ID here. The two folders are searched together, so an ID
	 * that more than one file claims fails closed with `AmbiguousIdError` wherever the files are, and
	 * the message names each file by its path from the project root.
	 */
	async getDocument(documentId: string): Promise<Document | null> {
		const unreadable: string[] = [];
		const [documents, archivedDocuments] = await Promise.all([
			this.fs.listDocuments(unreadable),
			this.fs.listArchivedDocuments(unreadable),
		]);
		const found = findDocumentById([...documents, ...archivedDocuments], documentId, (document) =>
			this.fs.documentProjectPath(document),
		);
		if (!found && unreadable.length) {
			// IDs come from frontmatter. A failed scan cannot establish that an ID is missing.
			throw new Error(`Unable to read documentation: ${unreadable.map((path) => path || ".").join(", ")}`);
		}
		return found;
	}

	/** Read-only aliases never participate in document edits, archive or deletion. */
	async readDocumentLink(id: string): Promise<Document | Decision | null> {
		const doc = await this.getDocument(id);
		const key = documentIdKey(id);
		if (doc || !key) return doc;
		const records = (await Promise.all([this.fs.listDecisions(), this.fs.listDecisions(true)])).flat();
		const alias = decisionIndex(records)(key);
		if (alias === null) throw new RecordRefusedError(`Ambiguous migrated document ID: ${id}`);
		return alias ?? null;
	}

	/** Show the stored file with a notice above archived documents. */
	async getDocumentViewText(documentId: string): Promise<string | null> {
		const document = await this.readDocumentLink(documentId);
		if (!document) return null;

		const path =
			"legacyId" in document && document.legacyId
				? this.fs.decisionFilePath(document)
				: this.fs.documentFilePath(document);
		const content = await Bun.file(path).text();
		return document.archived ? `${ARCHIVED_DOCUMENT_NOTICE}\n\n${content}` : content;
	}

	/**
	 * Re-point this Core instance to a different project root.
	 * Disposes caches and re-creates FileSystem / GitOperations.
	 */
	reinitializeProjectRoot(projectRoot: string): void {
		this.projectGeneration += 1;
		this.disposeSearchService();
		this.disposeContentStore();
		this.fs = new FileSystem(projectRoot);
		this.git = new GitOperations(projectRoot, null, () => this.fs.loadConfig());
		this.branchTaskLoader = new BranchTaskLoader(this.git);
	}

	disposeSearchService(): void {
		if (this.searchService) {
			this.searchService.dispose();
			this.searchService = undefined;
		}
	}

	disposeContentStore(): void {
		if (this.contentStore) {
			this.contentStore.dispose();
			this.contentStore = undefined;
		}
		this.activeBranchFingerprint = null;
		this.activeBranchSnapshotPromise = null;
		this.activeBranchRefreshPromise = null;
		this.remoteRefRefreshPromise = null;
		this.lastRemoteRefRefreshAt = 0;
	}

	// Backward compatibility aliases
	get filesystem() {
		return this.fs;
	}

	get gitOps() {
		return this.git;
	}

	async ensureConfigLoaded(): Promise<void> {
		try {
			const config = await this.fs.loadConfig();
			this.git.setConfig(config);
		} catch (error) {
			// A config value Backlog refuses to read is the user's to fix and must reach the command;
			// only the recoverable git-configuration failures this guard exists for are suppressed.
			if (isConfigValueError(error)) {
				throw error;
			}
			// Config loading failed, git operations will work with null config
			if (process.env.DEBUG) {
				console.warn("Failed to load config for git operations:", error);
			}
		}
	}

	private async getBacklogDirectoryName(): Promise<string> {
		return this.fs.backlogDirName;
	}

	async shouldAutoCommit(overrideValue?: boolean): Promise<boolean> {
		const config = await this.fs.loadConfig();
		this.git.setConfig(config);
		if (config?.filesystemOnly) {
			return false;
		}
		// If override is explicitly provided, use it
		if (overrideValue !== undefined) {
			return overrideValue;
		}
		// Otherwise, check config (default to false for safety)
		return config?.autoCommit ?? false;
	}

	async getGitOps() {
		await this.ensureConfigLoaded();
		return this.git;
	}

	// Config migration
	private parseLegacyInlineArray(value: string): string[] {
		const items: string[] = [];
		let current = "";
		let quote: '"' | "'" | null = null;

		const pushCurrent = () => {
			const normalized = current.trim().replace(/\\(['"])/g, "$1");
			if (normalized) {
				items.push(normalized);
			}
			current = "";
		};

		for (let i = 0; i < value.length; i += 1) {
			const ch = value[i];
			const prev = i > 0 ? value[i - 1] : "";
			if (quote) {
				if (ch === quote && prev !== "\\") {
					quote = null;
					continue;
				}
				current += ch;
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === ",") {
				pushCurrent();
				continue;
			}
			current += ch;
		}
		pushCurrent();
		return items;
	}

	private stripYamlComment(value: string): string {
		let quote: '"' | "'" | null = null;
		for (let i = 0; i < value.length; i += 1) {
			const ch = value[i];
			const prev = i > 0 ? value[i - 1] : "";
			if (quote) {
				if (ch === quote && prev !== "\\") {
					quote = null;
				}
				continue;
			}
			if (ch === '"' || ch === "'") {
				quote = ch;
				continue;
			}
			if (ch === "#") {
				return value.slice(0, i).trimEnd();
			}
		}
		return value;
	}

	private parseLegacyYamlValue(value: string): string {
		const trimmed = this.stripYamlComment(value).trim();
		const singleQuoted = trimmed.match(/^'(.*)'$/);
		if (singleQuoted?.[1] !== undefined) {
			return singleQuoted[1].replace(/''/g, "'");
		}
		const doubleQuoted = trimmed.match(/^"(.*)"$/);
		if (doubleQuoted?.[1] !== undefined) {
			return doubleQuoted[1].replace(/\\"/g, '"').replace(/\\'/g, "'");
		}
		return trimmed;
	}

	private async extractLegacyConfigMilestones(): Promise<string[]> {
		try {
			const configPath = this.fs.configFilePath;
			const content = await Bun.file(configPath).text();
			const lines = content.split("\n");
			for (let i = 0; i < lines.length; i += 1) {
				const line = lines[i] ?? "";
				const match = line.match(/^(\s*)milestones\s*:\s*(.*)$/);
				if (!match) {
					continue;
				}

				const milestoneIndent = (match[1] ?? "").length;
				const trailing = this.stripYamlComment(match[2] ?? "").trim();
				if (trailing.startsWith("[")) {
					let combined = trailing;
					let closed = trailing.endsWith("]");
					let j = i + 1;
					while (!closed && j < lines.length) {
						const segment = this.stripYamlComment(lines[j] ?? "").trim();
						combined += segment;
						if (segment.includes("]")) {
							closed = true;
							break;
						}
						j += 1;
					}
					if (closed) {
						const openIndex = combined.indexOf("[");
						const closeIndex = combined.lastIndexOf("]");
						if (openIndex !== -1 && closeIndex > openIndex) {
							const parsed = this.parseLegacyInlineArray(combined.slice(openIndex + 1, closeIndex));
							return parsed.map((item) => this.parseLegacyYamlValue(item)).filter(Boolean);
						}
					}
				}
				if (trailing.length > 0) {
					const single = this.parseLegacyYamlValue(trailing);
					return single ? [single] : [];
				}

				const values: string[] = [];
				for (let j = i + 1; j < lines.length; j += 1) {
					const nextLine = lines[j] ?? "";
					if (!nextLine.trim()) {
						continue;
					}
					const nextIndent = nextLine.match(/^\s*/)?.[0].length ?? 0;
					if (nextIndent <= milestoneIndent) {
						break;
					}
					const trimmed = nextLine.trim();
					if (!trimmed.startsWith("-")) {
						continue;
					}
					const itemValue = this.parseLegacyYamlValue(trimmed.slice(1));
					if (itemValue) {
						values.push(itemValue);
					}
				}
				return values;
			}
			return [];
		} catch {
			return [];
		}
	}

	private async migrateLegacyConfigMilestonesToFiles(legacyMilestones: string[]): Promise<void> {
		if (legacyMilestones.length === 0) {
			return;
		}
		const existingMilestones = await this.fs.listMilestones();
		const existingKeys = new Set<string>();
		for (const milestone of existingMilestones) {
			const idKey = milestone.id.trim().toLowerCase();
			const titleKey = milestone.title.trim().toLowerCase();
			if (idKey) {
				existingKeys.add(idKey);
			}
			if (titleKey) {
				existingKeys.add(titleKey);
			}
		}
		for (const name of legacyMilestones) {
			const normalized = name.trim();
			const key = normalized.toLowerCase();
			if (!normalized || existingKeys.has(key)) {
				continue;
			}
			const created = await this.fs.createMilestone(normalized);
			const createdIdKey = created.id.trim().toLowerCase();
			const createdTitleKey = created.title.trim().toLowerCase();
			if (createdIdKey) {
				existingKeys.add(createdIdKey);
			}
			if (createdTitleKey) {
				existingKeys.add(createdTitleKey);
			}
		}
	}

	async ensureConfigMigrated(): Promise<void> {
		await this.ensureConfigLoaded();
		const legacyMilestones = await this.extractLegacyConfigMilestones();
		let config = await this.fs.loadConfig();
		const needsSchemaMigration = !config || needsMigration(config);

		if (needsSchemaMigration) {
			config = migrateConfig(config || {});
		}
		if (legacyMilestones.length > 0) {
			await this.migrateLegacyConfigMilestonesToFiles(legacyMilestones);
		}
		if (config && (needsSchemaMigration || legacyMilestones.length > 0)) {
			// Rewrite config to apply schema defaults and strip legacy milestones key after successful migration.
			await this.fs.saveConfig(config);
		}

		// Run draft prefix migration if needed (one-time migration)
		// This renames task-*.md files in drafts/ to draft-*.md
		if (needsDraftPrefixMigration(config)) {
			await migrateDraftPrefixes(this.fs);
		}
	}

	// ID generation
	/**
	 * Generates the next ID for a given entity type.
	 *
	 * @param type - The entity type (Task, Draft, Document). Defaults to Task.
	 * @param parent - Optional parent ID for subtask generation (only applicable for tasks).
	 * @returns The next available ID (e.g., "task-42", "draft-5", "doc-3")
	 *
	 * Folder scanning by type:
	 * - Task: /tasks and the archived task directories, cross-branch (if enabled), remote (if enabled)
	 * - Draft: /drafts only
	 * - Document: /docs and the archived documents
	 */
	async generateNextId(type: EntityType = EntityType.Task, parent?: string): Promise<string> {
		const config = await this.fs.loadConfig();
		const prefix = getPrefixForType(type, config ?? undefined);

		// Collect existing IDs based on entity type
		const allIds = await this.getExistingIdsForType(type);

		if (parent) {
			// Subtask generation (only applicable for tasks)
			const normalizedParent = allIds.find((id) => taskIdsEqual(parent, id)) ?? normalizeTaskId(parent);
			return generateNextSubtaskId(allIds, normalizedParent, prefix, config?.zeroPaddedIds);
		}

		return generateNextPrefixedId(allIds, prefix, config?.zeroPaddedIds);
	}

	/**
	 * Task files found by name in this project's tasks folder and archived task folders and, inside
	 * a Git repository, in the same folders of every other worktree. A file reserves the number in
	 * its name whatever its frontmatter says, and worktrees share the task ID namespace before their
	 * files are committed.
	 */
	private async loadTaskFileNameEntries(taskPrefix: string): Promise<BranchTaskStateEntry[]> {
		const backlogDir = await this.getBacklogDirectoryName();
		const projectRoot = this.fs.rootDir;
		// This project is always read: outside a Git repository there is no worktree list to find it in.
		const entries = await this.loadTaskFileNameEntriesFromProject(projectRoot, backlogDir, taskPrefix, projectRoot);

		const [repoRoot, worktreeRoots] = await Promise.all([this.git.getRepositoryRoot(), this.git.listWorktreePaths()]);
		if (!repoRoot) {
			return entries;
		}
		const projectRelativePath = relative(repoRoot, projectRoot);
		if (projectRelativePath.startsWith("..") || isAbsolute(projectRelativePath)) {
			return entries;
		}

		for (const worktreeRoot of worktreeRoots) {
			const worktreeProjectRoot = projectRelativePath ? join(worktreeRoot, projectRelativePath) : worktreeRoot;
			if (worktreeProjectRoot === projectRoot) continue;
			entries.push(
				...(await this.loadTaskFileNameEntriesFromProject(worktreeProjectRoot, backlogDir, taskPrefix, worktreeRoot)),
			);
		}

		return entries;
	}

	/**
	 * Task files found by name under one project root: this project, or the same project in another
	 * worktree. `worktreeRoot` labels the entries with the place they were found in.
	 */
	private async loadTaskFileNameEntriesFromProject(
		projectRoot: string,
		backlogDir: string,
		taskPrefix: string,
		worktreeRoot: string,
	): Promise<BranchTaskStateEntry[]> {
		const globPattern = buildGlobPattern(taskPrefix.toLowerCase());
		const directories: Array<{ path: string; type: "task" | "archived" }> = [
			{ path: join(projectRoot, backlogDir, DEFAULT_DIRECTORIES.TASKS), type: "task" },
			...ARCHIVED_TASK_DIRECTORIES.map((directory) => ({
				path: join(projectRoot, backlogDir, directory),
				type: "archived" as const,
			})),
		];
		const entries: BranchTaskStateEntry[] = [];

		for (const { path, type } of directories) {
			let files: string[];
			try {
				files = await Array.fromAsync(new Bun.Glob(globPattern).scan({ cwd: path, followSymlinks: true }));
			} catch {
				continue;
			}

			for (const file of files) {
				const id = extractIdFromFilename(file, taskPrefix);
				if (!id) continue;

				const filePath = join(path, file);
				const stats = await stat(filePath).catch(() => null);
				entries.push({
					id,
					type,
					branch: `worktree:${worktreeRoot}`,
					path: filePath,
					lastModified: stats?.mtime ?? new Date(0),
				});
			}
		}

		return entries;
	}

	/**
	 * Every task ID that is taken: tasks on the board and archived tasks, in the working copy, in
	 * sibling worktrees and (when cross-branch checks are enabled) in the scanned branches. An
	 * archived task keeps its ID, so allocation never hands that ID out again.
	 */
	private async getOccupiedTaskIds(): Promise<string[]> {
		const snapshot = await this.loadTasksWithStableBranchSnapshot({ forceRemoteRefresh: true });
		const config = snapshot.config;
		const taskPrefix = config?.prefixes?.task ?? "task";
		if (!snapshot.identityIndex) throw new Error("Task corpus identity index was not initialized");

		// The identity index holds the IDs stored in frontmatter. A number is also taken when a file
		// name claims it, in this project or in a worktree of the same repository.
		const fileNameEntries = await this.loadTaskFileNameEntries(taskPrefix);
		const occupiedIds = new Set(snapshot.identityIndex.getOccupiedIds());
		for (const entry of fileNameEntries) occupiedIds.add(entry.id);
		return [...occupiedIds];
	}

	/**
	 * Gets all existing IDs for a given entity type.
	 * Used internally by generateNextId to determine the next available ID.
	 */
	private async getExistingIdsForType(type: EntityType): Promise<string[]> {
		switch (type) {
			case EntityType.Task: {
				return this.getOccupiedTaskIds();
			}
			case EntityType.Draft: {
				return this.fs.listOccupiedDraftIds();
			}
			case EntityType.Document: {
				// An archived document keeps its ID, so that ID is taken too.
				const [documents, archivedDocuments] = await Promise.all([
					this.fs.listDocuments(),
					this.fs.listArchivedDocuments(),
				]);
				return [...documents, ...archivedDocuments].map((d) => d.id);
			}
			default:
				return [];
		}
	}

	private async writePreparedTask(task: Task, isDraft: boolean): Promise<string> {
		if (isDraft) {
			task.status = "Draft";
			normalizeAssignee(task);
			return await this.fs.saveDraft(task);
		}

		normalizeAssignee(task);
		recordWorkflowChange(undefined, task, "create");
		return await this.fs.saveTask(task);
	}

	private async finalizeCreatedTask(
		task: Task,
		filepath: string,
		isDraft: boolean,
		autoCommit: boolean,
		write?: CreatedTaskWrite,
	): Promise<Task | null> {
		const savedTask = isDraft ? await this.fs.loadDraft(task.id) : await this.fs.loadTask(task.id);

		if (!isDraft && this.contentStore && savedTask) {
			this.contentStore.upsertTask(savedTask);
		}

		if (autoCommit) {
			if (isDraft) {
				await this.git.addFile(filepath);
				if (write) write.generatedIndexEntries = await this.git.getIndexEntries(filepath);
				await this.git.commitTaskChange(task.id, `Create draft ${task.id}`, filepath);
			} else {
				await this.git.addAndCommitTaskFile(task.id, filepath, "create", (entries) => {
					if (write) write.generatedIndexEntries = entries;
				});
			}
		}

		return savedTask;
	}

	private async readFileIfPresent(filePath: string): Promise<Buffer | null> {
		try {
			return await readFile(filePath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}

	private async rollbackCreatedTask(write: CreatedTaskWrite): Promise<CreatedTaskRollbackResult> {
		let indexRestored = true;
		if (write.generatedIndexEntries) {
			indexRestored = await this.git.restoreIndexEntriesIfMatches(
				write.filePath,
				write.generatedIndexEntries,
				write.previousIndexEntries ?? [],
			);
		}

		// A create adds one new file and touches no other, so undoing it means removing that file.
		// A file that no longer holds what the create wrote is left for the user.
		const currentContent = await this.readFileIfPresent(write.filePath);
		const stillOwnsCreatedPath = currentContent?.equals(write.createdContent) ?? false;
		let workingPathRestored = false;
		if (currentContent === null) {
			workingPathRestored = true;
		} else if (stillOwnsCreatedPath && indexRestored) {
			await unlink(write.filePath);
			workingPathRestored = true;
		}

		if (this.contentStore) {
			await this.contentStore.refreshTasks();
		}

		return { indexRestored, workingPathRestored };
	}

	private async resolveMilestone(value: string | null | undefined, previous?: string): Promise<string | undefined> {
		const name = value?.trim();
		if (!name || name === previous) return name || undefined;
		const [active, archived] = await Promise.all([this.fs.listMilestones(), this.fs.listArchivedMilestones()]);
		return resolveMilestoneInputForStorage(name, [...active, ...archived]);
	}

	async createTaskFromInput(input: TaskCreateInput, autoCommit?: boolean): Promise<{ task: Task; filePath?: string }> {
		if (!input.title || input.title.trim().length === 0) {
			throw new Error("Title is required to create a task.");
		}
		assertSectionInputsSafe(input);

		// Determine if this is a draft BEFORE generating the ID
		const milestone = await this.resolveMilestone(input.milestone);
		const requestedStatus = input.status?.trim();
		const isDraft = requestedStatus?.toLowerCase() === "draft";
		const requestedParentTaskId = input.parentTaskId?.trim();

		// Generate ID with appropriate entity type - drafts get DRAFT-X, tasks get TASK-X
		const entityType = isDraft ? EntityType.Draft : EntityType.Task;

		const normalizedLabels = normalizeStringList(input.labels) ?? [];
		const normalizedAssignees = normalizeStringList(input.assignee) ?? [];
		const normalizedDependencies = parseDelimitedStringList(input.dependencies) ?? [];
		const attachments = await editAttachments(this, {}, input);
		const normalizedModifiedFiles = normalizeStringList(input.modifiedFiles) ?? [];
		const dueDate = normalizeDueDate(input.dueDate, "Due date");

		let status = "";
		if (requestedStatus) {
			if (isDraft) {
				status = "Draft";
			} else {
				status = await this.requireCanonicalStatus(requestedStatus);
			}
		}

		const priority = await this.normalizePriority(input.priority);
		const type = await this.normalizeTaskType(input.type);
		const project = await this.normalizeProject(input.project);
		const createdDate = formatUtcTimestamp();
		if (
			input.ordinal !== undefined &&
			(typeof input.ordinal !== "number" || !Number.isFinite(input.ordinal) || input.ordinal < 0)
		) {
			throw new Error("Ordinal must be a non-negative number.");
		}

		const acceptanceCriteriaItems = Array.isArray(input.acceptanceCriteria)
			? input.acceptanceCriteria
					.map((criterion, index) => ({
						index: index + 1,
						text: normalizeAcceptanceCriterionText(String(criterion.text ?? "")),
						checked: Boolean(criterion.checked),
					}))
					.filter((criterion) => criterion.text.length > 0)
			: [];
		const config = await this.fs.loadConfig();
		const definitionOfDoneItems = buildDefinitionOfDoneItems({
			defaults: config?.definitionOfDone,
			add: input.definitionOfDoneAdd,
			disableDefaults: input.disableDefinitionOfDoneDefaults,
		});
		const resolvedStatus = isDraft ? "Draft" : status || config?.defaultStatus || FALLBACK_STATUS;
		// An absent assignee means "no opinion" and takes the configured default; an explicit
		// assignee replaces it entirely, and an explicit empty list means "unassigned".
		const resolvedAssignees =
			input.assignee === undefined ? (normalizeStringList(config?.defaultAssignee) ?? []) : normalizedAssignees;
		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);

		const { task, write } = await this.withCreateLock(async () => {
			const parentTaskId = requestedParentTaskId
				? await this.resolveParentTaskIdForCreate(requestedParentTaskId)
				: undefined;
			const id = await this.generateNextId(entityType, isDraft ? undefined : parentTaskId);
			// Validated inside the create lock, against the allocated identity: a record can hold a
			// dangling dependency on exactly this not-yet-existing ID, so materializing it with a
			// dependency pointing back would store a cycle that no later edit could have created.
			const { valid: validDependencies, invalid: invalidDependencies } = await validateDependencies(
				normalizedDependencies,
				this,
				{
					id,
					title: input.title.trim(),
					status: resolvedStatus,
					assignee: [],
					createdDate,
					labels: [],
					dependencies: [],
				},
			);
			if (invalidDependencies.length > 0) {
				throw formatMissingDependenciesError(invalidDependencies);
			}
			const ordinal = await this.resolveCreateOrdinal(input.ordinal, isDraft);
			const task: Task = {
				id,
				title: input.title.trim(),
				status: resolvedStatus,
				assignee: resolvedAssignees,
				labels: normalizedLabels,
				dependencies: validDependencies,
				references: attachments?.references ?? [],
				documentation: attachments?.documentation ?? [],
				decisions: attachments?.decisions ?? [],
				modifiedFiles: normalizedModifiedFiles,
				rawContent: input.rawContent ?? "",
				createdDate,
				...(dueDate && { dueDate }),
				...(parentTaskId && { parentTaskId }),
				...(priority && { priority }),
				...(type && { type }),
				...(project && { project }),
				...(typeof ordinal === "number" && { ordinal }),
				...(milestone && { milestone }),
				...(typeof input.description === "string" && { description: input.description }),
				...(typeof input.implementationPlan === "string" && { implementationPlan: input.implementationPlan }),
				...(typeof input.implementationNotes === "string" && { implementationNotes: input.implementationNotes }),
				...(typeof input.finalSummary === "string" && { finalSummary: input.finalSummary }),
				...(acceptanceCriteriaItems.length > 0 && { acceptanceCriteriaItems }),
				...(definitionOfDoneItems && definitionOfDoneItems.length > 0 && { definitionOfDoneItems }),
			};

			if (!isDraft) assertCompletion(task, task.status, config?.statuses ?? DEFAULT_STATUSES, undefined, input.force);
			const targetPath = await this.fs.getTaskWritePath(task, isDraft);
			const previousIndexEntries = autoCommitEnabled ? await this.git.getIndexEntries(targetPath) : undefined;
			const filePath = await this.writePreparedTask(task, isDraft);
			const createdContent = await readFile(filePath);
			const write: CreatedTaskWrite = {
				filePath,
				createdContent,
				previousIndexEntries,
			};
			return {
				task,
				write,
			};
		});

		try {
			const savedTask = await this.finalizeCreatedTask(task, write.filePath, isDraft, autoCommitEnabled, write);
			return { task: savedTask ?? task, filePath: write.filePath };
		} catch (error) {
			let rollback: CreatedTaskRollbackResult;
			try {
				rollback = await this.rollbackCreatedTask(write);
			} catch (rollbackError) {
				const message = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
				throw new Error(`Task creation failed and cleanup also failed: ${message}`, { cause: error });
			}
			if (!rollback.workingPathRestored || !rollback.indexRestored) {
				if (!rollback.indexRestored) {
					throw new Error(
						`Task creation failed, and Backlog no longer owned the staged entry for ${write.filePath}. The task file and staged Git state were preserved, ${task.id} remains in use, and manual Git review is required before retrying.`,
						{ cause: error },
					);
				}
				throw new Error(
					`Task creation failed, and cleanup could not safely remove the changed file at ${write.filePath}. Your changes were preserved. Review or remove the preserved file before retrying because ${task.id} remains in use.`,
					{ cause: error },
				);
			}
			throw error;
		}
	}

	/**
	 * Resolve `--parent` against the working copy, the same corpus the parent filter and task reads
	 * use, so one ID cannot be an acceptable parent for a child that no task command can then show.
	 */
	private async resolveParentTaskIdForCreate(parentTaskId: string): Promise<string> {
		const parentTask = await this.loadTaskById(parentTaskId, { includeCrossBranch: false });
		if (!parentTask) {
			const config = await this.fs.loadConfig();
			const canonicalParent = canonicalTaskId(parentTaskId, config?.prefixes?.task ?? "task");
			throw new Error(
				`Parent task ${canonicalParent} not found. ${LOCAL_TASK_LOOKUP_HINT} Use an existing task ID with --parent; use --milestone to assign a task to a milestone.`,
			);
		}
		return parentTask.id;
	}

	async createTask(task: Task, autoCommit?: boolean): Promise<string> {
		if (!task.status) {
			const config = await this.fs.loadConfig();
			task.status = config?.defaultStatus || FALLBACK_STATUS;
		}

		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);
		const filepath = await this.writePreparedTask(task, false);
		await this.finalizeCreatedTask(task, filepath, false, autoCommitEnabled);

		return filepath;
	}

	/**
	 * The stored board record a write is about to replace. An archived task throws. An ID the loaded
	 * store cannot settle (it is unknown or ambiguous there, or no store is loaded) is resolved
	 * against the working copy, where a collision throws and null means no record claims the ID.
	 *
	 * Unlike `loadTaskForMutation`, this never initializes or refreshes the store: it runs inside the
	 * task lock and once per task in bulk writes, so it only reads what is already loaded.
	 */
	private async loadStoredTaskForWrite(taskId: string): Promise<Task | null> {
		if (this.contentStore?.isInitialized()) {
			const resolution = this.contentStore.resolveTaskForMutation(taskId);
			if (resolution.status === "archived") throw new TaskArchivedError(resolution.taskId);
			if (resolution.status === "found") return resolution.task;
		}
		return await this.loadWorkingCopyTask(taskId, true);
	}

	/**
	 * Write a task that lives on the board. The check is made against the stored record, not the
	 * object the caller holds, so an archived task cannot be written through this method either.
	 */
	async updateTask(task: Task, autoCommit?: boolean, verifyCheckout?: () => Promise<void>): Promise<string> {
		normalizeAssignee(task);

		// The stored record also tells whether the status changed, for the status callback.
		const originalTask = await this.loadStoredTaskForWrite(task.id);
		const oldStatus = originalTask?.status ?? "";
		const newStatus = task.status ?? "";
		const statusChanged = oldStatus !== newStatus;

		if (hasUpdatedDateRelevantChanges(originalTask, task)) {
			task.updatedDate = formatUtcTimestamp();
		} else if (originalTask?.updatedDate) {
			task.updatedDate = originalTask.updatedDate;
		} else {
			delete task.updatedDate;
		}

		await verifyCheckout?.();
		const filePath = await this.fs.saveTask(task);
		// Keep any in-process ContentStore in sync for immediate UI/search freshness.

		if (await this.shouldAutoCommit(autoCommit)) {
			await this.git.addAndCommitTaskFile(task.id, filePath, "update");
		}

		// Fire status change callback if status changed
		if (statusChanged) {
			await this.executeStatusChangeCallback(task, oldStatus, newStatus);
		}

		return filePath;
	}

	private async applyTaskUpdateInput(
		task: Task,
		input: TaskUpdateInput,
		statusResolver: (status: string) => Promise<string>,
	): Promise<{ task: Task; mutated: boolean }> {
		assertRecordRevision("Task", task, input.expectedRevision);
		assertSectionInputsSafe(input);
		if (
			input.acceptanceCriteria !== undefined ||
			input.removeAcceptanceCriteria?.length ||
			input.checkAcceptanceCriteria?.length ||
			input.uncheckAcceptanceCriteria?.length
		) {
			assertValidChecklistMarks(task.rawContent ?? "", "AC");
		}
		if (
			input.removeDefinitionOfDone?.length ||
			input.checkDefinitionOfDone?.length ||
			input.uncheckDefinitionOfDone?.length
		) {
			assertValidChecklistMarks(task.rawContent ?? "", "DOD");
		}
		let mutated = false;

		const applyStringField = (
			value: string | undefined,
			current: string | undefined,
			assign: (next: string) => void,
		) => {
			if (typeof value === "string") {
				const next = value;
				if ((current ?? "") !== next) {
					assign(next);
					mutated = true;
				}
			}
		};

		if (input.title !== undefined) {
			const trimmed = input.title.trim();
			if (trimmed.length === 0) {
				throw new Error("Title cannot be empty.");
			}
			if (task.title !== trimmed) {
				task.title = trimmed;
				mutated = true;
			}
		}

		applyStringField(input.description, task.description, (next) => {
			task.description = next;
		});

		if (input.dueDate !== undefined) {
			const dueDate = input.dueDate === null ? undefined : normalizeDueDate(input.dueDate, "Due date");
			if (task.dueDate !== dueDate) {
				if (dueDate) task.dueDate = dueDate;
				else delete task.dueDate;
				mutated = true;
			}
		}

		if (input.status !== undefined) {
			const canonicalStatus = await statusResolver(input.status);
			if ((task.status ?? "") !== canonicalStatus) {
				task.status = canonicalStatus;
				mutated = true;
			}
		}

		if (input.priority !== undefined) {
			const normalizedPriority = await this.normalizePriority(String(input.priority));
			if (task.priority !== normalizedPriority) {
				task.priority = normalizedPriority;
				mutated = true;
			}
		}

		if (input.type !== undefined) {
			const normalizedType = await this.normalizeTaskType(String(input.type));
			if (task.type !== normalizedType) {
				task.type = normalizedType;
				mutated = true;
			}
		}

		if (input.project !== undefined) {
			const normalizedProject = input.project === null ? undefined : await this.normalizeProject(input.project);
			if ((task.project ?? undefined) !== normalizedProject) {
				if (normalizedProject === undefined) {
					delete task.project;
				} else {
					task.project = normalizedProject;
				}
				mutated = true;
			}
		}

		if (input.milestone !== undefined) {
			const normalizedMilestone = await this.resolveMilestone(input.milestone, task.milestone);
			if ((task.milestone ?? undefined) !== normalizedMilestone) {
				if (normalizedMilestone === undefined) {
					delete task.milestone;
				} else {
					task.milestone = normalizedMilestone;
				}
				mutated = true;
			}
		}

		if (input.ordinal !== undefined) {
			if (typeof input.ordinal !== "number" || !Number.isFinite(input.ordinal) || input.ordinal < 0) {
				throw new Error("Ordinal must be a non-negative number.");
			}
			if (task.ordinal !== input.ordinal) {
				task.ordinal = input.ordinal;
				mutated = true;
			}
		}

		if (input.assignee !== undefined) {
			const sanitizedAssignee = normalizeStringList(input.assignee) ?? [];
			if (!stringArraysEqual(sanitizedAssignee, task.assignee ?? [])) {
				task.assignee = sanitizedAssignee;
				mutated = true;
			}
		}

		const resolveLabelChanges = (): void => {
			let currentLabels = [...(task.labels ?? [])];
			if (input.labels !== undefined) {
				const sanitizedLabels = normalizeStringList(input.labels) ?? [];
				if (!stringArraysEqual(sanitizedLabels, currentLabels)) {
					task.labels = sanitizedLabels;
					mutated = true;
				}
				currentLabels = sanitizedLabels;
			}

			const labelsToAdd = normalizeStringList(input.addLabels) ?? [];
			if (labelsToAdd.length > 0) {
				const labelSet = new Set(currentLabels.map((label) => label.toLowerCase()));
				for (const label of labelsToAdd) {
					if (!labelSet.has(label.toLowerCase())) {
						currentLabels.push(label);
						labelSet.add(label.toLowerCase());
						mutated = true;
					}
				}
				task.labels = currentLabels;
			}

			const labelsToRemove = normalizeStringList(input.removeLabels) ?? [];
			if (labelsToRemove.length > 0) {
				const removalSet = new Set(labelsToRemove.map((label) => label.toLowerCase()));
				const filtered = currentLabels.filter((label) => !removalSet.has(label.toLowerCase()));
				if (!stringArraysEqual(filtered, currentLabels)) {
					task.labels = filtered;
					mutated = true;
				}
			}
		};

		resolveLabelChanges();

		const resolveDependencies = async (): Promise<void> => {
			if (input.dependencies !== undefined && (input.addDependencies || input.removeDependencies)) {
				throw new Error("Cannot combine --dep or --depends-on with --add-dep or --remove-dep.");
			}
			if (input.addDependencies?.some((id) => input.removeDependencies?.some((other) => taskIdsEqual(id, other)))) {
				throw new Error("Cannot add and remove the same dependency.");
			}
			let currentDependencies = [...(task.dependencies ?? [])];

			if (input.dependencies !== undefined) {
				const normalized = parseDelimitedStringList(input.dependencies) ?? [];
				const { valid, invalid } = await validateDependencies(normalized, this, task);
				if (invalid.length > 0) {
					throw formatMissingDependenciesError(invalid);
				}
				if (!stringArraysEqual(valid, currentDependencies)) {
					currentDependencies = valid;
					mutated = true;
				}
			}

			if (input.addDependencies && input.addDependencies.length > 0) {
				const additions = parseDelimitedStringList(input.addDependencies) ?? [];
				const { valid, invalid } = await validateDependencies(additions, this, task);
				if (invalid.length > 0) {
					throw formatMissingDependenciesError(invalid);
				}

				for (const dep of valid) {
					if (!currentDependencies.some((id) => taskIdsEqual(id, dep))) {
						currentDependencies.push(dep);

						mutated = true;
					}
				}
			}

			if (input.removeDependencies && input.removeDependencies.length > 0) {
				const removals = parseDelimitedStringList(input.removeDependencies) ?? [];
				const filtered = currentDependencies.filter((dep) => !removals.some((removal) => taskIdsEqual(removal, dep)));
				if (!stringArraysEqual(filtered, currentDependencies)) {
					currentDependencies = filtered;
					mutated = true;
				}
			}

			task.dependencies = currentDependencies;
		};

		await resolveDependencies();

		let attachments: Pick<Task, "documentation" | "references" | "decisions"> | undefined;
		if (input.attachmentRevision !== undefined) {
			const preview = await previewAttachments(this, task);
			if (preview.revision !== input.attachmentRevision) throw new RecordChangedError("Task", task.id);
			if (preview.changed) attachments = preview.after;
		} else attachments = await editAttachments(this, task, input);
		if (attachments) {
			Object.assign(task, attachments);
			mutated = true;
		}

		const resolveModifiedFiles = (): void => {
			if (input.modifiedFiles === undefined && !input.addModifiedFiles && !input.removeModifiedFiles) return;
			if (input.modifiedFiles !== undefined && (input.addModifiedFiles || input.removeModifiedFiles)) {
				throw new Error("Cannot combine --modified-file with --add-modified-file or --remove-modified-file.");
			}
			const remove = new Set(normalizeStringList(input.removeModifiedFiles));
			const add = normalizeStringList(input.addModifiedFiles) ?? [];
			if (add.some((path) => remove.has(path))) throw new Error("Cannot add and remove the same modified file.");
			const sanitizedModifiedFiles =
				normalizeStringList(
					input.modifiedFiles ?? [...(task.modifiedFiles ?? []), ...add].filter((path) => !remove.has(path)),
				) ?? [];
			if (!stringArraysEqual(sanitizedModifiedFiles, task.modifiedFiles ?? [])) {
				task.modifiedFiles = sanitizedModifiedFiles;
				mutated = true;
			}
		};

		resolveModifiedFiles();

		const sanitizeAppendInput = (values: string[] | undefined): string[] => {
			if (!values) return [];
			return values.map((value) => String(value).trim()).filter((value) => value.length > 0);
		};

		const appendBlock = (
			existing: string | undefined,
			additions: string[] | undefined,
		): { value?: string; changed: boolean } => {
			const sanitizedAdditions = (additions ?? [])
				.map((value) => String(value).trim())
				.filter((value) => value.length > 0);
			if (sanitizedAdditions.length === 0) {
				return { value: existing, changed: false };
			}
			const current = (existing ?? "").trim();
			const additionBlock = sanitizedAdditions.join("\n\n");
			if (current.length === 0) {
				return { value: additionBlock, changed: true };
			}
			return { value: `${current}\n\n${additionBlock}`, changed: true };
		};

		const containsCommentMarker = (inputValue: string): boolean => /<!--\s*COMMENTS?:/i.test(inputValue);
		const containsCommentDelimiter = (inputValue: string): boolean =>
			/^\s*---\s*$/m.test(inputValue.replace(/\r\n/g, "\n"));

		const sanitizeCommentInput = (value: TaskCommentInput | string): TaskCommentInput | undefined => {
			const rawBody = typeof value === "string" ? value : value.body;
			const body = String(rawBody ?? "")
				.replace(/\r\n/g, "\n")
				.trim();
			if (body.length === 0) return undefined;
			if (containsCommentMarker(body)) {
				throw new Error("Comment body cannot contain Backlog comment markers.");
			}
			if (containsCommentDelimiter(body)) {
				throw new Error("Comment body cannot contain standalone '---' delimiter lines.");
			}
			const author =
				typeof value === "string"
					? undefined
					: String(value.author ?? "")
							.replace(/\s+/g, " ")
							.trim();
			const createdDate = typeof value === "string" ? undefined : String(value.createdDate ?? "").trim();
			if (author && containsCommentMarker(author)) {
				throw new Error("Comment author cannot contain Backlog comment markers.");
			}
			if (author && containsCommentDelimiter(author)) {
				throw new Error("Comment author cannot contain standalone '---' delimiter lines.");
			}
			if (createdDate && containsCommentMarker(createdDate)) {
				throw new Error("Comment created date cannot contain Backlog comment markers.");
			}
			if (createdDate && containsCommentDelimiter(createdDate)) {
				throw new Error("Comment created date cannot contain standalone '---' delimiter lines.");
			}
			return {
				body,
				...(author && { author }),
				...(createdDate && { createdDate }),
			};
		};

		if (input.clearImplementationPlan) {
			if (task.implementationPlan !== undefined) {
				task.implementationPlan = "";
				mutated = true;
			}
		}

		applyStringField(input.implementationPlan, task.implementationPlan, (next) => {
			task.implementationPlan = next;
		});

		const planAppends = sanitizeAppendInput(input.appendImplementationPlan);
		if (planAppends.length > 0) {
			const { value, changed } = appendBlock(task.implementationPlan, planAppends);
			if (changed) {
				task.implementationPlan = value;
				mutated = true;
			}
		}

		if (input.clearImplementationNotes) {
			if (task.implementationNotes !== undefined) {
				task.implementationNotes = "";
				mutated = true;
			}
		}

		applyStringField(input.implementationNotes, task.implementationNotes, (next) => {
			task.implementationNotes = next;
		});

		const notesAppends = sanitizeAppendInput(input.appendImplementationNotes);
		if (notesAppends.length > 0) {
			const { value, changed } = appendBlock(task.implementationNotes, notesAppends);
			if (changed) {
				task.implementationNotes = value;
				mutated = true;
			}
		}

		if (input.askQuestion !== undefined || input.answerQuestion !== undefined) {
			if (input.askQuestion !== undefined && input.answerQuestion !== undefined) {
				throw new Error("Ask or answer one question at a time.");
			}
			const entry = input.askQuestion ?? input.answerQuestion;
			const body = typeof entry?.body === "string" ? entry.body.replace(/\r\n?/g, "\n").trim() : "";
			if (!body) throw new Error("A task question or answer cannot be empty.");
			if (entry?.author !== undefined && typeof entry.author !== "string") throw new Error("The author must be text.");
			const author = entry?.author?.replace(/\s+/g, " ").trim();
			// The question timestamp is part of a decision's source identity. A
			// released task ID and Q1 can both be reused within the same minute.
			const message = { body, createdDate: new Date().toISOString(), ...(author && { author }) };
			const questions = task.questions ?? [];
			if (input.answerQuestion !== undefined) {
				const { index } = input.answerQuestion;
				if (!Number.isSafeInteger(index) || index < 1) throw new Error("Question number must be a positive integer.");
				const question = questions.find((q) => q.index === index);
				if (!question) throw new Error(`Question Q${index} not found on ${task.id}.`);
				if (question.answer) throw new Error(`Question Q${index} already has an answer.`);
				task.questions = questions.map((q) => (q === question ? { ...q, answer: message } : q));
			} else {
				const index = questions.reduce((highest, q) => Math.max(highest, q.index), 0) + 1;
				if (!Number.isSafeInteger(index)) throw new Error("No question number is available on this task.");
				task.questions = [...questions, { index, ...message }];
			}
			mutated = true;
		}

		if (input.appendComments && input.appendComments.length > 0) {
			const currentComments = Array.isArray(task.comments) ? task.comments.map((comment) => ({ ...comment })) : [];
			let nextIndex = currentComments.length > 0 ? Math.max(...currentComments.map((comment) => comment.index)) + 1 : 1;
			const createdDate = formatUtcTimestamp();
			for (const value of input.appendComments) {
				const sanitized = sanitizeCommentInput(value);
				if (!sanitized) continue;
				currentComments.push({
					index: nextIndex++,
					body: sanitized.body,
					createdDate: sanitized.createdDate ?? createdDate,
					...(sanitized.author && { author: sanitized.author }),
				});
				mutated = true;
			}
			if (mutated) {
				task.comments = currentComments;
			}
		}

		if (input.clearFinalSummary) {
			if (task.finalSummary !== undefined) {
				task.finalSummary = "";
				mutated = true;
			}
		}

		applyStringField(input.finalSummary, task.finalSummary, (next) => {
			task.finalSummary = next;
		});

		const finalSummaryAppends = sanitizeAppendInput(input.appendFinalSummary);
		if (finalSummaryAppends.length > 0) {
			const { value, changed } = appendBlock(task.finalSummary, finalSummaryAppends);
			if (changed) {
				task.finalSummary = value;
				mutated = true;
			}
		}

		let acceptanceCriteria = Array.isArray(task.acceptanceCriteriaItems)
			? task.acceptanceCriteriaItems.map((criterion) => ({ ...criterion }))
			: [];

		const rebuildIndices = () => {
			acceptanceCriteria = acceptanceCriteria.map((criterion, index) => ({
				...criterion,
				index: index + 1,
			}));
		};

		if (input.acceptanceCriteria !== undefined) {
			const unmatchedCriteria = [...acceptanceCriteria];
			const sanitized = input.acceptanceCriteria
				.map((criterion) => ({
					text: normalizeAcceptanceCriterionText(String(criterion.text ?? "")),
					checked: criterion.checked,
				}))
				.filter((criterion) => criterion.text.length > 0)
				.map((criterion, index) => {
					const matchIndex = unmatchedCriteria.findIndex((previous) => previous.text.trim() === criterion.text);
					const previous = matchIndex < 0 ? undefined : unmatchedCriteria.splice(matchIndex, 1)[0];
					return {
						index: index + 1,
						text: criterion.text,
						checked: typeof criterion.checked === "boolean" ? criterion.checked : (previous?.checked ?? false),
					};
				});
			acceptanceCriteria = sanitized;
			mutated = true;
		}

		if (input.addAcceptanceCriteria && input.addAcceptanceCriteria.length > 0) {
			const additions = input.addAcceptanceCriteria
				.map((criterion) =>
					normalizeAcceptanceCriterionText(typeof criterion === "string" ? criterion : String(criterion.text ?? "")),
				)
				.filter((text) => text.length > 0);
			let index =
				acceptanceCriteria.length > 0 ? Math.max(...acceptanceCriteria.map((criterion) => criterion.index)) + 1 : 1;
			for (const text of additions) {
				acceptanceCriteria.push({ index: index++, text, checked: false });
				mutated = true;
			}
		}

		if (input.removeAcceptanceCriteria && input.removeAcceptanceCriteria.length > 0) {
			const removalSet = new Set(input.removeAcceptanceCriteria);
			const beforeLength = acceptanceCriteria.length;
			acceptanceCriteria = acceptanceCriteria.filter((criterion) => !removalSet.has(criterion.index));
			if (acceptanceCriteria.length === beforeLength) {
				throw new Error(
					`Acceptance criterion ${Array.from(removalSet)
						.map((index) => `#${index}`)
						.join(", ")} not found. ${formatAvailableIndexHint(
						acceptanceCriteria,
						"No acceptance criteria are defined.",
					)}`,
				);
			}
			mutated = true;
			rebuildIndices();
		}

		const toggleCriteria = (indices: number[] | undefined, checked: boolean) => {
			if (!indices || indices.length === 0) return;
			const missing: number[] = [];
			for (const index of indices) {
				const criterion = acceptanceCriteria.find((item) => item.index === index);
				if (!criterion) {
					missing.push(index);
					continue;
				}
				if (criterion.checked !== checked) {
					criterion.checked = checked;
					mutated = true;
				}
			}
			if (missing.length > 0) {
				const label = missing.map((index) => `#${index}`).join(", ");
				throw new Error(
					`Acceptance criterion ${label} not found. ${formatAvailableIndexHint(
						acceptanceCriteria,
						"No acceptance criteria are defined.",
					)}`,
				);
			}
		};

		toggleCriteria(input.checkAcceptanceCriteria, true);
		toggleCriteria(input.uncheckAcceptanceCriteria, false);

		task.acceptanceCriteriaItems = acceptanceCriteria;

		let definitionOfDone = Array.isArray(task.definitionOfDoneItems)
			? task.definitionOfDoneItems.map((criterion) => ({ ...criterion }))
			: [];

		const rebuildDefinitionIndices = () => {
			definitionOfDone = definitionOfDone.map((criterion, index) => ({
				...criterion,
				index: index + 1,
			}));
		};

		if (input.addDefinitionOfDone && input.addDefinitionOfDone.length > 0) {
			const additions = input.addDefinitionOfDone
				.map((criterion) =>
					normalizeChecklistText(
						typeof criterion === "string" ? criterion : String(criterion.text ?? ""),
						"Definition of Done items",
					),
				)
				.filter((text) => text.length > 0);
			let index =
				definitionOfDone.length > 0 ? Math.max(...definitionOfDone.map((criterion) => criterion.index)) + 1 : 1;
			for (const text of additions) {
				definitionOfDone.push({ index: index++, text, checked: false });
				mutated = true;
			}
		}

		const toggleDefinitionItems = (indices: number[] | undefined, checked: boolean) => {
			if (!indices || indices.length === 0) return;
			const missing: number[] = [];
			for (const index of indices) {
				const criterion = definitionOfDone.find((item) => item.index === index);
				if (!criterion) {
					missing.push(index);
					continue;
				}
				if (criterion.checked !== checked) {
					criterion.checked = checked;
					mutated = true;
				}
			}
			if (missing.length > 0) {
				const label = missing.map((index) => `#${index}`).join(", ");
				throw new Error(
					`Definition of Done item ${label} not found. ${formatAvailableIndexHint(
						definitionOfDone,
						"No Definition of Done items are defined.",
					)}`,
				);
			}
		};

		toggleDefinitionItems(input.checkDefinitionOfDone, true);
		toggleDefinitionItems(input.uncheckDefinitionOfDone, false);

		if (input.removeDefinitionOfDone && input.removeDefinitionOfDone.length > 0) {
			const removalSet = new Set(input.removeDefinitionOfDone);
			const beforeLength = definitionOfDone.length;
			definitionOfDone = definitionOfDone.filter((criterion) => !removalSet.has(criterion.index));
			if (definitionOfDone.length === beforeLength) {
				throw new Error(
					`Definition of Done item ${Array.from(removalSet)
						.map((index) => `#${index}`)
						.join(", ")} not found. ${formatAvailableIndexHint(
						definitionOfDone,
						"No Definition of Done items are defined.",
					)}`,
				);
			}
			mutated = true;
			rebuildDefinitionIndices();
		}

		task.definitionOfDoneItems = definitionOfDone;

		return { task, mutated };
	}

	/** Validate shared CLI edits against each task before the first write. The actual edits still recheck under lock. */
	async preflightBatchCompletion(tasks: Task[], input: TaskUpdateInput, statuses: readonly string[]): Promise<void> {
		const status = input.status;
		if (!status || !isTerminalStatus(status, statuses)) return;
		for (const task of tasks) {
			await this.applyTaskUpdateInput(structuredClone(task), input, async () => status);
		}
		assertBatchCompletion(tasks, status, statuses, input.force);
	}

	async updateTaskFromInput(
		taskId: string,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		readOptions: TaskReadOptions = {},
	): Promise<Task> {
		const options = { ...readOptions, verifyCheckout: readOptions.verifyCheckout ?? (await this.fs.checkoutGuard()) };
		const task = await this.loadTaskForMutation(taskId, options);
		if (!task) {
			throw new Error(`Task not found: ${taskId}`);
		}

		const requestedStatus = input.status?.trim().toLowerCase();
		if (requestedStatus === "draft") {
			// demoteTaskWithUpdates takes the task lock itself, so it must not be nested here.
			return (await this.demoteTaskWithUpdates(task, input, autoCommit, options)).task;
		}

		// Fail fast when another process is mid-edit, and re-read inside the lock so the whole
		// read-modify-write is protected. Locking only the write would still lose an update
		// whenever one writer releases before the next acquires: the second would then apply
		// its changes to a snapshot taken before the first wrote.
		return await this.fs.withTaskLock(task, async () => {
			const current = await this.loadTaskForMutation(taskId, options);
			if (!current) {
				throw new Error(`Task not found: ${taskId}`);
			}

			const previousStatus = current.status;
			const { mutated } = await this.applyTaskUpdateInput(current, input, async (status) =>
				this.requireCanonicalStatus(status),
			);

			if (!mutated) {
				return current;
			}

			if (current.status !== previousStatus)
				assertCompletion(
					current,
					current.status,
					(await this.fs.loadConfig())?.statuses ?? DEFAULT_STATUSES,
					previousStatus,
					input.force,
				);
			await this.updateTask(current, autoCommit, options.verifyCheckout);
			return current;
		});
	}

	async updateDraft(task: Task, autoCommit?: boolean): Promise<string> {
		// Drafts always keep status Draft
		task.status = "Draft";
		normalizeAssignee(task);
		task.updatedDate = formatUtcTimestamp();

		const previousPath = task.filePath;
		const filepath = await this.fs.saveDraft(task);

		if (await this.shouldAutoCommit(autoCommit)) {
			if (previousPath && previousPath !== filepath) {
				// A title rename moved the file: stage the deletion of the old path together with
				// the addition of the new one, mirroring how task moves stage their renames.
				const repoRoot = await this.git.stageFileMove(previousPath, filepath);
				await this.git.commitFiles(`Update draft ${task.id}`, [previousPath, filepath], repoRoot ?? undefined);
			} else {
				await this.git.addFile(filepath);
				await this.git.commitTaskChange(task.id, `Update draft ${task.id}`, filepath);
			}
		}

		return filepath;
	}

	async updateDraftFromInput(
		reference: DraftFileReference,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		verifyCheckout?: () => Promise<void>,
	): Promise<Task> {
		const guard = verifyCheckout ?? (await this.fs.checkoutGuard());
		// Same discipline as task edits: acquire the namespaced per-file lock before the
		// read-modify-write and re-read inside it, so a concurrent editor fails fast instead of
		// losing its update. The reference's own file is the only thing touched; no id is ever
		// re-resolved to a different path.
		return await this.fs.withDraftLock(reference, async () => {
			const current = await this.fs.draftReferenceFromPath(reference.filePath);
			// Bind the mutated record to the selected file's own identity: a padded filename whose
			// frontmatter carries an unpadded id must keep converging onto that one file instead of
			// minting a second spelling of the same numeric id.
			current.task.id = reference.canonicalId;

			const { mutated } = await this.applyTaskUpdateInput(current.task, input, async (status) => {
				if (status.trim().toLowerCase() !== "draft") {
					throw new Error("Drafts must use status Draft.");
				}
				return "Draft";
			});

			if (!mutated) {
				return current.task;
			}

			await guard();
			const savedPath = await this.updateDraft(current.task, autoCommit);
			const refreshed = await this.fs.draftReferenceFromPath(savedPath);
			return refreshed.task;
		});
	}

	async editTaskOrDraft(
		taskId: string,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		readOptions: TaskReadOptions = {},
	): Promise<TaskEditResult> {
		const options = { ...readOptions, verifyCheckout: readOptions.verifyCheckout ?? (await this.fs.checkoutGuard()) };
		const resolvedDraft = await this.fs.resolveDraftReference(taskId);
		if (resolvedDraft) {
			if (options.expectedImpact !== undefined) throw new Error("Expected a task to demote, but found a draft.");
			const requestedStatus = input.status?.trim();
			const wantsDraft = requestedStatus?.toLowerCase() === "draft";
			if (requestedStatus && !wantsDraft) {
				return {
					task: await this.promoteDraftWithUpdates(resolvedDraft, input, autoCommit, options.verifyCheckout),
					oldId: resolvedDraft.canonicalId,
					cleanedTaskIds: [],
				};
			}
			return {
				task: await this.updateDraftFromInput(resolvedDraft, input, autoCommit, options.verifyCheckout),
				cleanedTaskIds: [],
			};
		}

		if (input.status?.trim().toLowerCase() === "draft") {
			const task = await this.loadTaskForMutation(taskId, options);
			if (!task) throw new Error(`Task not found: ${taskId}`);
			return await this.demoteTaskWithUpdates(task, input, autoCommit, options);
		}

		return { task: await this.updateTaskFromInput(taskId, input, autoCommit, options), cleanedTaskIds: [] };
	}

	/** A failed source removal must not leave the destination available for an accidental second promotion. */
	private async finishRecordMove(source: string, destination: string) {
		try {
			await unlink(source);
		} catch (error) {
			try {
				await unlink(destination);
			} catch {
				throw new Error(`Move incomplete. Inspect both ${source} and ${destination} before retrying.`, {
					cause: error,
				});
			}
			throw error;
		}
	}

	private async promoteDraftWithUpdates(
		reference: DraftFileReference,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		verifyCheckout?: () => Promise<void>,
	): Promise<Task> {
		const targetStatus = input.status?.trim();
		if (!targetStatus || targetStatus.toLowerCase() === "draft") {
			throw new Error("Promoting a draft requires a non-draft status.");
		}

		const status = await this.requireCanonicalStatus(targetStatus);
		const promoted = await this.promoteLockedDraft(reference, {
			input,
			status,
			autoCommit,
			verifyCheckout,
			force: input.force,
		});
		if (!promoted) throw new RecordRefusedError("Draft no longer exists.");
		return promoted;
	}

	// Demotion is a read-modify-write of the task file too, reached from both updateTaskFromInput
	// and editTaskOrDraft. The shared cleanup takes task, draft and allocator locks for the whole
	// mutation, so neither caller may take another lock around it.
	private async demoteTaskWithUpdates(
		task: Task,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		options: TaskReadOptions = {},
	): Promise<TaskEditResult> {
		// Editing a task into the Draft status vacates its ID just as `task demote` does, so it
		// runs the same cleanup rather than leaving dependents pointing at the freed ID.
		return await this.withVacatedIdCleanup(task, task.id, async (cleanup) => {
			const current = await this.loadTaskForMutation(task.id, options);
			if (!current) {
				throw new Error(`Task not found: ${task.id}`);
			}
			await this.verifyRemoval(task.id, "demote", cleanup, options.expectedImpact);
			const { mutated } = await this.applyTaskUpdateInput(current, { ...input, status: undefined }, async (status) => {
				if (status.trim().toLowerCase() === "draft") {
					return "Draft";
				}
				return this.requireCanonicalStatus(status);
			});

			// The record keeps its own links under the new draft identity, so a link naming the task
			// ID it is vacating would rebind to whatever task is allocated that ID next.
			const vacating = withoutVacatedTaskLinks(current, current.id) ?? current;

			// withVacatedIdCleanup already holds the allocator while assigning the draft identity.
			const newDraftId = await this.generateNextId(EntityType.Draft);
			// Mirrors promotion: the allocated draft ID can be named by a stored dangling
			// reference, so the demoted record must not materialize a cycle through it.
			await validateDependencies(vacating.dependencies ?? [], this, { ...vacating, id: newDraftId });
			const taskPath = current.filePath;

			const demotedDraft: Task = {
				...vacating,
				id: newDraftId,
				status: "Draft",
				// The path must be cleared so the save writes a new file. Left set, the save would take
				// over the source file, and removing the source afterwards would delete the only copy.
				filePath: undefined,
				...(mutated || current.status !== "Draft" ? { updatedDate: formatUtcTimestamp() } : {}),
			};

			normalizeAssignee(demotedDraft);
			await options.verifyCheckout?.();
			const savedPath = await this.fs.saveDraft(
				demotedDraft,
				current.filePath ? await Bun.file(current.filePath).text() : undefined,
			);

			if (taskPath) {
				await this.finishRecordMove(taskPath, savedPath);
			}

			// The draft is written and the task file is gone, so anything failing from here reports
			// the demotion as done, the way the dedicated demote command does.
			let cleanedTaskIds: string[] = [];
			let cleanedPaths: string[] = [];
			try {
				const written = await this.writeVacatedIdCleanup(cleanup);
				cleanedTaskIds = written.cleanedTaskIds;
				cleanedPaths = written.filePaths;
			} catch (error) {
				throw markRecordAlreadyMoved(error, "demotionState", "cleanup", `Moved ${current.id} to ${demotedDraft.id}`);
			}

			try {
				if (await this.shouldAutoCommit(autoCommit)) {
					const previousPaths = current.filePath ? [current.filePath] : [];
					await this.commitWrittenFile(
						`backlog: Demote task ${normalizeTaskId(current.id)}`,
						previousPaths,
						savedPath,
						cleanedPaths,
					);
				}
			} catch (error) {
				throw markRecordAlreadyMoved(
					error,
					"demotionState",
					"commit",
					`Moved ${current.id} to ${demotedDraft.id}`,
					cleanedTaskIds,
				);
			}

			return {
				oldId: task.id,
				task: (await this.fs.loadDraft(demotedDraft.id)) ?? { ...demotedDraft, filePath: savedPath },
				cleanedTaskIds,
			};
		});
	}

	/**
	 * Execute the onStatusChange callback if configured.
	 * Per-task callback takes precedence over global config.
	 * Failures are logged but don't block the status change.
	 */
	private async executeStatusChangeCallback(task: Task, oldStatus: string, newStatus: string): Promise<void> {
		const config = await this.fs.loadConfig();

		// Per-task callback takes precedence over global config
		const callbackCommand = task.onStatusChange ?? config?.onStatusChange;
		if (!callbackCommand) {
			return;
		}

		try {
			const result = await executeStatusCallback({
				command: callbackCommand,
				taskId: task.id,
				oldStatus,
				newStatus,
				taskTitle: task.title,
				cwd: this.fs.rootDir,
			});

			if (!result.success) {
				console.error(`Status change callback failed for ${task.id}: ${result.error ?? "Unknown error"}`);
				if (result.output) {
					console.error(`Callback output: ${result.output}`);
				}
			} else if (process.env.DEBUG && result.output) {
				console.log(`Status change callback output for ${task.id}: ${result.output}`);
			}
		} catch (error) {
			console.error(`Failed to execute status change callback for ${task.id}:`, error);
		}
	}

	async editTask(
		taskId: string,
		input: TaskUpdateInput,
		autoCommit?: boolean,
		options: TaskReadOptions = {},
	): Promise<Task> {
		return await this.updateTaskFromInput(taskId, input, autoCommit, options);
	}

	private async writeTasksBulk(tasks: Task[], verifyCheckout?: () => Promise<void>): Promise<string[]> {
		const filePaths: string[] = [];
		const updateAll = async () => {
			for (const task of tasks) {
				const filePath = await this.updateTask(task, false, verifyCheckout);
				filePaths.push(filePath);
				// Keep an in-process ContentStore serving what was just written: without this the
				// server, MCP and TUI keep reading the pre-write copy until a watcher refresh lands.
				this.contentStore?.upsertTask({ ...task, filePath });
			}
		};
		if (this.contentStore) await this.contentStore.batchTaskUpdates(updateAll);
		else await updateAll();
		return filePaths;
	}

	async updateTasksBulk(
		tasks: Task[],
		commitMessage?: string,
		autoCommit?: boolean,
		verifyCheckout?: () => Promise<void>,
	): Promise<void> {
		const guard = verifyCheckout ?? (await this.fs.checkoutGuard());
		const filePaths = await this.fs.withTaskLocks(tasks, () => this.writeTasksBulk(tasks, guard));

		// Commit all changes at once if auto-commit is enabled
		if (await this.shouldAutoCommit(autoCommit)) {
			if (filePaths.length > 0) {
				await this.git.addFiles(filePaths);
				await this.git.commitFiles(commitMessage || `Update ${tasks.length} tasks`, filePaths);
			}
		}
	}

	/**
	 * Resolve the task ids of a board move against a freshly refreshed content store.
	 *
	 * Ids are trimmed and de-duplicated by normalized identity while keeping the caller's spelling so
	 * messages echo what was asked for. An identity that matches more than one file fails closed with
	 * the ambiguity error instead of picking a winner. An id the store does not know comes back as
	 * `task: null` with no error, because a gap means different things to different callers.
	 *
	 * The failure semantics stay with the callers on purpose: {@link reorderTask} raises the first
	 * problem and writes all or nothing, while {@link moveTasksToStatus} reports problems per task and
	 * moves the tasks that did resolve.
	 */
	private async resolveTasksForBoardMove(taskIds: readonly string[]): Promise<{
		store: ContentStore;
		resolutions: Array<{ taskId: string; task: Task | null; ambiguity: AmbiguousTaskIdError | null }>;
	}> {
		const requestedIds: string[] = [];
		const seen = new Set<string>();
		for (const rawId of taskIds) {
			const trimmed = String(rawId || "").trim();
			if (!trimmed) continue;
			// Canonical identity collapses cosmetic spellings such as leading zeros, so TASK-1 and
			// TASK-01 cannot both survive and write the same task twice.
			const key = canonicalTaskId(trimmed);
			if (seen.has(key)) continue;
			seen.add(key);
			requestedIds.push(trimmed);
		}

		const store = await this.getContentStore();
		await store.refreshTasks();

		const resolutions = requestedIds.map((taskId) => {
			const resolution = store.resolveTaskForMutation(normalizeTaskId(taskId));
			if (resolution.status === "ambiguous") {
				return { taskId, task: null, ambiguity: new AmbiguousTaskIdError(taskId, resolution.candidates) };
			}
			return { taskId, task: resolution.status === "found" ? resolution.task : null, ambiguity: null };
		});

		return { store, resolutions };
	}

	async reorderTask(params: {
		taskId: string;
		targetStatus: string;
		orderedTaskIds: string[];
		force?: boolean;
		targetMilestone?: string | null;
		commitMessage?: string;
		autoCommit?: boolean;
		defaultStep?: number;
	}): Promise<{ updatedTask: Task; changedTasks: Task[] }> {
		const taskId = normalizeTaskId(String(params.taskId || "").trim());
		const verifyCheckout = await this.fs.checkoutGuard();
		const targetStatus = String(params.targetStatus || "").trim();
		const orderedTaskIds = params.orderedTaskIds.map((id) => normalizeTaskId(String(id || "").trim())).filter(Boolean);
		const defaultStep = params.defaultStep ?? DEFAULT_ORDINAL_STEP;

		if (!taskId) throw new Error("taskId is required");
		if (!targetStatus) throw new Error("targetStatus is required");
		if (orderedTaskIds.length === 0) throw new Error("orderedTaskIds must include at least one task");
		if (!orderedTaskIds.includes(taskId)) {
			throw new Error("orderedTaskIds must include the task being moved");
		}

		// A repeated id means the caller sent a corrupt ordering, so reject it rather than let the
		// shared resolver quietly drop it and reorder the column into an order nobody asked for.
		const seen = new Set<string>();
		for (const id of orderedTaskIds) {
			if (seen.has(id)) {
				throw new Error(`Duplicate task id ${id} in orderedTaskIds`);
			}
			seen.add(id);
		}

		const { resolutions } = await this.resolveTasksForBoardMove(orderedTaskIds);
		for (const resolution of resolutions) {
			if (resolution.ambiguity) throw resolution.ambiguity;
		}

		// Tasks that couldn't be loaded (may have been moved/deleted) drop out of the ordering
		const validTasks = resolutions.map((resolution) => resolution.task).filter((t): t is Task => t !== null);

		// Verify the moved task itself exists
		const movedTask = validTasks.find((t) => t.id === taskId);
		if (!movedTask) {
			throw new Error(`Task ${taskId} not found while reordering`);
		}

		// Reject reordering tasks from other branches - they can only be modified in their source branch
		const crossBranchReason = crossBranchMoveReason(movedTask, "reordered");
		if (crossBranchReason) {
			throw new Error(crossBranchReason);
		}

		assertCompletion(
			movedTask,
			targetStatus,
			(await this.fs.loadConfig())?.statuses ?? DEFAULT_STATUSES,
			movedTask.status,
			params.force,
		);
		const hasTargetMilestone = params.targetMilestone !== undefined;
		const normalizedTargetMilestone = await this.resolveMilestone(params.targetMilestone, movedTask.milestone);

		// Calculate target index within the valid tasks list
		const validOrderedIds = orderedTaskIds.filter((id) => validTasks.some((t) => t.id === id));
		const targetIndex = validOrderedIds.indexOf(taskId);

		if (targetIndex === -1) {
			throw new Error("Implementation error: Task found in validTasks but index missing");
		}

		const previousTask = targetIndex > 0 ? validTasks[targetIndex - 1] : null;
		const nextTask = targetIndex < validTasks.length - 1 ? validTasks[targetIndex + 1] : null;

		const { ordinal: newOrdinal, requiresRebalance } = calculateNewOrdinal({
			previous: previousTask,
			next: nextTask,
			defaultStep,
		});

		const updatedMoved: Task = {
			...movedTask,
			status: targetStatus,
			...(hasTargetMilestone ? { milestone: normalizedTargetMilestone } : {}),
			ordinal: newOrdinal,
		};

		const tasksInOrder: Task[] = validTasks.map((task, index) => (index === targetIndex ? updatedMoved : task));
		const resolutionUpdates = resolveOrdinalConflicts(tasksInOrder, {
			defaultStep,
			startOrdinal: defaultStep,
			forceSequential: requiresRebalance,
		});

		const updatesMap = new Map<string, Task>();
		for (const update of resolutionUpdates) {
			updatesMap.set(update.id, update);
		}
		if (!updatesMap.has(updatedMoved.id)) {
			updatesMap.set(updatedMoved.id, updatedMoved);
		}

		const originalMap = new Map(validTasks.map((task) => [task.id, task]));
		const changedTasks = Array.from(updatesMap.values()).filter((task) => {
			const original = originalMap.get(task.id);
			if (!original) return true;
			return (
				(original.ordinal ?? null) !== (task.ordinal ?? null) ||
				(original.status ?? "") !== (task.status ?? "") ||
				(original.milestone ?? "") !== (task.milestone ?? "")
			);
		});

		if (changedTasks.length > 0) {
			await this.updateTasksBulk(
				changedTasks,
				params.commitMessage ?? `Reorder tasks in ${targetStatus}`,
				params.autoCommit,
				verifyCheckout,
			);
		}

		const updatedTask = updatesMap.get(taskId) ?? updatedMoved;
		return { updatedTask, changedTasks };
	}

	/**
	 * Move a set of tasks into a status column, reporting problems per task instead of aborting the
	 * batch. Without `orderedTaskIds` the moved tasks append to the end of the column. With it, the
	 * caller names the column's final order and the moved tasks land exactly there, seeded with
	 * block ordinals the way {@link reorderTask} places a single task.
	 */
	async moveTasksToStatus(params: {
		taskIds: string[];
		targetStatus: string;
		orderedTaskIds?: string[];
		force?: boolean;
		targetMilestone?: string | null;
		commitMessage?: string;
		autoCommit?: boolean;
		defaultStep?: number;
	}): Promise<{ movedTasks: Task[]; changedTasks: Task[]; failures: Array<{ taskId: string; reason: string }> }> {
		const verifyCheckout = await this.fs.checkoutGuard();
		const targetStatus = String(params.targetStatus || "").trim();
		if (!targetStatus) throw new Error("targetStatus is required");
		const defaultStep = params.defaultStep ?? DEFAULT_ORDINAL_STEP;

		const { store, resolutions } = await this.resolveTasksForBoardMove(params.taskIds);
		if (resolutions.length === 0) throw new Error("taskIds must include at least one task");

		const failures: Array<{ taskId: string; reason: string }> = [];
		const tasksToMove: Task[] = [];
		for (const { taskId, task, ambiguity } of resolutions) {
			if (ambiguity) {
				failures.push({ taskId, reason: ambiguity.message });
				continue;
			}
			if (!task) {
				failures.push({ taskId, reason: `Task ${taskId} not found.` });
				continue;
			}
			const crossBranchReason = crossBranchMoveReason(task, "moved");
			if (crossBranchReason) {
				failures.push({ taskId, reason: crossBranchReason });
				continue;
			}
			tasksToMove.push(task);
		}

		if (tasksToMove.length === 0) {
			return { movedTasks: [], changedTasks: [], failures };
		}

		const statuses = (await this.fs.loadConfig())?.statuses ?? DEFAULT_STATUSES;
		if (failures.length && isTerminalStatus(targetStatus, statuses))
			return { movedTasks: [], changedTasks: [], failures };
		assertBatchCompletion(tasksToMove, targetStatus, statuses, params.force);
		// A drop into a milestone lane means the lane as much as the column, so the batch carries the
		// same milestone semantics as a single-task reorder: the field is only touched when the caller
		// names a lane, and the board's no-milestone lane clears it.
		const hasTargetMilestone = params.targetMilestone !== undefined;
		const [active, archived] = hasTargetMilestone
			? await Promise.all([this.fs.listMilestones(), this.fs.listArchivedMilestones()])
			: [[], []];
		const target = params.targetMilestone?.trim();
		const normalizedTargetMilestone =
			target && !tasksToMove.every((task) => task.milestone === target)
				? resolveMilestoneInputForStorage(target, [...active, ...archived])
				: target || undefined;

		const movedIds = new Set(tasksToMove.map((task) => task.id));
		const applyMove = (task: Task): Task => ({
			...task,
			status: targetStatus,
			...(hasTargetMilestone ? { milestone: normalizedTargetMilestone } : {}),
		});

		let movedTasks: Task[];
		let changedTasks: Task[];

		if (params.orderedTaskIds) {
			// The caller names the target column's final order, so the moved tasks land exactly where
			// the board previewed them instead of appending to the end.
			const seenOrdered = new Set<string>();
			for (const id of params.orderedTaskIds) {
				const key = canonicalTaskId(id);
				if (seenOrdered.has(key)) throw new Error(`Duplicate task ID in orderedTaskIds: ${id}`);
				seenOrdered.add(key);
			}
			for (const task of tasksToMove) {
				if (!seenOrdered.has(canonicalTaskId(task.id))) {
					throw new Error("orderedTaskIds must include every task being moved");
				}
			}

			const movedByKey = new Map(tasksToMove.map((task) => [canonicalTaskId(task.id), task]));
			// A task that failed to resolve is not moving, so it keeps its place and stays out of the
			// target column's ordering.
			const failedKeys = new Set(failures.map((failure) => canonicalTaskId(failure.taskId)));
			const rows: Array<{ task: Task; moved: boolean }> = [];
			for (const id of params.orderedTaskIds) {
				const key = canonicalTaskId(id);
				if (failedKeys.has(key)) continue;
				const movedTask = movedByKey.get(key);
				if (movedTask) {
					rows.push({ task: movedTask, moved: true });
					continue;
				}
				const resolution = store.resolveTaskForMutation(key);
				if (resolution.status === "ambiguous") throw new AmbiguousTaskIdError(id, resolution.candidates);
				// Tasks that couldn't be loaded (may have been moved/deleted) drop out of the ordering
				if (resolution.status === "found") rows.push({ task: resolution.task, moved: false });
			}

			// Seed each run of moved tasks with block ordinals between its unmoved neighbors, exactly
			// as a single-task reorder seeds its midpoint, then let conflict resolution settle the rest.
			let requiresRebalance = false;
			const tasksInOrder: Task[] = [];
			for (let index = 0; index < rows.length; ) {
				const row = rows[index];
				if (!row) break;
				if (!row.moved) {
					tasksInOrder.push(row.task);
					index += 1;
					continue;
				}
				let runEnd = index;
				while (runEnd < rows.length && rows[runEnd]?.moved) runEnd += 1;
				const block = calculateBlockOrdinals({
					previous: index > 0 ? (rows[index - 1]?.task ?? null) : null,
					next: rows[runEnd]?.task ?? null,
					count: runEnd - index,
					defaultStep,
				});
				requiresRebalance = requiresRebalance || block.requiresRebalance;
				for (let offset = index; offset < runEnd; offset += 1) {
					const movedRow = rows[offset];
					if (!movedRow) continue;
					tasksInOrder.push({ ...applyMove(movedRow.task), ordinal: block.ordinals[offset - index] });
				}
				index = runEnd;
			}

			const resolutionUpdates = resolveOrdinalConflicts(tasksInOrder, {
				defaultStep,
				startOrdinal: defaultStep,
				forceSequential: requiresRebalance,
			});
			const updatesMap = new Map(tasksInOrder.map((task) => [task.id, task]));
			for (const update of resolutionUpdates) {
				updatesMap.set(update.id, update);
			}

			const originalMap = new Map([
				...rows.map(({ task }) => [task.id, task] as const),
				...tasksToMove.map((task) => [task.id, task] as const),
			]);
			movedTasks = tasksToMove.map((task) => updatesMap.get(task.id) ?? applyMove(task));
			changedTasks = Array.from(updatesMap.values()).filter((task) => {
				const original = originalMap.get(task.id);
				if (!original) return true;
				return (
					(original.status ?? "") !== (task.status ?? "") ||
					(original.ordinal ?? null) !== (task.ordinal ?? null) ||
					(original.milestone ?? "") !== (task.milestone ?? "")
				);
			});
		} else {
			// A move within an empty column/lane need not renumber the existing ordinal.
			const laneFor = createMilestoneLaneResolver(active, archived);
			const targetLane = milestoneKey(laneFor(normalizedTargetMilestone));
			const inTargetLane = (task: Task) => !hasTargetMilestone || milestoneKey(laneFor(task.milestone)) === targetLane;
			const targetColumn = store.getTasks({ status: targetStatus });
			const emptyLane = hasTargetMilestone && !targetColumn.some(inTargetLane);
			const stayingIds = new Set(
				tasksToMove
					.filter((task) => task.status === targetStatus && (emptyLane || inTargetLane(task)))
					.map((task) => task.id),
			);
			const arriving = tasksToMove.filter((task) => !stayingIds.has(task.id));

			if (arriving.length === 0) {
				movedTasks = tasksToMove.map((task) => applyMove(task));
				changedTasks = movedTasks.filter((task, index) => {
					const original = tasksToMove[index];
					if (!original) return true;
					return original.status !== task.status || (original.milestone ?? "") !== (task.milestone ?? "");
				});
			} else {
				// Ordinal-less column tasks render after ordinal-bearing ones, so they get materialized
				// ordinals rather than letting the appended tasks slot in above them, and a non-finite
				// ordinal from a corrupt file counts as missing instead of poisoning the column.
				// A named lane scopes the ordering to that lane: a drop into Milestone A must not
				// renumber cards that only share the status in other lanes. Staying tasks remain in
				// scope regardless, because a named lane still has to be applied to them.
				const sanitizeOrdinal = (task: Task): Task =>
					task.ordinal === undefined || Number.isFinite(task.ordinal) ? task : { ...task, ordinal: undefined };
				const columnTasks = sortByOrdinal(
					targetColumn
						.filter((task) => (stayingIds.has(task.id) ? true : !movedIds.has(task.id) && inTargetLane(task)))
						.map(sanitizeOrdinal),
				);
				const tasksInOrder: Task[] = [
					...columnTasks.map((task) => (stayingIds.has(task.id) ? applyMove(task) : task)),
					...arriving.map((task) => ({ ...applyMove(task), ordinal: undefined })),
				];
				const resolutionUpdates = resolveOrdinalConflicts(tasksInOrder, { defaultStep, startOrdinal: defaultStep });
				const updatesMap = new Map(tasksInOrder.map((task) => [task.id, task]));
				for (const update of resolutionUpdates) {
					updatesMap.set(update.id, update);
				}

				const originalMap = new Map([
					...store.getTasks({ status: targetStatus }).map((task) => [task.id, task] as const),
					...tasksToMove.map((task) => [task.id, task] as const),
				]);
				movedTasks = tasksToMove.map((task) => updatesMap.get(task.id) ?? applyMove(task));
				changedTasks = Array.from(updatesMap.values()).filter((task) => {
					const original = originalMap.get(task.id);
					if (!original) return true;
					return (
						(original.status ?? "") !== (task.status ?? "") ||
						(original.ordinal ?? null) !== (task.ordinal ?? null) ||
						(original.milestone ?? "") !== (task.milestone ?? "")
					);
				});
			}
		}

		// A cross-branch card can constrain the ordering, but writing it here would create a local
		// copy of a task the board treats as read-only. It keeps its file untouched on its own branch.
		changedTasks = changedTasks.filter((task) => !task.branch);

		if (changedTasks.length > 0) {
			await this.updateTasksBulk(
				changedTasks,
				params.commitMessage ?? `Move ${changedTasks.length} tasks to ${targetStatus}`,
				params.autoCommit,
				verifyCheckout,
			);
		}

		return { movedTasks, changedTasks, failures };
	}

	/**
	 * Move a record's file between its own folder and the archive, creating the destination folder
	 * when it is missing. A file already at the destination stops the move: nothing is replaced, and
	 * `destinationTaken` builds the refusal the caller reports.
	 */
	private async moveRecordFile(
		fromPath: string,
		toPath: string,
		destinationTaken: () => RecordRefusedError,
	): Promise<void> {
		await mkdir(dirname(toPath), { recursive: true });
		try {
			await moveWithoutReplacing(fromPath, toPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			throw destinationTaken();
		}
	}

	/**
	 * Move a task off the board into the archive. Any status can be archived. The record keeps its
	 * ID, its status and every link other tasks hold to it, and no other record is rewritten.
	 *
	 * Returns false when no record claims the ID. Every refusal is a `RecordRefusedError`: the task is
	 * archived already, it exists only on another branch, or the archive has a file of its name.
	 */
	async archiveTask(taskId: string, autoCommit?: boolean, readOptions: TaskReadOptions = {}): Promise<boolean> {
		const options = { ...readOptions, verifyCheckout: readOptions.verifyCheckout ?? (await this.fs.checkoutGuard()) };
		const task = await this.loadTaskForMutation(taskId, options);
		if (!task) {
			await this.refuseTaskOnOtherBranch(taskId, options);
			return false;
		}

		return await this.fs.withTaskLock(task, () =>
			this.withCreateLock(async () => {
				// Membership moves share the allocator boundary with vacated-ID scans, so a child
				// cannot disappear between their active and archived enumerations.
				// A concurrent archive or demotion may have moved the record before this lock was acquired.
				const current = await this.loadTaskForMutation(task.id, options);
				if (!current?.filePath) return false;
				await this.archiveLockedTask(current, options.verifyCheckout, autoCommit);
				return true;
			}),
		);
	}

	private async archiveLockedTask(current: Task, verifyCheckout: () => Promise<void>, autoCommit?: boolean) {
		const fromPath = current.filePath;
		if (!fromPath) throw new Error("Missing task path");
		const toPath = join(await this.fs.getArchiveTasksDir(), basename(fromPath));
		await verifyCheckout();
		await this.moveRecordFile(fromPath, toPath, () => new TaskFileExistsError(current.id, "archive", basename(toPath)));
		this.contentStore?.transitionTask(current.id, { ...current, filePath: toPath, source: "archived" });

		// The file is in the archive from here on. A commit that fails after this point says so,
		// rather than letting a caller retry an archive that already ran.
		try {
			if (await this.shouldAutoCommit(autoCommit)) {
				// Stage the file move for proper Git tracking
				const repoRoot = await this.git.stageFileMove(fromPath, toPath);
				await this.git.commitFiles(`backlog: Archive task ${current.id}`, [fromPath, toPath], repoRoot);
			}
		} catch (error) {
			// The tag is for the browser, which refreshes instead of offering the archive again.
			throw markRecordAlreadyMoved(
				new ChangeNotCommittedError(`Task ${current.id} was archived`, error),
				"archiveState",
			);
		}
	}

	/**
	 * Permanently remove an archived task. The ID stops being reserved, so the dependencies and
	 * references other tasks and drafts hold to it are removed in the same locked span and reported.
	 *
	 * Returns `success: false` when no record claims the ID. Every refusal is a `RecordRefusedError`:
	 * the task is on the board, it exists only on another branch, or a task on the board, a task in
	 * the archive or a draft names it as its parent. The referencing records are written before the
	 * file is removed. A failure after removal reports that deletion already happened.
	 */
	async deleteTask(
		taskId: string,
		autoCommit?: boolean,
		readOptions: TaskReadOptions = {},
	): Promise<VacatedTaskResult> {
		const options = { ...readOptions, verifyCheckout: readOptions.verifyCheckout ?? (await this.fs.checkoutGuard()) };
		const task = await this.loadArchivedTask(taskId, "delete", options);
		if (!task) return { success: false, cleanedTaskIds: [] };
		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);
		let deletionApplied = false;
		let cleaned: string[] = [];
		let failureStep = "finishing the deletion";

		try {
			return await this.withVacatedIdCleanup(task, task.id, async (cleanup) => {
				// The cleanup owner holds the allocator through staging and commit, so a create
				// cannot reuse the ID and matching board path before the deletion is committed.
				// Another process may have deleted the record before these locks were held.
				const current = await this.loadArchivedTask(task.id, "delete", options);
				if (!current?.filePath) return { success: false, cleanedTaskIds: [] };
				this.checkDeletionSubtasks(current, cleanup);
				await this.verifyRemoval(task.id, "delete", cleanup, options.expectedImpact);
				await options.verifyCheckout?.();
				const written = await this.writeVacatedIdCleanup(cleanup);
				cleaned = written.cleanedTaskIds;
				// unlink removes a symlinked task file as a link; the file it points to is left alone.
				await unlink(current.filePath);
				// Record the mutation before the content store, commit, or any lock release can fail.
				deletionApplied = true;
				this.contentStore?.transitionTask(current.id);

				if (autoCommitEnabled) {
					failureStep = "committing the change";
					// A task file keeps its name through the archive, so this is where the task was on the board.
					// If the archive was never committed, Git still tracks the task there, so its removal is committed too.
					const boardPath = join(this.fs.tasksDir, basename(current.filePath));
					const changedPaths = [current.filePath, boardPath, ...written.filePaths];
					for (const path of changedPaths) await this.stageChangedPath(path);
					await this.git.commitFiles(`backlog: Delete task ${current.id}`, changedPaths);
				}
				failureStep = "releasing deletion locks";
				return { success: true, cleanedTaskIds: written.cleanedTaskIds };
			});
		} catch (error) {
			if (cleaned.length && error instanceof Error) error.message += `. References updated: ${cleaned.join(", ")}.`;
			if (!deletionApplied) throw error;
			if (failureStep === "committing the change") {
				throw new ChangeNotCommittedError(`Task ${task.id} was deleted`, error);
			}
			const reason = error instanceof Error ? error.message : String(error);
			throw new TaskDeletionAppliedError(`Task ${task.id} was deleted, but ${failureStep} failed: ${reason}`);
		}
	}

	/**
	 * Move an archived task back to the board. The file returns to the tasks folder under the same
	 * name and is not rewritten, so the task keeps its ID and the status it had.
	 *
	 * Returns false when no record claims the ID. Every refusal is a `RecordRefusedError`: the task is
	 * already on the board, it exists only on another branch, or the board has a file of its name.
	 */
	/** Restore drafts and milestones without rewriting their bytes or replacing another record. */
	async restoreAuxiliaryRecord(kind: "draft" | "milestone", id: string, autoCommit?: boolean): Promise<boolean> {
		return this.changeArchivedAuxiliaryRecord(kind, id, "restore", autoCommit);
	}
	private async auxiliaryLinks(kind: "milestone" | "draft", id: string): Promise<LinkChange> {
		if (kind === "draft") return (task) => draftLinks(task, id);
		const milestones = [...(await this.fs.listMilestones()), ...(await this.fs.listArchivedMilestones())];
		const target = milestones.find((m) => entityIdKey("m", m.id) === entityIdKey("m", id));
		if (!target) throw new RecordRefusedError(`Milestone no longer exists: ${id}`);
		return (task) => {
			const value = milestoneKey(task.milestone);
			if (!value) return null;
			const byId = milestones.filter((m) => entityIdKey("m", m.id) === entityIdKey("m", value));
			const matches = byId.length ? byId : milestones.filter((m) => milestoneKey(m.title) === value);
			if (!matches.includes(target)) return null;
			if (matches.length !== 1)
				throw new RecordRefusedError(`Ambiguous milestone on ${task.id}. Resolve it before deletion.`);
			return { ...task, milestone: undefined };
		};
	}

	async previewAuxiliaryDeletion(kind: "draft" | "milestone", id: string) {
		const list = kind === "draft" ? await this.fs.listArchivedDrafts() : await this.fs.listArchivedMilestones();
		const prefix = kind === "draft" ? "draft" : "m";
		const matches = list.filter((row) => entityIdKey(prefix, row.id) === entityIdKey(prefix, id));
		const record = matches[0];
		if (!record || matches.length !== 1) throw new RecordRefusedError(`Missing or ambiguous record: ${id}`);
		const source =
			kind === "draft" ? (record as Task).filePath : await this.fs.getMilestoneFilePath(record.id, "archived");
		if (!source) throw new RecordRefusedError(`Cannot locate ${id}`);
		const cleanup = await this.collectVacatedIdCleanup(record.id, await this.auxiliaryLinks(kind, record.id));
		return this.describeLinkImpact(record.id, "delete", cleanup, getRecordRevision(await Bun.file(source).text()));
	}

	async deleteAuxiliaryRecord(
		kind: "draft" | "milestone",
		id: string,
		autoCommit?: boolean,
		expectedImpact?: string,
	): Promise<boolean> {
		return this.changeArchivedAuxiliaryRecord(kind, id, "delete", autoCommit, expectedImpact);
	}
	private async changeArchivedAuxiliaryRecord(
		kind: "draft" | "milestone",
		id: string,
		operation: "restore" | "delete",
		autoCommit?: boolean,
		expectedImpact?: string,
	): Promise<boolean> {
		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);
		const prefix = kind === "draft" ? "draft" : "m";
		const key = entityIdKey(prefix, id);
		const verifyCheckout = await this.fs.checkoutGuard();
		const apply = async (cleanup?: VacatedIdCleanup) => {
			const archived = kind === "draft" ? await this.fs.listArchivedDrafts() : await this.fs.listArchivedMilestones();
			const active = kind === "draft" ? await this.fs.listDraftFilenames() : await this.fs.listMilestones();
			const activeIds = active.map((record) =>
				typeof record === "string" ? extractDraftIdFromFilename(record) : record.id,
			);
			const matches = archived.filter((record) => entityIdKey(prefix, record.id) === key);
			if (matches.length > 1 || activeIds.some((value) => value && entityIdKey(prefix, value) === key))
				throw new RecordRefusedError(`Cannot ${operation} ${id}: its ID is ambiguous or already active.`);
			const record = matches[0];
			if (!record) return false;
			const source =
				kind === "draft" ? (record as Task).filePath : await this.fs.getMilestoneFilePath(record.id, "archived");
			if (!source) return false;
			const directory = kind === "draft" ? await this.fs.getDraftsDir() : this.fs.milestonesDir;
			const target = join(directory, basename(source));
			let changed: string[] = [];
			await verifyCheckout();
			if (cleanup) {
				const impact = await this.describeLinkImpact(
					record.id,
					"delete",
					cleanup,
					getRecordRevision(await Bun.file(source).text()),
				);
				if (expectedImpact !== undefined && impact.revision !== expectedImpact)
					throw new RecordRefusedError("Impact changed. Review the preview again.");
				changed = (await this.writeVacatedIdCleanup(cleanup)).filePaths;
				await unlink(source);
			} else {
				await this.moveRecordFile(
					source,
					target,
					() => new RecordRefusedError(`Cannot ${operation} ${id}: destination file already exists.`),
				);
			}
			try {
				if (autoCommitEnabled) {
					if (operation === "delete") {
						await this.stageChangedPath(source);
						await this.stageChangedPath(target);
						for (const path of changed) await this.stageChangedPath(path);
						await this.git.commitFiles(`backlog: Delete ${kind} ${id}`, [source, target, ...changed]);
					} else {
						const root = await this.git.stageFileMove(source, target);
						await this.git.commitFiles(`backlog: Restore ${kind} ${id}`, [source, target], root);
					}
				}
			} catch (error) {
				throw new ChangeNotCommittedError(
					`${kind} ${id} was ${operation === "delete" ? "deleted" : "restored"}`,
					error,
				);
			}
			return true;
		};
		const restore = () => this.withCreateLock(() => apply());
		if (kind === "draft") {
			const row = (await this.fs.listArchivedDrafts()).find((record) => entityIdKey("draft", record.id) === key);
			if (!row?.filePath) return false;
			if (operation === "restore")
				return this.fs.withDraftLock({ filePath: row.filePath, canonicalId: row.id }, restore);
			return this.withVacatedIdCleanup({ id: row.id, filePath: row.filePath, kind }, row.id, apply, () =>
				this.auxiliaryLinks(kind, row.id),
			);
		}
		if (operation === "restore") return restore();
		if (!(await this.fs.listArchivedMilestones()).some((m) => entityIdKey("m", m.id) === key)) return false;
		return this.withVacatedIdCleanup({ id, kind }, id, apply, () => this.auxiliaryLinks(kind, id));
	}

	async restoreTask(taskId: string, autoCommit?: boolean, options: TaskReadOptions = {}): Promise<boolean> {
		const task = await this.loadArchivedTask(taskId, "restore", options);
		if (!task) return false;

		return await this.fs.withTaskLock(task, () =>
			this.withCreateLock(async () => {
				// Like archive, restore cannot cross a vacated-ID scan between its corpus enumerations.
				// Another process may have restored or deleted the record before these locks were held.
				const current = await this.loadArchivedTask(task.id, "restore", options);
				const fromPath = current?.filePath;
				if (!current || !fromPath) return false;
				const toPath = join(this.fs.tasksDir, basename(fromPath));
				await this.moveRecordFile(
					fromPath,
					toPath,
					() => new TaskFileExistsError(current.id, "restore", basename(toPath)),
				);
				this.contentStore?.transitionTask(current.id, { ...current, filePath: toPath, source: "local" });

				try {
					if (await this.shouldAutoCommit(autoCommit)) {
						const repoRoot = await this.git.stageFileMove(fromPath, toPath);
						await this.git.commitFiles(`backlog: Restore task ${current.id}`, [fromPath, toPath], repoRoot);
					}
				} catch (error) {
					throw new ChangeNotCommittedError(`Task ${current.id} was restored`, error);
				}
				return true;
			}),
		);
	}

	async archiveMilestone(
		identifier: string,
		autoCommit?: boolean,
	): Promise<{ success: boolean; sourcePath?: string; targetPath?: string; milestone?: Milestone }> {
		// Read the config before the move, so a config Backlog refuses to read aborts the command
		// while the milestone is still active rather than after it has been archived.
		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);
		const result = await this.fs.archiveMilestone(identifier);

		if (result.success && result.sourcePath && result.targetPath && autoCommitEnabled) {
			const repoRoot = await this.git.stageFileMove(result.sourcePath, result.targetPath);
			const label = result.milestone?.id ? ` ${result.milestone.id}` : "";
			const commitPaths = [result.sourcePath, result.targetPath];
			try {
				await this.git.commitFiles(`backlog: Archive milestone${label}`, commitPaths, repoRoot);
			} catch (error) {
				await this.git.resetPaths(commitPaths, repoRoot);
				try {
					await moveFile(result.targetPath, result.sourcePath);
				} catch {
					// Ignore rollback failure and propagate original commit error.
				}
				throw error;
			}
		}

		return {
			success: result.success,
			sourcePath: result.sourcePath,
			targetPath: result.targetPath,
			milestone: result.milestone,
		};
	}

	async renameMilestone(
		identifier: string,
		title: string,
		autoCommit?: boolean,
		dueDate?: string | null,
	): Promise<{
		success: boolean;
		sourcePath?: string;
		targetPath?: string;
		milestone?: Milestone;
		previousTitle?: string;
		previousDueDate?: string;
	}> {
		const result = await this.fs.renameMilestone(identifier, title, dueDate);
		if (!result.success) {
			return result;
		}

		if (result.sourcePath && result.targetPath && (await this.shouldAutoCommit(autoCommit))) {
			const repoRoot = await this.git.stageFileMove(result.sourcePath, result.targetPath);
			const label = result.milestone?.id ? ` ${result.milestone.id}` : "";
			const commitPaths = [result.sourcePath, result.targetPath];
			try {
				await this.git.commitFiles(`backlog: Rename milestone${label}`, commitPaths, repoRoot);
			} catch (error) {
				await this.git.resetPaths(commitPaths, repoRoot);
				const rollbackTitle = result.previousTitle ?? title;
				try {
					await this.fs.renameMilestone(
						result.milestone?.id ?? identifier,
						rollbackTitle,
						result.previousDueDate ?? null,
					);
				} catch {
					// Ignore rollback failure and propagate original commit error.
				}
				throw error;
			}
		}

		return result;
	}

	/**
	 * The board tasks cleanup would archive: tasks in the final status whose last change is older
	 * than the given number of days. An age of 0 selects every finished task.
	 */
	async getTerminalStatusTasksByAge(olderThanDays: number): Promise<Task[]> {
		const tasks = await this.fs.listTasks();
		const config = await this.fs.loadConfig();
		const statuses = config?.statuses ?? [...DEFAULT_STATUSES];
		const cutoffDate = new Date();
		cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

		return tasks.filter((task) => {
			if (!isTerminalStatus(task.status, statuses)) return false;

			// Check updatedDate first, then createdDate as fallback
			const taskDate = task.updatedDate || task.createdDate;
			if (!taskDate) return false;

			const date = parseStoredUtcDate(taskDate);
			return date !== null && date < cutoffDate;
		});
	}

	/**
	 * Cleanup, as `backlog cleanup` and the browser's cleanup both run it: archive the tasks the
	 * caller selected with {@link getTerminalStatusTasksByAge}. Only those IDs are archived, so a
	 * task that became eligible after the selection was shown stays on the board.
	 *
	 * Each task is read again first. One that has left the board or the final status since it was
	 * selected is skipped with the reason. One that cannot be archived is a failure with the reason.
	 * Neither stops the others. {@link formatCleanupResult} words the result for both callers.
	 */
	async archiveTerminalStatusTasks(taskIds: string[]): Promise<CleanupResult> {
		const verifyCheckout = await this.fs.checkoutGuard();
		const result: CleanupResult = { archivedTaskIds: [], skipped: [], failures: [] };
		if (!taskIds.length) return result;
		const fail = (taskId: string, error: unknown) =>
			result.failures.push({ taskId, reason: error instanceof Error ? error.message : String(error) });
		const lookup = (index: TaskIdentityIndex, taskId: string) => {
			const match = index.resolveForMutation(taskId);
			if (match.status === "ambiguous") throw new AmbiguousTaskIdError(taskId, match.candidates);
			if (match.status === "found") return match.task;
			result.skipped.push({ taskId, reason: "it is no longer on the board" });
		};
		const initial = await this.buildWorkingCopyTaskIndex();
		const selected = new Map<string, Task>();
		for (const id of taskIds) {
			try {
				const task = lookup(initial, id);
				if (task) selected.set(id, task);
			} catch (error) {
				fail(id, error);
			}
		}
		const archiveLocked = async (entries: [string, Task][]) => {
			const current = await this.buildWorkingCopyTaskIndex();
			const statuses = (await this.fs.loadConfig())?.statuses ?? DEFAULT_STATUSES;
			const seen = new Set<string>();
			for (const [id, selectedTask] of entries) {
				try {
					const task = lookup(current, id);
					if (!task || seen.has(task.id)) continue;
					seen.add(task.id);
					if (task.filePath !== selectedTask.filePath)
						throw new Error("The selected file changed. Preview cleanup again.");
					if (!isTerminalStatus(task.status, statuses)) {
						result.skipped.push({ taskId: id, reason: `its status is now ${task.status}` });
						continue;
					}
					await this.archiveLockedTask(task, verifyCheckout);
					result.archivedTaskIds.push(id);
				} catch (error) {
					fail(id, error);
				}
			}
		};
		// A contended batch splits before any writes so unrelated records can still move.
		const archiveBatch = async (entries: [string, Task][]): Promise<void> => {
			if (!entries.length) return;
			let acquired = false;
			try {
				await this.fs.withTaskLocks(
					entries.map(([, task]) => task),
					async () => {
						acquired = true;
						await this.withCreateLock(() => archiveLocked(entries));
					},
				);
			} catch (error) {
				if (!acquired && entries.length > 1 && isTaskLockError(error)) {
					const middle = Math.floor(entries.length / 2);
					await archiveBatch(entries.slice(0, middle));
					await archiveBatch(entries.slice(middle));
				} else for (const [id] of entries) fail(id, error);
			}
		};
		await archiveBatch([...selected]);
		const order = new Map(taskIds.map((id, i) => [id, i]));
		for (const items of [result.failures, result.skipped])
			items.sort((a, b) => (order.get(a.taskId) ?? 0) - (order.get(b.taskId) ?? 0));
		return result;
	}

	async archiveDraft(draftId: string, autoCommit?: boolean): Promise<boolean> {
		// Read the config before the move: a config Backlog refuses to read must abort the command
		// while the draft is still where the user left it, not after it has been half-archived.
		const autoCommitEnabled = await this.shouldAutoCommit(autoCommit);
		const moved = await this.fs.archiveDraft(draftId);

		if (moved && autoCommitEnabled) {
			await this.commitWrittenFile(
				`backlog: Archive draft ${normalizeId(draftId, "draft")}`,
				[moved.sourcePath],
				moved.targetPath,
			);
		}

		return moved !== null;
	}

	// Promotion by explicit command and by status edit share the same allocation, file move and link rewrite.
	private async promoteLockedDraft(
		ref: DraftFileReference,
		options: {
			input?: TaskUpdateInput;
			status?: string;
			autoCommit?: boolean;
			verifyCheckout?: () => Promise<void>;
			force?: boolean;
			expectedImpact?: string;
		},
	): Promise<Task | null> {
		const id = ref.canonicalId;
		const verifyCheckout = options.verifyCheckout ?? (await this.fs.checkoutGuard());
		return this.withVacatedIdCleanup(
			{ kind: "draft", id, filePath: ref.filePath },
			id,
			async (cleanup) => {
				// Whole-file promotion binds by filename. Editing also requires matching frontmatter.
				const draft = options.input
					? (await this.fs.draftReferenceFromPath(ref.filePath)).task
					: await this.fs.loadDraftFromFile(ref.filePath);
				if (!draft) return null;
				const config = await this.fs.loadConfig();
				const status =
					options.status ??
					(!draft.status || draft.status.trim().toLowerCase() === "draft"
						? config?.defaultStatus || FALLBACK_STATUS
						: draft.status);
				if (options.input) {
					draft.id = id;
					const { mutated } = await this.applyTaskUpdateInput(
						draft,
						{ ...options.input, status: undefined },
						async () => "Draft",
					);
					if (mutated || draft.status !== status) draft.updatedDate = formatUtcTimestamp();
				}
				const newId = await this.generateNextId(EntityType.Task, draft.parentTaskId);
				if (
					options.expectedImpact !== undefined &&
					options.expectedImpact !== this.promotionImpact(ref, cleanup, draft, newId).revision
				)
					throw new RecordRefusedError("Promotion impact changed. Review the preview again.");
				const promoted: Task = { ...draft, id: newId, status, filePath: undefined };
				if (options.input) await validateDependencies(draft.dependencies ?? [], this, promoted);
				normalizeAssignee(promoted);
				assertCompletion(promoted, status, config?.statuses ?? DEFAULT_STATUSES, undefined, options.force);
				const content = await Bun.file(ref.filePath).text();
				await verifyCheckout();
				const savedPath = await this.fs.saveTask(promoted, content);
				await this.finishRecordMove(ref.filePath, savedPath);
				const saved = await this.fs.loadTask(newId);
				if (saved) this.contentStore?.upsertTask(saved);
				const originals = new Map(
					[...cleanup.originals.tasks, ...cleanup.originals.archivedTasks, ...cleanup.originals.drafts].map((t) => [
						t.filePath,
						t,
					]),
				);
				for (const record of vacatedIdCleanupTargets(cleanup)) {
					const original = originals.get(record.filePath);
					const linked = original && draftLinks(original, id, newId);
					if (linked) {
						record.references = linked.references;
						record.dependencies = linked.dependencies;
					}
				}
				let changed: string[];
				try {
					changed = (await this.writeVacatedIdCleanup(cleanup)).filePaths;
				} catch (error) {
					throw new Error(`Promoted ${id} to ${newId}. ${error instanceof Error ? error.message : String(error)}`, {
						cause: error,
					});
				}
				if (await this.shouldAutoCommit(options.autoCommit)) {
					try {
						await this.commitWrittenFile(
							`backlog: Promote draft ${normalizeId(id, "draft")}`,
							[ref.filePath],
							savedPath,
							changed,
						);
					} catch (error) {
						throw new ChangeNotCommittedError(`Promoted ${id} to ${newId}`, error);
					}
				}
				return saved ?? { ...promoted, filePath: savedPath };
			},
			async () => (task) => draftLinks(task, id),
		);
	}
	private promotionImpact(ref: DraftFileReference, cleanup: VacatedIdCleanup, source: Task, newId: string) {
		const affected = vacatedIdCleanupTargets(cleanup).map((row) => row.id);
		const revision = getRecordRevision(
			JSON.stringify([
				ref.canonicalId,
				newId,
				source.revision,
				affected,
				vacatedIdCleanupTargets(cleanup).map((t) => [t.filePath, t.revision]),
			]),
		);
		return { oldId: ref.canonicalId, newId, affected, revision };
	}
	async previewDraftPromotion(draftId: string) {
		const filePath = await this.fs.resolveDraftFilePath(draftId);
		const id = filePath && extractDraftIdFromFilename(basename(filePath));
		if (!id || !filePath) throw new RecordRefusedError(`Cannot find draft ${draftId}`);
		const source = await this.fs.loadDraftFromFile(filePath);
		if (!source) throw new RecordRefusedError(`Cannot read draft ${id}`);
		const cleanup = await this.collectVacatedIdCleanup(id, (task) => draftLinks(task, id));
		const newId = await this.generateNextId(EntityType.Task, source.parentTaskId);
		return this.promotionImpact({ filePath, canonicalId: id }, cleanup, source, newId);
	}
	async promoteDraft(
		draftId: string,
		autoCommit?: boolean,
		force?: boolean,
		expectedImpact?: string,
	): Promise<{ oldId: string; newId: string } | null> {
		// Whole-file operation: filename binding decides which file is promoted, so resolution
		// goes through the file resolver and frontmatter equivalence is not required.
		const verifyCheckout = await this.fs.checkoutGuard();
		const sourcePath = await this.fs.resolveDraftFilePath(draftId);
		if (!sourcePath) return null;
		const canonicalId = extractDraftIdFromFilename(basename(sourcePath));
		if (!canonicalId) return null;

		const task = await this.promoteLockedDraft(
			{ filePath: sourcePath, canonicalId },
			{ autoCommit, force, expectedImpact, verifyCheckout },
		);
		return task ? { oldId: canonicalId, newId: task.id } : null;
	}

	async demoteTask(
		taskId: string,
		autoCommit?: boolean,
		readOptions: TaskReadOptions = {},
	): Promise<VacatedTaskResult> {
		const options = { ...readOptions, verifyCheckout: readOptions.verifyCheckout ?? (await this.fs.checkoutGuard()) };
		const task = await this.loadTaskForMutation(taskId, options);
		if (!task) return { success: false, cleanedTaskIds: [] };
		// Direct demotion is a read-modify-write too. Hold the task lock across the
		// filesystem read and move so an in-flight task update cannot recreate the
		// active file after this operation has written the draft. The record demoted here also
		// vacates its task ID, so the dependents are locked and cleaned in the same span.
		const demotion = {
			success: false,
			moved: undefined as { previousPath: string; savedPath: string; newId: string } | undefined,
			cleanedTaskIds: [] as string[],
			cleanedPaths: [] as string[],
		};
		let result: typeof demotion;
		try {
			result = await this.withVacatedIdCleanup(task, task.id, async (cleanup) => {
				await this.verifyRemoval(task.id, "demote", cleanup, options.expectedImpact);
				await options.verifyCheckout?.();
				const success = await this.fs.demoteTask(task.id, (previousPath, savedPath, newId) => {
					demotion.moved = { previousPath, savedPath, newId };
				});
				// Record the move before anything that can fail after it. A cleanup write that
				// throws must still report the demotion as "moved", or a client is told the task
				// is untouched and retries a demotion that already happened.
				demotion.success = success;
				if (success) {
					this.contentStore?.transitionTask(task.id);
					try {
						const written = await this.writeVacatedIdCleanup(cleanup);
						demotion.cleanedTaskIds = written.cleanedTaskIds;
						demotion.cleanedPaths = written.filePaths;
					} catch (error) {
						throw markRecordAlreadyMoved(
							error,
							"demotionState",
							"cleanup",
							`Moved ${task.id} to ${demotion.moved?.newId ?? "drafts"}`,
						);
					}
				}
				return demotion;
			});
		} catch (error) {
			// The lock wrapper can fail while releasing after the move completed. Keep
			// the mutation outcome visible to the Web API and other clients.
			if (demotion.success && demotion.moved) {
				throw markRecordAlreadyMoved(error, "demotionState");
			}
			throw error;
		}
		const { success, moved, cleanedTaskIds, cleanedPaths } = result;

		if (success && moved) {
			try {
				if (await this.shouldAutoCommit(autoCommit)) {
					await this.commitWrittenFile(
						`backlog: Demote task ${task.id}`,
						[moved.previousPath],
						moved.savedPath,
						cleanedPaths,
					);
				}
			} catch (error) {
				throw markRecordAlreadyMoved(
					error,
					"demotionState",
					"commit",
					`Moved ${task.id} to ${moved.newId}`,
					cleanedTaskIds,
				);
			}
		}

		return {
			success,
			cleanedTaskIds,
			...(moved ? { newId: moved.newId } : {}),
		};
	}

	/**
	 * Add acceptance criteria to a task
	 */
	async addAcceptanceCriteria(taskId: string, criteria: string[], autoCommit?: boolean): Promise<void> {
		const task = await this.fs.loadTask(taskId);
		if (!task) {
			throw new Error(`Task not found: ${taskId}`);
		}

		// Get existing criteria or initialize empty array
		const current = Array.isArray(task.acceptanceCriteriaItems) ? [...task.acceptanceCriteriaItems] : [];

		// Calculate next index (1-based)
		let nextIndex = current.length > 0 ? Math.max(...current.map((c) => c.index)) + 1 : 1;

		// Append new criteria
		const newCriteria = criteria.map((text) => ({ index: nextIndex++, text, checked: false }));
		task.acceptanceCriteriaItems = [...current, ...newCriteria];

		// Save the task
		await this.updateTask(task, autoCommit);
	}

	/**
	 * Remove acceptance criteria by indices (supports batch operations)
	 * @returns Array of removed indices
	 */
	async removeAcceptanceCriteria(taskId: string, indices: number[], autoCommit?: boolean): Promise<number[]> {
		const task = await this.fs.loadTask(taskId);
		if (!task) {
			throw new Error(`Task not found: ${taskId}`);
		}
		assertValidChecklistMarks(task.rawContent ?? "", "AC");

		let list = Array.isArray(task.acceptanceCriteriaItems) ? [...task.acceptanceCriteriaItems] : [];
		const removed: number[] = [];

		// Sort indices in descending order to avoid index shifting issues
		const sortedIndices = [...indices].sort((a, b) => b - a);

		for (const idx of sortedIndices) {
			const before = list.length;
			list = list.filter((c) => c.index !== idx);
			if (list.length < before) {
				removed.push(idx);
			}
		}

		if (removed.length === 0) {
			throw new Error("No criteria were removed. Check that the specified indices exist.");
		}

		// Re-index remaining items (1-based)
		list = list.map((c, i) => ({ ...c, index: i + 1 }));
		task.acceptanceCriteriaItems = list;

		// Save the task
		await this.updateTask(task, autoCommit);

		return removed.sort((a, b) => a - b); // Return in ascending order
	}

	/**
	 * Check or uncheck acceptance criteria by indices (supports batch operations)
	 * Silently ignores invalid indices and only updates valid ones.
	 * @returns Array of updated indices
	 */
	async checkAcceptanceCriteria(
		taskId: string,
		indices: number[],
		checked: boolean,
		autoCommit?: boolean,
	): Promise<number[]> {
		const task = await this.fs.loadTask(taskId);
		if (!task) {
			throw new Error(`Task not found: ${taskId}`);
		}
		assertValidChecklistMarks(task.rawContent ?? "", "AC");

		let list = Array.isArray(task.acceptanceCriteriaItems) ? [...task.acceptanceCriteriaItems] : [];
		const updated: number[] = [];

		// Filter to only valid indices and update them
		for (const idx of indices) {
			if (list.some((c) => c.index === idx)) {
				list = list.map((c) => {
					if (c.index === idx) {
						updated.push(idx);
						return { ...c, checked };
					}
					return c;
				});
			}
		}

		if (updated.length === 0) {
			throw new Error("No criteria were updated.");
		}

		task.acceptanceCriteriaItems = list;

		// Save the task
		await this.updateTask(task, autoCommit);

		return updated.sort((a, b) => a - b);
	}

	/**
	 * List all acceptance criteria for a task
	 */
	async listAcceptanceCriteria(taskId: string): Promise<AcceptanceCriterion[]> {
		const task = await this.fs.loadTask(taskId);
		if (!task) {
			throw new Error(`Task not found: ${taskId}`);
		}

		return task.acceptanceCriteriaItems || [];
	}

	/**
	 * Stage and commit a single written file, scoped to exactly the paths this write touched
	 * (the new file, plus any previous paths it replaced, plus the other paths the same operation
	 * changed). Never sweeps in unrelated dirty state.
	 */
	private async commitWrittenFile(
		message: string,
		previousPaths: string[],
		newPath: string,
		alsoChangedPaths: string[] = [],
	): Promise<void> {
		for (const changedPath of alsoChangedPaths) {
			await this.stageChangedPath(changedPath);
		}
		if (previousPaths.length > 0) {
			let repoRoot: string | null = null;
			for (const previousPath of previousPaths) {
				repoRoot = await this.git.stageFileMove(previousPath, newPath);
			}
			await this.git.commitFiles(message, [...previousPaths, newPath, ...alsoChangedPaths], repoRoot);
		} else {
			await this.git.addFile(newPath);
			await this.git.commitFiles(message, [newPath, ...alsoChangedPaths]);
		}
	}

	async createDocument(doc: Document, autoCommit?: boolean, subPath = ""): Promise<void> {
		const { relativePath, movedFrom } = await this.fs
			.saveDocument(doc, normalizeDocumentSubPath(subPath))
			.catch(refuseBrokenFrontmatterReference);
		doc.path = relativePath;

		if (await this.shouldAutoCommit(autoCommit)) {
			const docsDir = this.fs.docsDir;
			const absolutePath = join(docsDir, ...relativePath.split("/"));
			await this.commitWrittenFile(`backlog: Add document ${doc.id}`, movedFrom ? [movedFrom] : [], absolutePath);
		}
	}

	async updateDocument(existingDoc: Document, content: string, autoCommit?: boolean): Promise<void> {
		await this.updateDocumentFromInput(
			{
				id: existingDoc.id,
				title: existingDoc.title,
				type: existingDoc.type,
				tags: existingDoc.tags,
				content,
				...(existingDoc.path !== undefined && { path: getDocumentSubPathFromRelativePath(existingDoc.path) }),
			},
			autoCommit,
		);
	}

	async createDocumentWithId(title: string, content: string, autoCommit?: boolean): Promise<Document> {
		return await this.createDocumentFromInput({ title, content }, autoCommit);
	}

	/** Check both locations so a duplicate or archived link cannot be mistaken for a new decision. */
	async decisionLibrary(): Promise<Document[]> {
		const unreadable: string[] = [];
		const [active, archived] = await Promise.all([
			this.fs.listDocuments(unreadable),
			this.fs.listArchivedDocuments(unreadable),
		]);
		if (unreadable.length) throw new RecordRefusedError(`Unable to read documentation: ${unreadable.join(", ")}`);
		return [...active, ...archived];
	}

	/** Only the older decision owns the link. Validate the chain before writing to avoid cycles. */
	private async decisionMetadata(
		id: string,
		type: Document["type"],
		input: Pick<DocumentUpdateInput, "decisionStatus" | "supersededBy">,
		existing?: Document,
	): Promise<Pick<Document, "decisionStatus" | "supersededBy">> {
		const value = input.supersededBy;
		if (value !== undefined && (type !== "decision" || typeof value !== "string")) {
			throw new Error("Replacement decision requires a decision document and a document ID.");
		}
		const target = value?.trim();
		const decisionStatus = documentDecisionStatus(
			type,
			input.decisionStatus !== undefined
				? input.decisionStatus
				: target
					? "superseded"
					: type === "decision"
						? existing?.decisionStatus
						: undefined,
		);
		if (!target) {
			return {
				decisionStatus,
				supersededBy: value === undefined && decisionStatus === "superseded" ? existing?.supersededBy : undefined,
			};
		}
		if (decisionStatus !== "superseded") throw new Error("Replacement decision requires superseded status.");
		const documents = await this.decisionLibrary();
		const visited = new Set([documentIdKey(id)]);
		let next: string | undefined = target;
		let supersededBy: string | undefined;
		while (next) {
			const key = documentIdKey(next);
			if (visited.has(key)) throw new Error("Replacement decision cannot create a cycle or refer to itself.");
			visited.add(key);
			const doc: Document | null = findDocumentById(documents, next, (record) => this.fs.documentProjectPath(record));
			if (doc?.type !== "decision" || (!supersededBy && doc.archived)) {
				throw new Error(`Replacement decision ${next} must reference an existing decision document.`);
			}
			supersededBy ??= normalizeDocumentId(doc.id);
			next = doc.supersededBy;
		}
		return { decisionStatus, supersededBy };
	}

	async createDocumentFromInput(input: DocumentCreateInput, autoCommit?: boolean): Promise<Document> {
		return this.withCreateLock(() => this.allocateDocument(input, autoCommit));
	}

	/** The caller holds the allocation lock, including when checking a repeated promotion. */
	private async allocateDocument(input: DocumentCreateInput, autoCommit?: boolean): Promise<Document> {
		const title = input.title.trim();
		if (!title) throw new Error("Title is required to create a document.");
		const subPath = normalizeDocumentSubPath(input.path);
		const tags = normalizeStringList(input.tags);
		const type = normalizeDocumentTypeInput(input.type) ?? "other";
		const id = normalizeDocumentId(await generateNextDocId(this));
		const document: Document = {
			id,
			title,
			type,
			...(await this.decisionMetadata(id, type, input)),

			createdDate: formatUtcTimestamp(),
			rawContent: input.content ?? documentTemplate(type),
			...(tags && tags.length > 0 && { tags }),
		};
		await this.createDocument(document, autoCommit, subPath);
		const saved = (await this.getDocument(id)) ?? document;
		this.contentStore?.addDocument(saved);
		return saved;
	}

	async allDecisions(strict = false): Promise<Decision[]> {
		const problems: string[] = [];
		const [active, archived, docs, old] = await Promise.all([
			this.fs.listDecisions(false, problems),
			this.fs.listDecisions(true, problems),
			this.fs.listDocuments(problems),
			this.fs.listArchivedDocuments(problems),
		]);
		if (strict && problems.length)
			throw new RecordRefusedError(`Unreadable decision or document: ${problems.join(", ")}`);
		const records = [
			...active,
			...archived,
			...[...docs, ...old].filter((doc) => doc.type === "decision").map(legacyDecision),
		];
		if (strict) {
			const resolve = decisionIndex(records);
			const seen = new Set<string>();
			for (const doc of [...docs, ...old]) {
				const key = documentIdKey(doc.id);
				if (!key) continue;
				if (seen.has(key) && resolve(key)) throw new RecordRefusedError(`Ambiguous document ID: ${key}`);
				seen.add(key);
			}
			for (const record of records)
				if (
					resolve(record.id) === null ||
					(record.legacyId && (resolve(record.legacyId) !== record || seen.has(documentIdKey(record.legacyId) ?? "")))
				)
					throw new RecordRefusedError(`Ambiguous decision ID: ${record.id}`);
		}
		return records;
	}

	createDecisionFromInput(input: DecisionInput, autoCommit?: boolean) {
		return this.withCreateLock(() => this.allocateDecision(input, autoCommit));
	}
	private async allocateDecision(input: DecisionInput, autoCommit?: boolean, sourceQuestion?: DecisionSource) {
		if (typeof input.title !== "string" || !input.title.trim())
			throw new RecordRefusedError("Decision title is required.");
		const status = documentDecisionStatus("decision", input.status) ?? "proposed";
		const date = formatUtcTimestamp();
		const rawContent = input.content ?? "";
		if (typeof rawContent !== "string") throw new RecordRefusedError("Invalid decision content.");
		const sections = getDecisionSections(rawContent);
		for (const key of DECISION_SECTION_KEYS)
			if (input[key] !== undefined && typeof input[key] !== "string")
				throw new RecordRefusedError(`Invalid decision section: ${key}`);
		const id = await generateNextDecisionId(this);
		const record: Decision = {
			id,
			title: input.title.trim(),
			type: "decision",
			date,
			createdDate: date,
			status,
			decisionStatus: status,
			sourceQuestion,
			rawContent,
			context: input.context ?? sections.context ?? "",
			decision: input.decision ?? sections.decision ?? "",
			consequences: input.consequences ?? sections.consequences ?? "",
			alternatives: input.alternatives ?? sections.alternatives ?? "",
		};
		const saved = await this.fs.saveDecision(record);
		if (await this.shouldAutoCommit(autoCommit))
			await this.commitWrittenFile(`backlog: Add decision ${id}`, [], this.fs.decisionFilePath(saved));
		return saved;
	}

	async supersedeWithNewDecision(id: string, input: DecisionInput) {
		return this.withCreateLock(async () => {
			const row = resolveDecision(await this.allDecisions(true), id);
			assertRecordRevision("Decision", row, input.expectedRevision);
			if (
				!decisionReferenceKey(row.id) ||
				row.archived ||
				row.status === "rejected" ||
				row.status === "superseded" ||
				row.supersededBy
			)
				throw new RecordRefusedError("Choose an active proposed or accepted independent decision.");
			if (input.status === "rejected") throw new RecordRefusedError("A rejected decision cannot be a replacement.");
			const successor = await this.allocateDecision({ ...input, status: input.status ?? "accepted" }, false);
			const path = this.fs.decisionFilePath(successor);
			let superseded: Decision;
			try {
				superseded = await this.fs.saveDecision({
					...row,
					status: "superseded",
					decisionStatus: "superseded",
					supersededBy: successor.id,
					updatedDate: formatUtcTimestamp(),
				});
			} catch (error) {
				await unlink(path);
				throw error;
			}
			if (await this.shouldAutoCommit())
				await this.commitWrittenFile(`backlog: Supersede ${row.id} with ${successor.id}`, [], path, [
					this.fs.decisionFilePath(row),
				]);
			return { superseded, successor, createdSuccessor: true };
		});
	}

	editDecision(id: string, input: DecisionInput, autoCommit?: boolean) {
		return this.withCreateLock(async () => {
			const records = await this.allDecisions(true);
			const row = resolveDecision(records, id);
			if (!decisionReferenceKey(row.id))
				throw new RecordRefusedError("Migrate this legacy document before editing its sections.");
			assertRecordRevision("Decision", row, input.expectedRevision);
			if (row.archived) throw new RecordRefusedError("Archived decisions are read-only.");
			const next = { ...row };
			if (input.title !== undefined) {
				if (typeof input.title !== "string" || !input.title.trim())
					throw new RecordRefusedError("Decision title is required.");
				next.title = input.title.trim();
			}
			for (const key of DECISION_SECTION_KEYS) {
				const value = input[key];
				if (value === undefined) continue;
				if (typeof value !== "string") throw new RecordRefusedError(`Invalid decision section: ${key}`);
				next[key] = value;
			}
			if (input.status !== undefined)
				next.status = next.decisionStatus = documentDecisionStatus("decision", input.status) ?? "proposed";
			if (input.supersededBy !== undefined) {
				if (typeof input.supersededBy !== "string") throw new RecordRefusedError("Invalid replacement decision.");
				next.supersededBy = undefined;
				let target = input.supersededBy.trim();
				const seen = new Set([row.id]);
				while (target) {
					const other = resolveDecision(records, target);
					if (seen.has(other.id))
						throw new RecordRefusedError("Replacement decision cannot create a cycle or refer to itself.");
					if (!next.supersededBy && (row.status === "rejected" || other.status === "rejected"))
						throw new RecordRefusedError("Rejected decisions cannot be superseded or used as replacements.");
					if (!next.supersededBy && (other.archived || !decisionReferenceKey(other.id)))
						throw new RecordRefusedError("Choose an active independent decision.");
					seen.add(other.id);
					next.supersededBy ??= other.id;
					target = other.supersededBy ?? "";
				}
			}
			if (next.supersededBy && input.supersededBy !== undefined) next.status = next.decisionStatus = "superseded";
			if (input.status !== undefined && next.status !== "superseded") next.supersededBy = undefined;
			if (JSON.stringify(next) === JSON.stringify(row)) return row;
			next.updatedDate = formatUtcTimestamp();
			const saved = await this.fs.saveDecision(next);
			if (await this.shouldAutoCommit(autoCommit))
				await this.commitWrittenFile(`backlog: Edit decision ${row.id}`, [], this.fs.decisionFilePath(saved));
			return saved;
		});
	}

	async moveDecision(id: string, archive: boolean, expectedRevision?: string) {
		return this.withCreateLock(async () => {
			const row = resolveDecision(await this.allDecisions(true), id);
			if (!decisionReferenceKey(row.id)) throw new RecordRefusedError("Migrate this legacy document first.");
			assertRecordRevision("Decision", row, expectedRevision);
			if (Boolean(row.archived) === archive)
				throw new RecordRefusedError(archive ? "Decision already archived." : "Decision is not archived.");
			const moved = { ...row, archived: archive };
			const from = this.fs.decisionFilePath(row);
			const to = this.fs.decisionFilePath(moved);
			await this.moveRecordFile(from, to, () => new RecordRefusedError("Decision destination already exists."));
			if (await this.shouldAutoCommit())
				await this.commitWrittenFile(`backlog: ${archive ? "Archive " : "Restore "}${row.id}`, [from], to);
			return moved;
		});
	}

	async deleteDecision(id: string, expectedRevision?: string) {
		const inspect = async () => {
			const records = await this.allDecisions(true);
			const row = resolveDecision(records, id);
			if (!decisionReferenceKey(row.id) || !row.archived)
				throw new RecordRefusedError("Archive the independent decision before deleting it.");
			assertRecordRevision("Decision", row, expectedRevision);
			const resolve = decisionIndex(records, this.fs.backlogDirName);
			return { row, records, resolve };
		};
		return this.withVacatedIdCleanup(
			{ id, kind: "decision" },
			id,
			async (cleanup) => {
				const { row, records, resolve } = await inspect();
				const linked = records.filter((d) => d.supersededBy && resolve(d.supersededBy) === row);
				if (linked.some((other) => !decisionReferenceKey(other.id)))
					throw new RecordRefusedError("Migrate linked legacy decisions before deleting this decision.");
				const path = this.fs.decisionFilePath(row);
				if (getRecordRevision(await Bun.file(path).text()) !== row.revision)
					throw new RecordChangedError("Decision", id);
				const written = await this.writeVacatedIdCleanup(cleanup);
				for (const other of linked) {
					await this.fs.saveDecision({ ...other, supersededBy: undefined, updatedDate: formatUtcTimestamp() });
					written.filePaths.push(this.fs.decisionFilePath(other));
				}
				await unlink(path);
				if (await this.shouldAutoCommit()) {
					const paths = [path, this.fs.decisionFilePath({ ...row, archived: false }), ...written.filePaths];
					for (const file of paths) await this.stageChangedPath(file);
					await this.git.commitFiles(`backlog: Delete ${row.id}`, paths);
				}
				return { id: row.id, tasks: written.cleanedTaskIds, decisions: linked.map((d) => d.id) };
			},
			async () => {
				const { row, resolve } = await inspect();
				return decisionLinkChange((value) => (resolve(value) === row ? "" : undefined));
			},
		);
	}

	async migrateDecisions(expected?: string) {
		const plan = await migrationPlan(this);
		if (expected === undefined) return plan.preview;
		if (expected !== plan.preview.revision) throw new RecordRefusedError("Migration changed. Preview again.");
		const id = "decision-migration";
		return this.withVacatedIdCleanup(
			{ id, kind: "decision" },
			id,
			async (cleanup) => {
				const apply = async () => {
					const checked = await migrationPlan(this);
					if (expected !== checked.preview.revision) throw new RecordRefusedError("Migration changed. Preview again.");
					const sources: string[] = [];
					const created: string[] = [];
					const backups = new Map<string, string>();
					const originals = new Map<string, string>();
					let tasksStarted = false;
					for (const task of vacatedIdCleanupTargets(cleanup))
						if (task.filePath) backups.set(task.filePath, await Bun.file(task.filePath).text());
					let paths: string[] = [];
					try {
						for (const { doc, record } of checked.records) {
							const file = this.fs.documentFilePath(doc);
							const content = await Bun.file(file).text();
							if (getRecordRevision(content) !== doc.revision) throw new RecordChangedError("Document", doc.id);
							const saved = await this.fs.saveDecision(record, content);
							sources.push(file);
							created.push(this.fs.decisionFilePath(saved));
							originals.set(file, content);
						}
						tasksStarted = true;
						paths = (await this.writeVacatedIdCleanup(cleanup)).filePaths;
						for (const file of sources) {
							const content = originals.get(file);
							if (content === undefined || (await Bun.file(file).text()) !== content)
								throw new RecordChangedError("Document", file);
							await unlink(file);
							backups.set(file, content);
						}
					} catch (error) {
						if (tasksStarted) for (const [file, content] of backups) await Bun.write(file, content);
						for (const file of created) await unlink(file);
						throw error;
					}
					for (const { doc } of checked.records)
						if (doc.path && !doc.archived) this.contentStore?.removeDocument(doc.path);
					if (created.length && (await this.shouldAutoCommit())) {
						const files = [...sources, ...created, ...paths];
						for (const file of files) await this.stageChangedPath(file);
						await this.git.commitFiles("backlog: Migrate decision documents", files);
					}
					return { ...checked.preview, applied: true };
				};
				const locked = plan.records.reduceRight<typeof apply>(
					(run, { doc }) =>
						() =>
							this.fs.withDocumentLock(doc.id, run),
					apply,
				);
				return locked();
			},
			async () => plan.change,
		);
	}

	/** A decision owns its source link. No second write or change to the task's revision is needed. */
	async promoteTaskAnswer(
		taskId: string,
		index: number,
		edits: PromoteAnswerInput = {},
		autoCommit?: boolean,
	): Promise<Decision> {
		if (!Number.isSafeInteger(index) || index < 1)
			throw new RecordRefusedError("Question number must be a positive integer.");
		const task = await this.loadWorkingCopyTask(taskId, true);
		if (!task) throw new RecordRefusedError(`Task not found: ${taskId}`);
		return this.fs.withTaskLock(task, () =>
			this.withCreateLock(async () => {
				const current = await this.loadWorkingCopyTask(taskId, true);
				if (!current || isReadOnlyTask(current)) throw new RecordRefusedError(`Task not found: ${taskId}`);
				assertRecordRevision("Task", current, edits.expectedRevision);
				const question = current.questions?.find((q) => q.index === index);
				if (!question?.answer)
					throw new RecordRefusedError(`${current.id} Q${index} needs an answer before it can become a decision.`);
				const docs = await this.allDecisions(true);
				const matches = docs.filter((doc) => fromAnswer(doc, current, question));
				if (matches.length > 1) throw new RecordRefusedError(`Multiple decisions refer to ${current.id} Q${index}.`);
				if (matches[0]) {
					resolveDecision(docs, matches[0].id);
					return matches[0];
				}
				const title = edits.title ?? question.body.split("\n")[0]?.slice(0, 120);
				const decision = edits.decision ?? question.answer.body;
				if (typeof title !== "string" || !title.trim() || typeof decision !== "string" || !decision.trim()) {
					throw new RecordRefusedError("A decision title and text are required.");
				}
				return this.allocateDecision({ title, context: question.body, decision: decision.trim() }, autoCommit, {
					taskId: current.id,
					index,
					askedAt: question.createdDate,
				});
			}),
		);
	}

	/**
	 * Change a document in the docs folder. An archived document is read-only: the update is refused
	 * with `DocumentArchivedError` and no file is written. The CLI, MCP and the web save all update
	 * through this method, so they refuse with that one message.
	 */
	async updateDocumentFromInput(input: DocumentUpdateInput, autoCommit?: boolean): Promise<Document> {
		if (input.clearContent === true && input.content !== undefined) {
			throw new Error("Cannot combine --clear-content (clearContent) with --content (content).");
		}
		const update = () =>
			this.fs.withDocumentLock(input.id, async () => {
				const existingDoc = await this.getDocument(input.id);
				if (!existingDoc) {
					throw new Error(documentNotFoundMessage(input.id));
				}
				if (existingDoc.archived) {
					throw new DocumentArchivedError(existingDoc.id);
				}

				assertRecordRevision("Document", existingDoc, input.expectedRevision);
				const normalizedTitle = input.title?.trim();
				if (input.title !== undefined && !normalizedTitle) {
					throw new Error("Document title cannot be empty.");
				}

				const tags = input.tags !== undefined ? normalizeStringList(input.tags) : existingDoc.tags;
				const type = normalizeDocumentTypeInput(input.type) ?? existingDoc.type;
				const subPath =
					input.path === undefined
						? getDocumentSubPathFromRelativePath(existingDoc.path)
						: normalizeDocumentSubPath(input.path);
				const updatedDoc: Document = {
					...existingDoc,
					id: normalizeDocumentId(existingDoc.id),
					title: normalizedTitle ?? existingDoc.title,
					type,
					sourceQuestion: type === "decision" ? existingDoc.sourceQuestion : undefined,
					...(await this.decisionMetadata(existingDoc.id, type, input, existingDoc)),
					rawContent: input.clearContent === true ? "" : (input.content ?? existingDoc.rawContent),
					updatedDate: formatUtcTimestamp(),
					tags: tags && tags.length > 0 ? tags : undefined,
				};

				await this.createDocument(updatedDoc, autoCommit, subPath);
				const saved = (await this.getDocument(existingDoc.id)) ?? updatedDoc;
				if (existingDoc.path && existingDoc.path !== saved.path) this.contentStore?.removeDocument(existingDoc.path);
				this.contentStore?.addDocument(saved);
				return saved;
			});
		// Serialize new links, including concurrent A → B and B → A requests.
		return input.supersededBy !== undefined ? this.withCreateLock(update) : update();
	}

	/**
	 * Move a document out of the docs folder into the document archive, under the same
	 * path. From then on it cannot be changed, and lists and search leave it out. See
	 * {@link moveDocument} for what the move keeps and when it is refused.
	 */
	async archiveDocument(id: string, autoCommit?: boolean): Promise<DocumentChangeResult | null> {
		return await this.moveDocument(id, "archive", autoCommit);
	}

	/**
	 * Move an archived document back to its folder, under the path it has in the archive.
	 * It is then a record like any other. See {@link moveDocument}.
	 */
	async restoreDocument(id: string, autoCommit?: boolean): Promise<DocumentChangeResult | null> {
		return await this.moveDocument(id, "restore", autoCommit);
	}

	/**
	 * The one move behind document archive and restore. `archive` moves the document file
	 * from the docs folder to the document archive; `restore` moves it back. The path
	 * under the folder stays the same. The file is moved as it is and not rewritten, so the record
	 * keeps its ID, and a file that is a symbolic link stays a link to the same file. No task or
	 * draft is changed: the result names the ones whose `documentation` list names the path the file
	 * left.
	 *
	 * Returns null when no document claims the ID. An ID that several files claim throws
	 * `AmbiguousIdError`. Every refusal is a `RecordRefusedError` with nothing moved: the record is
	 * already where the move would take it, or a file is already at the destination path.
	 */
	private async moveDocument(
		id: string,
		direction: "archive" | "restore",
		autoCommit?: boolean,
	): Promise<DocumentChangeResult | null> {
		return await this.fs.withDocumentLock(id, async () => {
			const record = await this.loadDocumentForChange(id, direction);
			if (!record) return null;
			// Everything that only reads comes before the move: a config or a task file that cannot be
			// read then stops the command while the record is still where it was.
			const commitMove = await this.shouldAutoCommit(autoCommit);
			const listedAsDocumentationBy = await this.listRecordsDocumenting([this.fs.documentProjectPath(record)]);

			const movedRecord = direction === "archive" ? { ...record, archived: true } : withoutArchivedFlag(record);
			const fromPath = this.fs.documentFilePath(record);
			const toPath = this.fs.documentFilePath(movedRecord);
			await this.moveRecordFile(
				fromPath,
				toPath,
				() => new DocumentFileExistsError(record.id, direction, this.fs.documentProjectPath(movedRecord)),
			);
			// Lists and search read the content store, which holds the records of each folder. Without
			// this, a long-running server would show the old state until its file watcher noticed.
			if (direction === "archive") {
				if (record.path) this.contentStore?.removeDocument(record.path);
			} else {
				this.contentStore?.addDocument(movedRecord);
			}

			if (commitMove) {
				// The file is moved from here on. A commit that fails says so, so that nobody runs the
				// move a second time.
				try {
					const repoRoot = await this.git.stageFileMove(fromPath, toPath);
					await this.git.commitFiles(documentCommitSubject(direction, record.id), [fromPath, toPath], repoRoot);
				} catch (error) {
					const failure = documentNotCommittedError(direction, record.id, error);
					// The browser archives documents, as it archives tasks. The tag tells it the
					// record moved, so the page treats it as archived instead of offering the archive again.
					throw direction === "archive" ? markRecordAlreadyMoved(failure, "archiveState") : failure;
				}
			}
			return { id: record.id, listedAsDocumentationBy };
		});
	}

	/**
	 * Permanently remove an archived document. Its file is removed, and a file that is a
	 * symbolic link is removed as a link; the file it points to stays. The ID is then free again,
	 * unless another file of this checkout or a committed file on a branch still claims it. No task
	 * or draft is changed: the result names the ones whose `documentation` list names the removed
	 * file, by its path in the archive or by the path it had before it was archived.
	 *
	 * Returns null when no document claims the ID. An ID that several files claim throws
	 * `AmbiguousIdError`. A record that is not archived is refused with
	 * `DocumentNotArchivedError` and nothing is removed.
	 */
	async deleteDocument(id: string, autoCommit?: boolean): Promise<DocumentChangeResult | null> {
		return await this.fs.withDocumentLock(id, async () => {
			const record = await this.loadDocumentForChange(id, "delete");
			if (!record) return null;
			// Everything that only reads comes before the removal, as for a move.
			const commitRemoval = await this.shouldAutoCommit(autoCommit);
			const activeRecord = withoutArchivedFlag(record);
			const activePath = this.fs.documentFilePath(activeRecord);
			const listedAsDocumentationBy = await this.listRecordsDocumenting(
				[this.fs.documentProjectPath(record), this.fs.documentProjectPath(activeRecord)],
				documentIdKey(record.id),
			);

			const removedPath = await this.fs.removeArchivedDocumentFile(record);

			if (commitRemoval) {
				// An archive made without a commit can leave the active-path deletion pending.
				const changedPaths = [removedPath, activePath];
				try {
					for (const path of changedPaths) await this.stageChangedPath(path);
					await this.git.commitFiles(documentCommitSubject("delete", record.id), changedPaths);
				} catch (error) {
					throw documentNotCommittedError("delete", record.id, error);
				}
			}
			return { id: record.id, listedAsDocumentationBy };
		});
	}

	/**
	 * The document an ID names, for archive, restore or delete. Null when no document claims the ID.
	 * Archive needs an active document; restore and delete need an archived one. Refuse a document
	 * in the wrong state before any file is changed.
	 */
	private async loadDocumentForChange(id: string, operation: DocumentOperation): Promise<Document | null> {
		const record = await this.getDocument(id);
		if (!record) return null;
		if (operation === "archive" && record.archived) throw new DocumentArchivedError(record.id);
		if (operation !== "archive" && !record.archived) {
			throw new DocumentNotArchivedError(record.id, operation);
		}
		return record;
	}

	/** Moves only invalidate old paths. A permanent deletion also invalidates IDs in both fields. */
	private async listRecordsDocumenting(projectPaths: readonly string[], deletedId?: string | null): Promise<string[]> {
		// Drafts are read file by file: one damaged draft must not hide the drafts that name the file.
		const [tasks, archivedTasks, drafts, archivedDrafts] = await Promise.all([
			this.fs.listTasks(),
			this.fs.listArchivedTasks(),
			this.fs.listHealthyDrafts(),
			this.fs.listHealthyDrafts({ archived: true }),
		]);
		const namesFile = (entry: string) =>
			projectPaths.some((path) => documentationEntryNamesFile(entry.replaceAll("\\", "/"), path));
		const ids = [...tasks, ...archivedTasks, ...drafts, ...archivedDrafts]
			.filter((record) =>
				[...(record.documentation ?? []), ...(record.references ?? [])].some(
					(entry) => namesFile(entry) || (deletedId && documentReferenceKey(entry) === deletedId),
				),
			)
			.map((record) => record.id);
		return [...new Set(ids)];
	}

	async listTasksWithMetadata(
		includeBranchMeta = false,
		filesystem = this.fs,
		git = this.git,
	): Promise<Array<Task & { lastModified?: Date; branch?: string }>> {
		const tasks = await filesystem.listTasks({ summary: true });
		return await Promise.all(
			tasks.map(async (task) => {
				const filePath = task.filePath ?? (await getTaskPath(task.id, { filesystem }));

				if (filePath) {
					const bunFile = Bun.file(filePath);
					const stats = await bunFile.stat();
					return {
						...task,
						lastModified: new Date(stats.mtime),
						// Only include branch if explicitly requested
						...(includeBranchMeta && {
							branch: (await git.getFileLastModifiedBranch(filePath)) || undefined,
						}),
					};
				}
				return task;
			}),
		);
	}

	/**
	 * Open a file in the configured editor with minimal interference
	 * @param filePath - Path to the file to edit
	 * @param screen - Optional blessed screen to suspend (for TUI contexts)
	 */
	async editTaskInTui(taskId: string, screen: BlessedScreen, selectedTask?: Task): Promise<TuiTaskEditResult> {
		const verifyCheckout = await this.fs.checkoutGuard();
		const contextualTask = selectedTask && taskIdsEqual(selectedTask.id, taskId) ? selectedTask : undefined;

		if (contextualTask && isReadOnlyTask(contextualTask)) {
			return { changed: false, task: contextualTask, reason: "read_only" };
		}

		let resolvedTask: Task | null | undefined = contextualTask ?? (await this.getTask(taskId));
		if (!resolvedTask) {
			try {
				resolvedTask = await this.fs.loadDraft(taskId);
			} catch (error) {
				if (isAmbiguousIdError(error)) {
					return { changed: false, reason: "ambiguous" };
				}
				throw error;
			}
		}
		if (!resolvedTask) {
			return { changed: false, reason: "not_found" };
		}
		if (isReadOnlyTask(resolvedTask)) {
			return { changed: false, task: resolvedTask, reason: "read_only" };
		}

		const draftsDir = await this.fs.getDraftsDir();
		const selectedFilePath = resolvedTask.filePath;

		let taskFilePath: string | null = null;
		let draftFilePath: string | null = null;
		let editableTask: Task;

		if (selectedFilePath !== undefined && dirname(selectedFilePath) === draftsDir) {
			// The row's home directory decides its store before any task lookup: a project whose
			// task prefix is "draft" can hold task ids identical to draft ids, so resolving by id
			// first would silently target the task file instead of the selected draft row. The
			// validated reference binds the editor session to this exact file — but a numeric
			// identity shared with another file stays ambiguous and must fail closed here too.
			let validated: Awaited<ReturnType<FileSystem["draftReferenceFromPath"]>>;
			try {
				validated = await this.fs.draftReferenceFromPath(selectedFilePath);
			} catch (error) {
				return {
					changed: false,
					task: resolvedTask,
					reason: error instanceof DraftParseError ? "unreadable" : "identity_conflict",
				};
			}
			const selectedDuplicates = findDuplicateDraftFilenameGroups(await this.fs.listDraftFilenames()).find((group) =>
				group.includes(basename(selectedFilePath)),
			);
			if (selectedDuplicates) {
				return { changed: false, task: resolvedTask, reason: "ambiguous" };
			}
			editableTask = validated.task;
			draftFilePath = validated.filePath;
		} else {
			const localTask = await this.fs.loadTask(resolvedTask.id);
			editableTask = localTask ?? resolvedTask;

			taskFilePath = await getTaskPath(editableTask.id, this);
			if (!taskFilePath) {
				const rowFilePath = editableTask.filePath;
				if (rowFilePath !== undefined && dirname(rowFilePath) === draftsDir) {
					let validatedRow: Awaited<ReturnType<FileSystem["draftReferenceFromPath"]>>;
					try {
						validatedRow = await this.fs.draftReferenceFromPath(rowFilePath);
					} catch (error) {
						return {
							changed: false,
							task: editableTask,
							reason: error instanceof DraftParseError ? "unreadable" : "identity_conflict",
						};
					}
					const rowDuplicates = findDuplicateDraftFilenameGroups(await this.fs.listDraftFilenames()).find((group) =>
						group.includes(basename(rowFilePath)),
					);
					if (rowDuplicates) {
						return { changed: false, task: editableTask, reason: "ambiguous" };
					}
					draftFilePath = validatedRow.filePath;
				} else {
					const resolvedReference = await this.fs.resolveDraftReference(editableTask.id);
					if (!resolvedReference) {
						return { changed: false, task: editableTask, reason: "not_found" };
					}
					editableTask = resolvedReference.task;
					draftFilePath = resolvedReference.filePath;
				}
			}
		}

		const filePath = taskFilePath ?? draftFilePath;
		if (!filePath) {
			return { changed: false, task: editableTask, reason: "not_found" };
		}
		// Re-reading through the validation authority keeps the editor session honest. Parse or
		// read failures and genuine identity conflicts are reported as distinct outcomes. The
		// known on-disk path is attached to reloaded tasks so contentStore publication works.
		const reloadTaskAfterEdit = async (path: string): Promise<{ task: Task } | { failure: "unreadable" }> => {
			try {
				const content = await Bun.file(path).text();
				const reparsed = normalizeTaskIdentity(parseTask(content));
				return { task: { ...reparsed, filePath: path } };
			} catch {
				return { failure: "unreadable" };
			}
		};

		let beforeContent: string;
		try {
			beforeContent = await Bun.file(filePath).text();
		} catch {
			return { changed: false, task: editableTask, reason: "not_found" };
		}

		await verifyCheckout();
		const opened = await this.openEditor(filePath, screen);
		await verifyCheckout();
		if (!opened) {
			return { changed: false, task: editableTask, reason: "editor_failed" };
		}

		let afterContent: string;
		try {
			afterContent = await Bun.file(filePath).text();
		} catch {
			return { changed: false, task: editableTask, reason: "not_found" };
		}

		if (afterContent === beforeContent) {
			if (!taskFilePath) {
				try {
					return { changed: false, task: (await this.fs.draftReferenceFromPath(filePath)).task };
				} catch (error) {
					return {
						changed: false,
						task: editableTask,
						reason: error instanceof DraftParseError ? "unreadable" : "identity_conflict",
					};
				}
			}
			const outcome = await reloadTaskAfterEdit(taskFilePath);
			if ("failure" in outcome) {
				return { changed: false, task: editableTask, reason: outcome.failure };
			}
			return { changed: false, task: outcome.task };
		}

		const now = formatUtcTimestamp();

		const stampEditorChanges = () => {
			const stamped = upsertTaskUpdatedDate(afterContent, now);
			let previous: Task;
			let next: Task;
			try {
				previous = parseTask(beforeContent);
				next = parseTask(afterContent);
			} catch {
				return stamped;
			}
			if (previous.workflowHistoryError || next.workflowHistoryError || !taskIdsEqual(previous.id, next.id))
				return stamped;
			const editedHistory = next.workflowHistory;
			recordWorkflowChange(previous, next, taskFilePath ? "edit" : "draft");
			if (JSON.stringify(editedHistory) === JSON.stringify(next.workflowHistory)) return stamped;
			// Only replace the managed history. The editor owns all other YAML and the exact body.
			const header = stringifyFrontmatter("", { workflow_history: next.workflowHistory }, stamped).trimEnd();
			const lineEnding = stamped.includes("\r\n") ? "\r\n" : "\n";
			return stamped.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, () => header.replace(/\r?\n/g, lineEnding));
		};

		if (!taskFilePath) {
			// Draft close: hold the draft lock around the write+validate window so a concurrent
			// edit cannot interleave with the save. The lock is never held across the interactive
			// editor itself; contention detected inside fails fast and leaves the user's saved
			// content on disk untouched. Identity or parse problems keep their distinct reasons.
			const canonicalId = extractDraftIdFromFilename(basename(filePath)) ?? "";
			try {
				return await this.fs.withDraftLock({ filePath, canonicalId }, async () => {
					const currentOnDisk = await Bun.file(filePath).text();
					if (currentOnDisk !== afterContent) {
						throw newTaskLockError(canonicalId);
					}
					await verifyCheckout();
					await Bun.write(filePath, stampEditorChanges());
					const validated = await this.fs.draftReferenceFromPath(filePath);
					return { changed: true, task: validated.task };
				});
			} catch (error) {
				if (error instanceof DraftParseError) {
					return { changed: false, task: editableTask, reason: "unreadable" };
				}
				if (error instanceof DraftIdentityError) {
					return { changed: false, task: editableTask, reason: "identity_conflict" };
				}
				throw error;
			}
		}

		const outcome = await this.fs.withTaskLock(editableTask, async () => {
			if ((await Bun.file(filePath).text()) !== afterContent) throw newTaskLockError(editableTask.id);
			await verifyCheckout();
			await Bun.write(filePath, stampEditorChanges());
			return reloadTaskAfterEdit(taskFilePath);
		});
		if ("failure" in outcome) {
			return { changed: false, task: editableTask, reason: outcome.failure };
		}
		const refreshedTask = outcome.task;
		if (this.contentStore && refreshedTask) {
			this.contentStore.upsertTask(refreshedTask);
		}

		return {
			changed: true,
			task: refreshedTask ?? { ...editableTask, updatedDate: now },
		};
	}

	async openEditor(filePath: string, screen?: BlessedScreen): Promise<boolean> {
		const config = await this.fs.loadConfig();

		// If no screen provided, use simple editor opening
		if (!screen) {
			return await openInEditor(filePath, config);
		}

		const program = screen.program;

		// screen.leave() turns mouse reporting off and screen.enter() does not turn it back on, so
		// remember whether it was on and restore it once the editor has closed.
		const mouseWasEnabled = program.mouseEnabled === true;

		// Leave alternate screen buffer FIRST
		screen.leave();

		// Reset keypad/cursor mode using terminfo if available
		if (typeof program.put?.keypad_local === "function") {
			program.put.keypad_local();
			if (typeof program.flush === "function") {
				program.flush();
			}
		}

		// Send escape sequences directly as reinforcement
		// ESC[0m   = Reset all SGR attributes (fixes white background in nano)
		// ESC[?25h = Show cursor (ensure cursor is visible)
		// ESC[?1l  = Reset DECCKM (cursor keys send CSI sequences)
		// ESC>     = DECKPNM (numeric keypad mode)
		const fs = await import("node:fs");
		fs.writeSync(1, "\u001b[0m\u001b[?25h\u001b[?1l\u001b>");

		// Pause the terminal AFTER leaving alt buffer (disables raw mode, releases terminal)
		const resume = typeof program.pause === "function" ? program.pause() : undefined;
		try {
			return await openInEditor(filePath, config);
		} finally {
			// Resume terminal state FIRST (re-enables raw mode)
			if (typeof resume === "function") {
				resume();
			}
			// Re-enter alternate screen buffer
			screen.enter();
			if (mouseWasEnabled) {
				program.enableMouse();
			}
			// Restore application cursor mode
			if (typeof program.put?.keypad_xmit === "function") {
				program.put.keypad_xmit();
				if (typeof program.flush === "function") {
					program.flush();
				}
			}
			// Full redraw
			screen.render();
		}
	}

	/**
	 * Load and process all tasks with the same logic as CLI overview
	 * This method extracts the common task loading logic for reuse
	 */
	async loadAllTasksForStatistics(progressCallback?: (msg: string) => void): Promise<{
		tasks: Task[];
		drafts: Task[];
		statuses: string[];
		priorities: string[];
		ambiguousIds: ReadonlySet<string>;
	}> {
		const snapshot = await this.loadTaskCorpusSnapshot(progressCallback);
		const config = snapshot.config;
		const statuses = (config?.statuses || DEFAULT_STATUSES) as string[];
		const priorities = config?.priorities ?? [];
		if (!snapshot.identityIndex) throw new Error("Task corpus identity index was not initialized");
		const tasks = snapshot.identityIndex.getTasks(true);

		// Load drafts
		progressCallback?.("Loading drafts...");
		const drafts = await this.fs.listDrafts();

		return { tasks, drafts, statuses, priorities, ambiguousIds: snapshot.identityIndex.getContestedIds() };
	}

	/**
	 * Load all tasks with cross-branch support
	 * This is the single entry point for loading tasks across all interfaces
	 */
	async loadTasks(
		progressCallback?: (msg: string) => void,
		abortSignal?: AbortSignal,
		options?: { includeArchived?: boolean },
	): Promise<Task[]> {
		return (
			await this.loadTasksWithStableBranchSnapshot({
				progressCallback,
				abortSignal,
				includeArchived: options?.includeArchived,
			})
		).tasks;
	}

	private async loadTaskCorpusSnapshot(
		progressCallback?: (message: string) => void,
		options?: { publishSharedState?: boolean },
	): Promise<TaskCorpusSnapshot> {
		return await this.loadTasksWithStableBranchSnapshot({
			progressCallback,
			includeArchived: true,
			visibleArchived: false,
			publishSharedState: options?.publishSharedState,
		});
	}

	/**
	 * The ContentStore's corpus loader. By default its result becomes the shared cross-branch
	 * state; pass { publish: false } for a throwaway load (e.g. resolving one task's identity)
	 * whose result must not be installed on the store's behalf.
	 */
	private async loadContentStoreCorpus(
		progressCallback?: (message: string) => void,
		options?: { publish?: boolean },
	): Promise<TaskCorpusSnapshot> {
		if (Object.hasOwn(this, "loadTasks")) {
			const [activeTasks, archivedTasks, config] = await Promise.all([
				this.loadTasks(progressCallback),
				this.fs.listArchivedTasks(),
				this.fs.loadConfig(),
			]);
			const identityIndex = await this.buildTaskIdentityIndex(
				activeTasks,
				archivedTasks,
				[],
				config?.statuses ?? [...DEFAULT_STATUSES],
				config?.taskResolutionStrategy ?? "most_progressed",
			);
			return {
				tasks: identityIndex.getTasks(false),
				activeTasks,
				archivedTasks,
				identityIndex,
				branchStateEntries: [],
				config,
			};
		}
		return await this.loadTaskCorpusSnapshot(progressCallback, { publishSharedState: options?.publish ?? true });
	}

	private async loadTasksWithStableBranchSnapshot(
		options: TaskCorpusLoadOptions,
		snapshotAttempt = 0,
		retrySnapshot?: ActiveBranchSnapshot,
	): Promise<TaskCorpusSnapshot> {
		const { progressCallback, abortSignal } = options;
		const generation = this.projectGeneration;
		const filesystem = this.fs;
		const git = this.git;
		const branchTaskLoader = this.branchTaskLoader;
		const projectRoot = filesystem.rootDir;
		const backlogRoot = filesystem.backlogDir;
		const projectChanged = () =>
			generation !== this.projectGeneration ||
			filesystem !== this.fs ||
			git !== this.git ||
			branchTaskLoader !== this.branchTaskLoader ||
			projectRoot !== this.fs.rootDir ||
			backlogRoot !== filesystem.backlogDir;
		const retryForCurrentProject = async (nextSnapshot?: ActiveBranchSnapshot) => {
			if (snapshotAttempt >= 2) {
				throw new Error("Project root or active branch refs kept changing while tasks were loading");
			}
			return await this.loadTasksWithStableBranchSnapshot(options, snapshotAttempt + 1, nextSnapshot);
		};

		const config = await filesystem.loadConfig();
		if (projectChanged()) return await retryForCurrentProject();
		git.setConfig(config);
		// A cancelled load must not wait out the fetch timeout before noticing.
		if (abortSignal?.aborted) {
			throw new Error("Loading cancelled");
		}
		await this.refreshRemoteRefsForTaskRead(config, git, { force: options.forceRemoteRefresh });
		if (projectChanged()) return await retryForCurrentProject();
		const settingsKey = JSON.stringify(this.getActiveBranchSettings(config, filesystem));
		const snapshotBefore =
			retrySnapshot?.settingsKey === settingsKey
				? retrySnapshot
				: await this.getActiveBranchSnapshot(config, generation, filesystem, git);
		if (projectChanged()) return await retryForCurrentProject();
		const statuses = config?.statuses || [...DEFAULT_STATUSES];
		const resolutionStrategy = config?.taskResolutionStrategy || "most_progressed";
		const includeArchived = options.includeArchived ?? false;
		const shouldLoadBranches = config?.checkActiveBranches !== false && config?.filesystemOnly !== true;

		// Check for cancellation
		if (abortSignal?.aborted) {
			throw new Error("Loading cancelled");
		}

		// Load local filesystem tasks first (needed for optimization)
		const [localTasks, archivedTasks] = await Promise.all([
			this.listTasksWithMetadata(false, filesystem, git),
			filesystem.listArchivedTasks({ summary: true }),
		]);
		if (projectChanged()) return await retryForCurrentProject();

		// Check for cancellation
		if (abortSignal?.aborted) {
			throw new Error("Loading cancelled");
		}

		// Load tasks from remote branches and other local branches in parallel
		// Skip entirely when cross-branch scanning is disabled
		const branchStateEntries: BranchTaskStateEntry[] = [];
		let branchLoadComplete = true;

		let backlogDir: string | null = null;
		if (shouldLoadBranches) {
			progressCallback?.(getTaskLoadingMessage(config));
			backlogDir = filesystem.backlogDirName;
			const branchLoad = await branchTaskLoader.load(
				snapshotBefore.branchTips,
				config,
				localTasks,
				includeArchived,
				backlogDir,
				progressCallback,
				snapshotBefore.currentBranch,
			);
			branchStateEntries.push(...branchLoad.entries);
			branchLoadComplete = branchLoad.complete;
			if (projectChanged()) return await retryForCurrentProject();
		}

		// Check for cancellation after loading
		if (abortSignal?.aborted) {
			throw new Error("Loading cancelled");
		}

		// Check for cancellation before identity resolution
		if (abortSignal?.aborted) {
			throw new Error("Loading cancelled");
		}

		if (shouldLoadBranches) {
			progressCallback?.("Applying latest task states from branch scans...");
		}
		const identityIndex = await this.buildTaskIdentityIndex(
			localTasks,
			archivedTasks,
			branchStateEntries,
			statuses,
			resolutionStrategy,
			undefined,
			filesystem,
			git,
		);
		if (projectChanged()) return await retryForCurrentProject();
		const filteredTasks = identityIndex.getTasks(options.visibleArchived ?? includeArchived);

		// This read must begin after this scan finishes. Reusing an unrelated
		// in-flight pre-scan snapshot could otherwise publish a generation that
		// moved while immutable commit trees were still being indexed.
		const snapshotAfter = await this.computeActiveBranchSnapshot(await filesystem.loadConfig(), filesystem, git);
		if (projectChanged()) return await retryForCurrentProject();
		if (snapshotBefore.stabilityFingerprint !== snapshotAfter.stabilityFingerprint) {
			return await retryForCurrentProject(snapshotAfter);
		}
		// Only the corpus this Core installs into its ContentStore may advance shared
		// freshness state. A standalone load (statistics, ID allocation, a TUI board
		// read) that publishes its refs would make every later read believe the store
		// already holds them and serve the older corpus until the refs move again.
		// Healthy branches remain publishable after a partial read, but an
		// incomplete generation must retry even while its refs stay unchanged.
		if (options.publishSharedState) {
			this.activeBranchFingerprint = branchLoadComplete ? snapshotAfter.fingerprint : null;
		}
		if (shouldLoadBranches && backlogDir) {
			branchTaskLoader.retainSnapshot(snapshotAfter.branchTips, {
				backlogDir,
				prefix: config?.prefixes?.task ?? "task",
				activeBranchDays: config?.activeBranchDays ?? 30,
			});
		} else {
			branchTaskLoader.clear();
		}
		return {
			tasks: filteredTasks,
			activeTasks: localTasks,
			archivedTasks,
			identityIndex,
			branchStateEntries,
			config,
		};
	}
}

/**
 * Builds a Core bound to the project every interface resolves the same way: the runtime working
 * directory (`--cwd`/`BACKLOG_CWD`, else `process.cwd()`), then walked up to the project root just
 * like the CLI commands do. When no project is found the resolved directory is used as-is, so
 * callers keep degrading to their own fallbacks instead of failing.
 * Prefer passing an existing Core; use this only where no instance is available.
 */
export async function createRuntimeCore(options?: { enableWatchers?: boolean }): Promise<Core> {
	const { cwd } = await resolveRuntimeCwd();
	return new Core((await findBacklogRoot(cwd)) ?? cwd, options);
}
