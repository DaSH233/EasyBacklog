import type { DecisionAction, DecisionHistory } from "../../core/decisions.ts";
import type { DuplicateRepairPlan, DuplicateRepairResult } from "../../core/duplicate-task-repair.ts";
import type { ProjectOverviewData } from "../../core/overview.ts";
import type { TaskStatistics } from "../../core/statistics.ts";
import type { TaskCompletionConflict } from "../../core/task-completion.ts";
import type { TaskDetail } from "../../core/task-detail.ts";
import type {
	BacklogConfig,
	Decision,
	DecisionInput,
	Document,
	DocumentCreateInput,
	DocumentUpdateInput,
	Milestone,
	PromoteAnswerInput,
	SearchPriorityFilter,
	SearchResult,
	SearchResultType,
	Task,
	TaskRemovalPreview,
	TaskStatus,
	TaskUpdateInput,
} from "../../types/index.ts";

const API_BASE = "/api";

export interface ReorderTaskPayload {
	taskId: string;
	targetStatus: string;
	orderedTaskIds: string[];
	targetMilestone?: string | null;
}

export interface MoveTasksPayload {
	taskIds: string[];
	targetStatus: string;
	targetMilestone?: string | null;
}

export interface MoveTasksResult {
	success: boolean;
	tasks: Task[];
	changedTasks: Task[];
	failures: Array<{ taskId: string; reason: string }>;
}

/**
 * Read the marker the server forwards when a mutation failed after the record had already moved.
 * The view converges on what happened instead of offering a retry of a move that already ran.
 */
function readMovedFailureData(error: unknown): Record<string, unknown> | null {
	if (
		!(error instanceof ApiError) ||
		error.status === undefined ||
		error.status < 500 ||
		typeof error.data !== "object" ||
		error.data === null
	) {
		return null;
	}
	return error.data as Record<string, unknown>;
}

export function readMovedFailureState(
	error: unknown,
	key: "archiveState" | "demotionState",
): "moved" | "partial" | null {
	const state = readMovedFailureData(error)?.[key];
	return state === "moved" || state === "partial" ? state : null;
}

export function readDemotionFailureCause(error: unknown): "cleanup" | "commit" | null {
	const cause = readMovedFailureData(error)?.demotionFailureCause;
	return cause === "cleanup" || cause === "commit" ? cause : null;
}

/** Demoting vacates a task ID: `cleanedTaskIds` names the records that lost a reference to it. */
export interface TaskVacancyResponse {
	newId?: string;
	oldId?: string;
	success: boolean;
	cleanedTaskIds: string[];
}

export type TaskUpdateRequest = Pick<TaskUpdateInput, "askQuestion" | "answerQuestion"> &
	Omit<Partial<Task>, "milestone" | "dueDate" | "project"> & {
		expectedRevision?: string;
		milestone?: string | null;
		dueDate?: string | null;
		project?: string | null;
		commentsAppend?: string[];
		commentAuthor?: string;
	};

export interface InitializationStatus {
	initialized: boolean;
	projectPath: string;
	backlogDirectory?: string | null;
	backlogDirectorySource?: "backlog" | ".backlog" | "custom" | null;
	configLocation?: "folder" | "root" | null;
	rootConfigPath?: string | null;
}

// Enhanced error types for better error handling
export class CompletionCancelled extends Error {}

export class ApiError extends Error {
	constructor(
		message: string,
		public status?: number,
		public code?: string,
		public data?: unknown,
	) {
		super(message);
		this.name = "ApiError";
	}

	static fromResponse(response: Response, data?: unknown): ApiError {
		const errorMessage =
			typeof data === "object" && data !== null && "error" in data ? (data as { error?: unknown }).error : undefined;
		const message =
			typeof errorMessage === "string" && errorMessage.trim().length > 0
				? errorMessage
				: `HTTP ${response.status}: ${response.statusText}`;
		return new ApiError(message, response.status, response.statusText, data);
	}
}

export class NetworkError extends Error {
	constructor(message = "Network request failed") {
		super(message);
		this.name = "NetworkError";
	}
}

/** Builds an ApiError that keeps the server's message when the response body carries one. */
async function toApiError(response: Response, fallbackMessage: string): Promise<ApiError> {
	const data = await response.json().catch(() => undefined);
	const serverMessage = typeof data === "object" && data !== null ? (data as { error?: unknown }).error : undefined;
	const message =
		typeof serverMessage === "string" && serverMessage.trim().length > 0 ? serverMessage : fallbackMessage;
	return new ApiError(message, response.status, response.statusText, data);
}

export function hasConflictCode(
	error: unknown,
	code: "TASK_CHANGED" | "DOCUMENT_CHANGED" | "TASK_COMPLETION",
): boolean {
	return (
		error instanceof ApiError &&
		error.status === 409 &&
		typeof error.data === "object" &&
		error.data !== null &&
		"code" in error.data &&
		error.data.code === code
	);
}

/** A document read returns 409 when an ID matches more than one file. */
export function isAmbiguousIdConflict(error: unknown): error is ApiError {
	return error instanceof ApiError && error.status === 409;
}

// Request configuration interface
interface RequestConfig {
	retries?: number;
	timeout?: number;
	Headers?: Record<string, string>;
}

// Default configuration
const DEFAULT_CONFIG: RequestConfig = {
	retries: 3,
	// Cold reads can spend ten seconds fetching refs before indexing local tasks.
	timeout: 30000,
};

export class ApiClient {
	private config: RequestConfig;

	constructor(config: RequestConfig = {}) {
		this.config = { ...DEFAULT_CONFIG, ...config };
	}

	// Enhanced fetch with retry logic and better error handling
	private async fetchWithRetry(url: string, options: RequestInit = {}, retriesOverride?: number): Promise<Response> {
		const { retries: configuredRetries = 3, timeout = 30000 } = this.config;
		const retries = retriesOverride ?? configuredRetries;
		let lastError: Error | undefined;

		for (let attempt = 0; attempt <= retries; attempt++) {
			const controller = new AbortController();
			const timeoutId = setTimeout(() => controller.abort(), timeout);
			try {
				const response = await fetch(url, {
					...options,
					signal: controller.signal,
					headers: {
						"Content-Type": "application/json",
						...options.headers,
					},
				});

				if (!response.ok) {
					let errorData: unknown = null;
					try {
						errorData = await response.json();
					} catch {
						// Ignore JSON parse errors for error data
					}
					throw ApiError.fromResponse(response, errorData);
				}

				return response;
			} catch (error) {
				lastError = error as Error;

				// Don't retry on client errors (4xx) or specific cases
				if (error instanceof ApiError && error.status && error.status >= 400 && error.status < 500) {
					throw error;
				}
			} finally {
				clearTimeout(timeoutId);
			}
			// Retry only after disposing the previous attempt's timeout.
			if (attempt < retries) {
				const delay = Math.min(1000 * 2 ** attempt, 10000);
				await new Promise((resolve) => setTimeout(resolve, delay));
			}
		}

		// If we get here, all retries failed
		if (lastError instanceof ApiError) {
			throw lastError;
		}
		throw new NetworkError(`Request failed after ${retries + 1} attempts: ${lastError?.message}`);
	}

	private async fetchWithoutRetry(url: string, options: RequestInit = {}): Promise<Response> {
		return await this.fetchWithRetry(url, options, 0);
	}

	// Helper method for JSON responses
	private async fetchJson<T>(url: string, options: RequestInit = {}): Promise<T> {
		const response = await this.fetchWithRetry(url, options);
		return response.json();
	}
	async fetchTasks(options?: {
		status?: string;
		excludeStatus?: string | string[];
		assignee?: string;
		parent?: string;
		priority?: SearchPriorityFilter;
		labels?: string[];
		crossBranch?: boolean;
	}): Promise<Task[]> {
		const params = new URLSearchParams();
		if (options?.status) params.append("status", options.status);
		if (options?.excludeStatus) {
			const statuses = Array.isArray(options.excludeStatus) ? options.excludeStatus : [options.excludeStatus];
			for (const status of statuses) {
				if (status && status.trim().length > 0) {
					params.append("excludeStatus", status.trim());
				}
			}
		}
		if (options?.assignee) params.append("assignee", options.assignee);
		if (options?.parent) params.append("parent", options.parent);
		if (options?.priority) params.append("priority", options.priority);
		if (options?.labels) {
			for (const label of options.labels) {
				if (label && label.trim().length > 0) {
					params.append("label", label.trim());
				}
			}
		}
		// Default to true for cross-branch loading to match TUI behavior
		if (options?.crossBranch !== false) params.append("crossBranch", "true");

		const url = `${API_BASE}/tasks${params.toString() ? `?${params.toString()}` : ""}`;
		return this.fetchJson<Task[]>(url);
	}

	async search(
		options: {
			query?: string;
			types?: SearchResultType[];
			status?: string | string[];
			excludeStatus?: string | string[];
			priority?: SearchPriorityFilter | SearchPriorityFilter[];
			assignee?: string | string[];
			labels?: string[];
			modifiedFiles?: string[];
			limit?: number;
		} = {},
	): Promise<SearchResult[]> {
		const params = new URLSearchParams();
		if (options.query) {
			params.set("query", options.query);
		}
		if (options.types && options.types.length > 0) {
			for (const type of options.types) {
				params.append("type", type);
			}
		}
		if (options.status) {
			const statuses = Array.isArray(options.status) ? options.status : [options.status];
			for (const status of statuses) {
				params.append("status", status);
			}
		}
		if (options.excludeStatus) {
			const statuses = Array.isArray(options.excludeStatus) ? options.excludeStatus : [options.excludeStatus];
			for (const status of statuses) {
				if (status && status.trim().length > 0) {
					params.append("excludeStatus", status.trim());
				}
			}
		}
		if (options.priority) {
			const priorities = Array.isArray(options.priority) ? options.priority : [options.priority];
			for (const priority of priorities) {
				params.append("priority", priority);
			}
		}
		if (options.assignee) {
			const assignees = Array.isArray(options.assignee) ? options.assignee : [options.assignee];
			for (const assignee of assignees) {
				if (assignee && assignee.trim().length > 0) {
					params.append("assignee", assignee.trim());
				}
			}
		}
		if (options.labels) {
			for (const label of options.labels) {
				if (label && label.trim().length > 0) {
					params.append("label", label.trim());
				}
			}
		}
		if (options.modifiedFiles) {
			for (const file of options.modifiedFiles) {
				if (file && file.trim().length > 0) {
					params.append("modifiedFile", file.trim());
				}
			}
		}
		if (options.limit !== undefined) {
			params.set("limit", String(options.limit));
		}

		const url = `${API_BASE}/search${params.toString() ? `?${params.toString()}` : ""}`;
		return this.fetchJson<SearchResult[]>(url);
	}

	/** Reads one task through the detail path, so the response already carries its dependency graph. */
	async fetchTask(id: string): Promise<TaskDetail> {
		return this.fetchJson<TaskDetail>(`${API_BASE}/task/${encodeURIComponent(id)}`);
	}

	private async writeTask<T>(url: string, method: string, body: object): Promise<T> {
		// A failed response may follow a successful write. Only a confirmed preflight refusal may be retried.
		const send = async (data: object): Promise<T> =>
			(await this.fetchWithoutRetry(url, { method, body: JSON.stringify(data) })).json();
		try {
			return await send(body);
		} catch (error) {
			if (!(error instanceof ApiError) || !hasConflictCode(error, "TASK_COMPLETION") || typeof window === "undefined")
				throw error;
			const zh = document.documentElement.lang === "zh-CN";
			const question = zh ? "有未勾选的验收项或完成条件，仍要完成吗？" : "Complete with unchecked items?";
			const { unchecked } = error.data as Pick<TaskCompletionConflict, "unchecked">;
			const details =
				zh && unchecked?.length
					? unchecked
							.map(({ id, acceptanceCriteria, definitionOfDone }) => {
								const labels = [];
								if (acceptanceCriteria.length) labels.push(`验收项 ${acceptanceCriteria.join("、")}`);
								if (definitionOfDone.length) labels.push(`完成条件 ${definitionOfDone.join("、")}`);
								return `${id} — ${labels.join("，")}`;
							})
							.join("\n")
					: error.message;
			if (!window.confirm(`${details}\n${question}`)) throw new CompletionCancelled();
			return send({ ...body, force: true });
		}
	}

	async previewDraftPromotion(id: string) {
		return this.fetchJson<{ newId: string; affected: string[]; revision: string }>(
			`${API_BASE}/drafts/${encodeURIComponent(id)}/promote`,
		);
	}
	async promoteDraft(id: string, expectedImpact?: string) {
		return this.writeTask<{ success: boolean; newId: string; oldId: string }>(
			`${API_BASE}/drafts/${encodeURIComponent(id)}/promote`,
			"POST",
			{ expectedImpact },
		);
	}

	async createTask(task: Omit<Task, "id" | "createdDate">): Promise<Task> {
		return this.writeTask<Task>(`${API_BASE}/tasks`, "POST", task);
	}

	async updateTask(id: string, updates: TaskUpdateRequest): Promise<Task> {
		return this.writeTask<Task>(`${API_BASE}/tasks/${id}`, "PUT", updates);
	}

	async reorderTask(payload: ReorderTaskPayload): Promise<{ success: boolean; task: Task; changedTasks: Task[] }> {
		return this.writeTask<{ success: boolean; task: Task; changedTasks: Task[] }>(
			`${API_BASE}/tasks/reorder`,
			"POST",
			payload,
		);
	}

	async moveTasks(payload: MoveTasksPayload): Promise<MoveTasksResult> {
		return this.writeTask<MoveTasksResult>(`${API_BASE}/tasks/move`, "POST", payload);
	}

	// Not retried, for the same reason demote is not: the second attempt would target a task the
	// first attempt already archived, and its "not found" would replace the real outcome.
	async fetchNavigationCounts(): Promise<{ drafts: number; milestones: number; archived: number }> {
		return this.fetchJson(`${API_BASE}/navigation/counts`);
	}

	async openTaskFile(id: string, path: string): Promise<void> {
		await this.fetchWithoutRetry(`${API_BASE}/tasks/${encodeURIComponent(id)}/open-file`, {
			method: "POST",
			body: JSON.stringify({ path }),
		});
	}

	async fetchArchivedTasks(): Promise<Task[]> {
		return this.fetchJson<Task[]>(`${API_BASE}/archive/tasks`);
	}

	async restoreTask(id: string): Promise<{ success: boolean; warning?: string }> {
		const response = await this.fetchWithoutRetry(`${API_BASE}/tasks/${encodeURIComponent(id)}/restore`, {
			method: "POST",
		});
		if (!response.ok) throw await toApiError(response, "Failed to restore task");
		return response.json();
	}

	async archiveTask(id: string): Promise<void> {
		await this.fetchWithoutRetry(`${API_BASE}/tasks/${encodeURIComponent(id)}/archive`, {
			method: "POST",
		});
	}

	async previewTaskRemoval(
		id: string,
		operation: TaskRemovalPreview["operation"],
		category = "tasks",
	): Promise<TaskRemovalPreview> {
		const key = encodeURIComponent(id);
		return this.fetchJson(
			operation === "demote" ? `${API_BASE}/tasks/${key}/demote` : `${API_BASE}/archive/${category}/${key}`,
		);
	}

	async demoteTask(id: string, expectedImpact?: string): Promise<TaskVacancyResponse> {
		const response = await this.fetchWithoutRetry(`${API_BASE}/tasks/${encodeURIComponent(id)}/demote`, {
			method: "POST",
			body: JSON.stringify({ expectedImpact }),
		});
		return response.json();
	}

	async getCleanupPreview(age: number): Promise<{
		count: number;
		tasks: Array<{ id: string; title: string; updatedDate?: string; createdDate: string }>;
	}> {
		return this.fetchJson<{
			count: number;
			tasks: Array<{ id: string; title: string; updatedDate?: string; createdDate: string }>;
		}>(`${API_BASE}/tasks/cleanup?age=${age}`);
	}

	/**
	 * Archive the tasks a cleanup preview showed, and only those. The server skips a task that has left
	 * the board or the final status since the preview.
	 */
	async executeCleanup(
		taskIds: string[],
	): Promise<{ success: boolean; movedCount: number; totalCount: number; message: string; failedTasks?: string[] }> {
		return this.fetchJson<{
			success: boolean;
			movedCount: number;
			totalCount: number;
			message: string;
			failedTasks?: string[];
		}>(`${API_BASE}/tasks/cleanup/execute`, {
			method: "POST",
			body: JSON.stringify({ taskIds }),
		});
	}

	async updateTaskStatus(id: string, status: TaskStatus): Promise<Task> {
		return this.updateTask(id, { status });
	}

	async fetchDuplicateTaskRepairPlan(): Promise<DuplicateRepairPlan> {
		return await this.fetchJson<DuplicateRepairPlan>(`${API_BASE}/tasks/duplicates`);
	}

	async repairDuplicateTaskIds(fingerprint: string): Promise<DuplicateRepairResult> {
		return await this.fetchJson<DuplicateRepairResult>(`${API_BASE}/tasks/duplicates`, {
			method: "POST",
			body: JSON.stringify({ fingerprint }),
		});
	}

	async fetchStatuses(): Promise<string[]> {
		const response = await fetch(`${API_BASE}/statuses`);
		if (!response.ok) {
			throw new Error("Failed to fetch statuses");
		}
		return response.json();
	}

	async fetchConfig(): Promise<BacklogConfig> {
		const response = await fetch(`${API_BASE}/config`);
		if (!response.ok) {
			throw new Error("Failed to fetch config");
		}
		return response.json();
	}

	async updateConfig(config: BacklogConfig): Promise<BacklogConfig> {
		const response = await fetch(`${API_BASE}/config`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify(config),
		});
		if (!response.ok) {
			throw new Error("Failed to update config");
		}
		return response.json();
	}

	async fetchDecision(id: string) {
		return this.fetchJson<Decision>(`${API_BASE}/decisions/${encodeURIComponent(id)}`);
	}
	async archivedDecisions() {
		return this.fetchJson<Decision[]>(`${API_BASE}/archive/decisions`);
	}
	async saveDecision(input: DecisionInput, id?: string): Promise<Decision> {
		const response = await this.fetchWithoutRetry(`${API_BASE}/decisions${id ? `/${encodeURIComponent(id)}` : ""}`, {
			method: id ? "PUT" : "POST",
			body: JSON.stringify(input),
		});
		return response.json();
	}
	async moveDecision(record: Decision, action: "archive" | "restore" | "delete") {
		const url = `${API_BASE}/decisions/${encodeURIComponent(record.id)}${action === "delete" ? "" : `/${action}`}`;
		await this.fetchWithoutRetry(url, {
			method: action === "delete" ? "DELETE" : "POST",
			body: JSON.stringify({ expectedRevision: record.revision }),
		});
	}
	async decisionHistory(id: string): Promise<DecisionHistory> {
		return this.fetchJson<DecisionHistory>(`${API_BASE}/decisions/${encodeURIComponent(id)}/history`);
	}

	async changeDecision(doc: Document, action: DecisionAction, by?: string): Promise<Document> {
		const response = await this.fetchWithoutRetry(`${API_BASE}/decisions/${encodeURIComponent(doc.id)}/${action}`, {
			method: "POST",
			body: JSON.stringify({ by, expectedRevision: doc.revision }),
		});
		return response.json();
	}

	async promoteAnswer(taskId: string, number: number, edits: PromoteAnswerInput): Promise<Document> {
		const response = await this.fetchWithoutRetry(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/promote-answer`, {
			method: "POST",
			body: JSON.stringify({ number, ...edits }),
		});
		return response.json();
	}

	async fetchDocs(): Promise<Document[]> {
		const response = await fetch(`${API_BASE}/docs`);
		if (!response.ok) {
			throw await toApiError(response, "Failed to fetch documentation");
		}
		return response.json();
	}

	async fetchDocBacklinks(
		id: string,
		signal: AbortSignal,
	): Promise<import("../../core/document-backlinks").DocumentBacklink[]> {
		const response = await fetch(`${API_BASE}/docs/${encodeURIComponent(id)}/backlinks`, { signal });
		if (!response.ok) throw await toApiError(response, "Failed to load related tasks");
		return response.json();
	}

	async fetchDoc(filename: string): Promise<Document> {
		const response = await fetch(`${API_BASE}/docs/${encodeURIComponent(filename)}`);
		if (!response.ok) {
			throw await toApiError(response, "Failed to fetch document");
		}
		return response.json();
	}

	async fetchDocument(id: string): Promise<Document> {
		const response = await fetch(`${API_BASE}/doc/${encodeURIComponent(id)}`);
		if (!response.ok) {
			throw await toApiError(response, "Failed to fetch document");
		}
		return response.json();
	}

	async updateDoc({ id, ...payload }: DocumentUpdateInput): Promise<Document> {
		const response = await fetch(`${API_BASE}/docs/${encodeURIComponent(id)}`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
		});
		if (!response.ok) {
			throw await toApiError(response, "Failed to update document");
		}
		return response.json();
	}

	async createDoc(input: DocumentCreateInput): Promise<Document & { success?: boolean }> {
		const response = await fetch(`${API_BASE}/docs`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify(input),
		});
		if (!response.ok) {
			throw await toApiError(response, "Failed to create document");
		}
		return response.json();
	}

	// Archive is not retried, for the reason task archive is not: the second attempt would target a
	// record the first attempt already archived, and its refusal would replace the real outcome.
	async archiveDoc(id: string): Promise<void> {
		await this.fetchWithoutRetry(`${API_BASE}/docs/${encodeURIComponent(id)}/archive`, { method: "POST" });
	}

	async fetchMilestones(): Promise<Milestone[]> {
		const response = await fetch(`${API_BASE}/milestones`);
		if (!response.ok) {
			throw new Error("Failed to fetch milestones");
		}
		return response.json();
	}

	async fetchArchivedMilestones(): Promise<Milestone[]> {
		const response = await fetch(`${API_BASE}/milestones/archived`);
		if (!response.ok) {
			throw new Error("Failed to fetch archived milestones");
		}
		return response.json();
	}

	async fetchMilestone(id: string): Promise<Milestone> {
		const response = await fetch(`${API_BASE}/milestones/${encodeURIComponent(id)}`);
		if (!response.ok) {
			throw new Error("Failed to fetch milestone");
		}
		return response.json();
	}

	async createMilestone(title: string, description?: string, dueDate?: string): Promise<Milestone> {
		const response = await fetch(`${API_BASE}/milestones`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ title, description, dueDate }),
		});
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error || "Failed to create milestone");
		}
		return response.json();
	}

	async updateMilestone(
		id: string,
		title: string,
		dueDate?: string | null,
	): Promise<{ success: boolean; milestone?: Milestone | null; message?: string }> {
		const response = await fetch(`${API_BASE}/milestones/${encodeURIComponent(id)}`, {
			method: "PUT",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ title, dueDate }),
		});
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error || "Failed to update milestone");
		}
		return response.json();
	}

	async removeMilestone(
		id: string,
		options: { taskHandling?: "clear" | "keep" | "reassign"; reassignTo?: string } = {},
	): Promise<{ success: boolean; message?: string }> {
		const response = await fetch(`${API_BASE}/milestones/${encodeURIComponent(id)}`, {
			method: "DELETE",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify(options),
		});
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error || "Failed to remove milestone");
		}
		return response.json();
	}

	async archiveMilestone(id: string): Promise<{ success: boolean; milestone?: Milestone | null }> {
		const response = await fetch(`${API_BASE}/milestones/${encodeURIComponent(id)}/archive`, {
			method: "POST",
		});
		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			throw new Error(data.error || "Failed to archive milestone");
		}
		return response.json();
	}

	async fetchOverview(): Promise<ProjectOverviewData> {
		return this.fetchJson<ProjectOverviewData>(`${API_BASE}/overview`);
	}

	async fetchStatistics(
		days = "all",
	): Promise<TaskStatistics & { statusCounts: Record<string, number>; priorityCounts: Record<string, number> }> {
		return this.fetchJson<
			TaskStatistics & { statusCounts: Record<string, number>; priorityCounts: Record<string, number> }
		>(`${API_BASE}/statistics?days=${encodeURIComponent(days)}`);
	}

	async checkStatus(): Promise<InitializationStatus> {
		return this.fetchJson<InitializationStatus>(`${API_BASE}/status`);
	}

	async initializeProject(options: {
		automaticTaskManagement?: boolean;
		projectName: string;
		backlogDirectory?: string;
		backlogDirectorySource?: "backlog" | ".backlog" | "custom";
		configLocation?: "folder" | "root";
		integrationMode: "mcp" | "cli" | "none";
		mcpClients?: ("claude" | "codex" | "gemini" | "kiro" | "guide")[];
		agentInstructions?: ("CLAUDE.md" | "AGENTS.md" | "GEMINI.md" | ".github/copilot-instructions.md")[];
		installClaudeAgent?: boolean;
		filesystemOnly?: boolean;
		advancedConfig?: {
			checkActiveBranches?: boolean;
			remoteOperations?: boolean;
			activeBranchDays?: number;
			bypassGitHooks?: boolean;
			autoCommit?: boolean;
			zeroPaddedIds?: number;
			taskPrefix?: string;
			defaultEditor?: string;
			defaultPort?: number;
			autoOpenBrowser?: boolean;
		};
	}): Promise<{ success: boolean; projectName: string; mcpResults?: Record<string, string> }> {
		return this.fetchJson<{ success: boolean; projectName: string; mcpResults?: Record<string, string> }>(
			`${API_BASE}/init`,
			{
				method: "POST",
				body: JSON.stringify(options),
			},
		);
	}
}

export const apiClient = new ApiClient();
