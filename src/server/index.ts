import { realpath } from "node:fs/promises";
import net from "node:net";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { DEFAULT_STATUSES } from "../constants/index.ts";
import {
	ChangeNotCommittedError,
	Core,
	formatCleanupResult,
	RecordRefusedError,
	TaskDeletionAppliedError,
} from "../core/backlog.ts";
import type { ContentStore } from "../core/content-store.ts";
import {
	changeDecision,
	type DecisionAction,
	decisionActions,
	decisionHistory,
	listDecisions,
	readDecision,
} from "../core/decisions.ts";
import { documentBacklinks } from "../core/document-backlinks.ts";
import { initializeProject } from "../core/init.ts";
import { MilestoneOperationError, MilestoneOperations } from "../core/milestone-operations.ts";
import { buildMilestoneMatchKeys, keySetsIntersect } from "../core/milestones.ts";
import { loadProjectOverview } from "../core/overview.ts";
import type { SearchService } from "../core/search-service.ts";
import { getTaskStatistics, statisticsDays } from "../core/statistics.ts";
import { TaskCompletionConflict } from "../core/task-completion.ts";
import { loadTaskDetail } from "../core/task-detail.ts";
import { isCreateLockError, isTaskLockError } from "../file-system/operations.ts";
import {
	DECISION_STATUSES,
	DOCUMENT_TYPE_VALUES,
	type Document,
	type SearchFilters,
	type SearchPriorityFilter,
	type SearchResultType,
	type Task,
	type TaskUpdateInput,
} from "../types/index.ts";
import { launchBrowser } from "../utils/browser-launch.ts";
import type { BrowserLoadingState } from "../utils/browser-loading-state.ts";
import { documentNotFoundMessage, documentReferenceKey } from "../utils/document-id.ts";
import { normalizeDueDate } from "../utils/due-date.ts";
import { openInEditor } from "../utils/editor.ts";
import { isAmbiguousIdError } from "../utils/entity-id.ts";
import { InvalidMilestoneError } from "../utils/milestone-storage.ts";
import { DRAFT_PREFIX, extractAnyPrefix, getTaskPrefixError } from "../utils/prefix-config.ts";
import { formatValidPriorityValues, resolvePriorityValue } from "../utils/priority-config.ts";
import {
	formatValidProjectValues,
	getProjectValues,
	noProjectsConfiguredMessage,
	resolveProjectValues,
} from "../utils/project-config.ts";
import { RecordChangedError } from "../utils/record-revision.ts";
import { formatValidStatuses, getCanonicalStatuses, getValidStatuses } from "../utils/status.ts";
import { localDocumentPath, webAddress } from "../utils/task-documents.ts";
import { taskFilterValues } from "../utils/task-filter-params.ts";
import { isValidTaskId } from "../utils/task-id.ts";
import { isAmbiguousTaskIdError, LOCAL_TASK_LOOKUP_HINT, taskNotFoundMessage } from "../utils/task-path.ts";
import { getVersion } from "../utils/version.ts";
import { taskRow } from "./task-rows.ts";

// Regex pattern to match any prefix (letters followed by dash)
const PREFIX_PATTERN = /^[a-zA-Z]+-/i;
const DEFAULT_PREFIX = "task-";
const DOCUMENT_TYPES = new Set<Document["type"]>(DOCUMENT_TYPE_VALUES);

/**
 * The task routes serve drafts too, so only an explicit DRAFT- id addresses a draft.
 * A prefix-less id such as "2" keeps naming a task, which is what the task store resolves it to.
 */
function isDraftId(taskId: string): boolean {
	return extractAnyPrefix(taskId) === DRAFT_PREFIX;
}

/**
 * Lookups stay local on every surface, but the CLI's hint ends by telling the reader to open
 * 'backlog browser' - nonsensical once the rejected save already happened there. Same fact,
 * addressed to a reader who is already in the browser.
 */
const WEB_TASK_LOOKUP_HINT =
	"Task lookups read only the local working copy; a task that exists only on another branch cannot be referenced yet.";

function formatErrorForWeb(message: string): string {
	return message.replace(LOCAL_TASK_LOOKUP_HINT, WEB_TASK_LOOKUP_HINT);
}

type DueDatePayloadResult = { ok: true; value: string | null | undefined } | { ok: false; error: string };

/**
 * Read the marker core attaches when a mutation failed after the record had already moved. The
 * response carries it so a client refreshes and reports what happened instead of retrying a move
 * that already took place.
 */
function readMovedState(error: unknown, key: "archiveState" | "demotionState"): "moved" | "partial" | undefined {
	const state = typeof error === "object" && error !== null ? (error as Record<string, unknown>)[key] : undefined;
	return state === "moved" || state === "partial" ? state : undefined;
}

function readDemotionFailureCause(error: unknown): "cleanup" | "commit" | undefined {
	const cause =
		typeof error === "object" && error !== null ? (error as Record<string, unknown>).demotionFailureCause : undefined;
	return cause === "cleanup" || cause === "commit" ? cause : undefined;
}

function parseDueDatePayload(value: unknown, clearable: boolean): DueDatePayloadResult {
	if (value === undefined) return { ok: true, value: undefined };
	if (value === null) {
		return clearable ? { ok: true, value: null } : { ok: false, error: "Due date must be a string." };
	}
	if (typeof value !== "string") {
		return { ok: false, error: `Due date must be a string${clearable ? " or null" : ""}.` };
	}
	try {
		return { ok: true, value: normalizeDueDate(value, "Due date") };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

class DocumentPayloadValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DocumentPayloadValidationError";
	}
}

function parseDocumentType(value: unknown): Document["type"] | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (typeof value !== "string") {
		throw new DocumentPayloadValidationError("Document type must be a string.");
	}
	if (!DOCUMENT_TYPES.has(value as Document["type"])) {
		throw new DocumentPayloadValidationError(`Document type must be one of: ${DOCUMENT_TYPE_VALUES.join(", ")}.`);
	}
	return value as Document["type"];
}

function parseDocumentTags(value: unknown): string[] | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (!Array.isArray(value)) {
		throw new DocumentPayloadValidationError("Document tags must be an array of strings.");
	}
	if (value.some((tag) => typeof tag !== "string")) {
		throw new DocumentPayloadValidationError("Document tags must be an array of strings.");
	}
	return Array.from(new Set(value.map((tag) => tag.trim()).filter((tag) => tag.length > 0)));
}

function parseCreateDocumentPath(value: unknown): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (typeof value !== "string") {
		throw new DocumentPayloadValidationError("Document path must be a string.");
	}
	return value;
}

function parseUpdateDocumentPath(value: unknown): string | null | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (value === null || typeof value === "string") {
		return value;
	}
	throw new DocumentPayloadValidationError("Document path must be a string or null.");
}

function taskQueryFilters(url: URL) {
	const params = url.searchParams;
	const status = taskFilterValues(params, "status");
	const labels = taskFilterValues(params, "label", "labels");
	return {
		...(status.length ? { status } : {}),
		...(labels.length ? { labels, labelMatch: "all" as const } : {}),
		...(params.get("needsFeedback") === "true" ? { needsFeedback: true } : {}),
	};
}

function isDocumentValidationError(error: Error): boolean {
	return (
		error instanceof DocumentPayloadValidationError ||
		error.message.startsWith("Decision status ") ||
		error.message.startsWith("Replacement decision ") ||
		error.message.startsWith("Document type ") ||
		error.message.startsWith("Document path ") ||
		error.message === "Title is required to create a document." ||
		error.message === "Document title cannot be empty."
	);
}

/**
 * Ensure an ID has a prefix. If it already has one, return as-is.
 * Otherwise, add the default "task-" prefix.
 */
function ensurePrefix(id: string): string {
	if (PREFIX_PATTERN.test(id)) {
		return id;
	}
	return `${DEFAULT_PREFIX}${id}`;
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
	if (typeof value === "boolean") {
		return value;
	}
	if (typeof value === "string") {
		const normalized = value.trim().toLowerCase();
		if (normalized === "true") return true;
		if (normalized === "false") return false;
	}
	return undefined;
}

import indexHtml from "../web/index.html";

const NO_STORE_HEADERS = {
	"Cache-Control": "no-store, max-age=0, must-revalidate",
	Pragma: "no-cache",
	Expires: "0",
} as const;

function applyNoStoreHeaders(headers: Headers): void {
	for (const [name, value] of Object.entries(NO_STORE_HEADERS)) {
		headers.set(name, value);
	}
}

export function markHtmlBundleNoStore(bundle: Bun.HTMLBundle): Bun.HTMLBundle {
	if (!bundle.files) {
		return bundle;
	}

	for (const file of bundle.files) {
		if (file.loader === "html" && file.isEntry) {
			Object.assign(file.headers, NO_STORE_HEADERS);
		}
	}

	return bundle;
}

const spaIndexHtml = markHtmlBundleNoStore(indexHtml);
const BUNDLE_ASSET_DIR_ENV = "BACKLOG_BUNDLE_ASSET_DIR";
const BROWSER_HOST = "127.0.0.1";

// The browser listens only on loopback. Validate the authority before routing API calls or upgrading sockets.
function rejectUntrustedBrowserRequest(req: Request, port: number): Response | undefined {
	const host = req.headers.get("host")?.toLowerCase();
	const origin = req.headers.get("origin");
	const suffix = port === 80 ? "" : `:${port}`;
	if (
		(host !== `${BROWSER_HOST}${suffix}` && host !== `localhost${suffix}` && host !== `[::1]${suffix}`) ||
		(origin !== null && origin !== `http://${host}`)
	) {
		return new Response("Forbidden", { status: 403 });
	}
}

const MIN_PORT = 1;
const MAX_PORT = 65535;

export async function isPortAvailable(port: number): Promise<boolean> {
	if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) return false;
	return new Promise((resolve) => {
		const srv = net.createServer();
		srv.listen(port, BROWSER_HOST, () => srv.close(() => resolve(true)));
		srv.on("error", () => resolve(false));
	});
}

export async function findNextAvailablePort(startPort: number, maxPort = MAX_PORT): Promise<number | null> {
	if (!Number.isInteger(startPort) || !Number.isInteger(maxPort)) return null;

	const firstPort = Math.max(startPort, MIN_PORT);
	const lastPort = Math.min(maxPort, MAX_PORT);
	for (let port = firstPort; port <= lastPort; port++) {
		if (await isPortAvailable(port)) {
			return port;
		}
	}
	return null;
}

function validAttachments(data: Partial<Task>) {
	return [data.references, data.documentation, data.decisions].every(
		(values) =>
			values === undefined ||
			(Array.isArray(values) && values.every((value) => typeof value === "string" && !!value.trim())),
	);
}

function taskWriteProblem(error: unknown): Response | null {
	if (error instanceof InvalidMilestoneError) return Response.json({ error: error.message }, { status: 400 });
	if (error instanceof TaskCompletionConflict)
		return Response.json({ error: error.reason, code: "TASK_COMPLETION", unchecked: error.unchecked }, { status: 409 });
	return null;
}

function failedDocumentRead(error: unknown): Response {
	if (isAmbiguousIdError(error)) return Response.json({ error: error.message }, { status: 409 });
	if (error instanceof Error && error.message.startsWith("Decision not found:"))
		return Response.json({ error: error.message }, { status: 404 });
	console.error("Error reading documentation:", error);
	return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
}

export class BacklogServer {
	private core: Core;
	private server: Server<unknown> | null = null;
	private runtimeWorkingDirectory: string | null = null;
	private projectName = "Untitled Project";
	private sockets = new Set<ServerWebSocket<unknown>>();
	private contentStore: ContentStore | null = null;
	private searchService: SearchService | null = null;
	private servicesReadyPromise: Promise<void> | null = null;
	private servicesInitialized = false;
	private browserLoadingState: BrowserLoadingState = { type: "loading", message: null };
	private unsubscribeContentStore?: () => void;
	private taskBroadcastTimer?: ReturnType<typeof setTimeout>;
	private pendingDataBroadcastScope: "tasks" | "milestones" = "tasks";
	private storeReadyBroadcasted = false;

	constructor(projectPath: string) {
		this.core = new Core(projectPath, { enableWatchers: true });
	}

	private async ensureServicesReady(): Promise<void> {
		if (!this.servicesReadyPromise) {
			this.publishBrowserLoadingState({ type: "loading", message: null });
			const readyPromise = this.initializeServices()
				.then(() => this.publishBrowserLoadingState({ type: "loaded" }))
				.catch((error) => {
					if (this.servicesReadyPromise === readyPromise) this.servicesReadyPromise = null;
					this.publishBrowserLoadingState({
						type: "error",
						message: error instanceof Error ? error.message : String(error),
					});
					throw error;
				});
			this.servicesReadyPromise = readyPromise;
		}
		await this.servicesReadyPromise;
	}

	private async initializeServices(): Promise<void> {
		const store = await this.core.getContentStore((message) => {
			this.publishBrowserLoadingState({ type: "loading", message });
		});
		this.contentStore = store;

		if (!this.unsubscribeContentStore) {
			this.unsubscribeContentStore = store.subscribe((event) => {
				if (event.type === "config") {
					this.storeReadyBroadcasted = true;
					this.projectName = event.config.projectName;
					this.broadcastConfigUpdated();
					return;
				}

				if (event.type === "ready") {
					if (!this.storeReadyBroadcasted) {
						this.storeReadyBroadcasted = true;
						return;
					}
					this.broadcastDataUpdated();
					return;
				}

				// Broadcast for tasks/documents so clients refresh caches/search
				this.storeReadyBroadcasted = true;
				this.broadcastDataUpdated();
			});
		}

		const search = await this.core.getSearchService();
		this.searchService = search;
		this.servicesInitialized = true;
	}

	private async getContentStoreInstance(): Promise<ContentStore> {
		await this.ensureServicesReady();
		if (!this.contentStore) {
			throw new Error("Content store not initialized");
		}
		return this.contentStore;
	}

	private async getSearchServiceInstance(): Promise<SearchService> {
		await this.ensureServicesReady();
		if (!this.searchService) {
			throw new Error("Search service not initialized");
		}
		return this.searchService;
	}

	getPort(): number | null {
		return this.server?.port ?? null;
	}

	private broadcastDataUpdated(scope: "tasks" | "milestones" = "tasks") {
		// Milestone changes widen the message so clients also refetch milestone
		// entities; the debounce keeps the widest scope seen in the window.
		if (scope === "milestones") this.pendingDataBroadcastScope = "milestones";
		if (this.taskBroadcastTimer) clearTimeout(this.taskBroadcastTimer);
		this.taskBroadcastTimer = setTimeout(() => {
			this.taskBroadcastTimer = undefined;
			const message = this.pendingDataBroadcastScope === "milestones" ? "milestones-updated" : "tasks-updated";
			this.pendingDataBroadcastScope = "tasks";
			for (const ws of this.sockets) {
				try {
					ws.send(message);
				} catch {}
			}
		}, 75);
	}

	private broadcastConfigUpdated() {
		for (const ws of this.sockets) {
			try {
				ws.send("config-updated");
			} catch {}
		}
	}

	private publishBrowserLoadingState(state: BrowserLoadingState) {
		this.browserLoadingState = state;
		const message = JSON.stringify(state);
		for (const ws of this.sockets) {
			try {
				ws.send(message);
			} catch {}
		}
	}

	async start(port?: number, openBrowser = true): Promise<void> {
		// Prevent duplicate starts (e.g., accidental re-entry)
		if (this.server) {
			console.log("Server already running");
			return;
		}
		this._stopping = false;
		// Load config (migration is handled globally by CLI)
		const config = await this.core.filesystem.loadConfig();

		// Use config default port if no port specified
		const finalPort = port ?? config?.defaultPort ?? 6420;
		this.projectName = config?.projectName || "Untitled Project";

		// Check if browser should open (config setting or CLI override)
		// Default to true if autoOpenBrowser is not explicitly set to false
		const shouldOpenBrowser = openBrowser && (config?.autoOpenBrowser ?? true);

		try {
			const serveOptions = {
				port: finalPort,
				hostname: BROWSER_HOST,
				// Keep cold corpus reads alive past Git's ten-second fetch deadline and
				// the browser's thirty-second request budget.
				idleTimeout: 60,
				development: process.env.NODE_ENV === "development",
				routes: {
					"/": spaIndexHtml,
					"/tasks": spaIndexHtml,
					"/tasks/*": spaIndexHtml,
					"/board": spaIndexHtml,
					"/board/*": spaIndexHtml,
					"/milestones": spaIndexHtml,
					"/drafts": spaIndexHtml,
					"/decisions": spaIndexHtml,
					"/decisions/*": spaIndexHtml,
					"/documentation": spaIndexHtml,
					"/documentation/*": spaIndexHtml,
					"/archive": spaIndexHtml,
					"/statistics": spaIndexHtml,
					"/settings": spaIndexHtml,

					// API Routes using Bun's native route syntax
					"/api/tasks": {
						GET: async (req: Request) => await this.handleListTasks(req),
						POST: async (req: Request) => await this.handleCreateTask(req),
					},
					"/api/task/:id": {
						GET: async (req: Request & { params: { id: string } }) => await this.handleGetTask(req.params.id),
					},
					"/api/tasks/:id": {
						GET: async (req: Request & { params: { id: string } }) => await this.handleGetTask(req.params.id),
						PUT: async (req: Request & { params: { id: string } }) => await this.handleUpdateTask(req, req.params.id),
					},
					"/api/tasks/:id/open-file": {
						POST: async (req: Request & { params: { id: string } }) => this.handleOpenTaskFile(req, req.params.id),
					},
					"/api/navigation/counts": {
						GET: async () => {
							const [drafts, milestones, archived, archivedDrafts, archivedDocs, archivedMilestones] =
								await Promise.all([
									this.core.filesystem.listDrafts(),
									this.core.filesystem.listMilestones(),
									this.core.filesystem.listArchivedTasks({ summary: true }),
									this.core.filesystem.listArchivedDrafts(),
									this.core.filesystem.listArchivedDocuments(),
									this.core.filesystem.listArchivedMilestones(),
								]);
							return Response.json({
								drafts: drafts.length,
								milestones: milestones.length,
								archived: archived.length + archivedDrafts.length + archivedDocs.length + archivedMilestones.length,
							});
						},
					},
					"/api/archive/:kind": {
						GET: async (req: Request & { params: { kind: string } }) => this.handleListArchiveCategory(req.params.kind),
					},
					"/api/archive/:kind/:id": {
						GET: async (req: Request & { params: { kind: string; id: string } }) => {
							try {
								const { kind, id } = req.params;
								if (kind === "drafts" || kind === "milestones")
									return Response.json(
										await this.core.previewAuxiliaryDeletion(kind === "drafts" ? "draft" : "milestone", id),
									);
								if (kind !== "tasks") return Response.json({ error: "Unsupported preview" }, { status: 404 });
								return Response.json(await this.core.previewTaskRemoval(req.params.id, "delete"));
							} catch (error) {
								return Response.json(
									{ error: error instanceof Error ? error.message : "Preview failed" },
									{ status: 409 },
								);
							}
						},
						DELETE: async (req: Request & { params: { kind: string; id: string } }) =>
							this.handleDeleteArchiveCategory(req, req.params.kind, req.params.id),
					},
					"/api/archive/:kind/:id/restore": {
						POST: async (req: Request & { params: { kind: string; id: string } }) =>
							this.handleRestoreArchiveCategory(req.params.kind, req.params.id),
					},
					"/api/archive/tasks": {
						GET: async () => await this.handleListArchivedTasks(),
					},
					"/api/tasks/:id/restore": {
						POST: async (req: Request & { params: { id: string } }) => await this.handleRestoreTask(req.params.id),
					},
					"/api/tasks/:id/archive": {
						POST: async (req: Request & { params: { id: string } }) => await this.handleArchiveTask(req.params.id),
					},
					"/api/tasks/:id/demote": {
						GET: async (req: Request & { params: { id: string } }) => this.handleDemoteTask(req, req.params.id),
						POST: async (req: Request & { params: { id: string } }) => await this.handleDemoteTask(req, req.params.id),
					},
					"/api/statuses": {
						GET: async () => await this.handleGetStatuses(),
					},
					"/api/config": {
						GET: async () => await this.handleGetConfig(),
						PUT: async (req: Request) => await this.handleUpdateConfig(req),
					},
					"/api/tasks/:id/promote-answer": {
						POST: async (req: Request & { params: { id: string } }) => this.handleDecisionRequest(req, req.params.id),
					},
					"/api/decision-statuses": { GET: () => Response.json(DECISION_STATUSES) },
					"/api/decisions": {
						GET: async (req: Request) =>
							this.decisionResponse(() =>
								listDecisions(
									this.core,
									undefined,
									undefined,
									new URL(req.url).searchParams.get("archived") === "true",
								),
							),
						POST: async (req: Request) =>
							this.decisionResponse(async () => this.core.createDecisionFromInput(await req.json()), 201),
					},
					"/api/archive/decisions": {
						GET: async () => this.decisionResponse(() => listDecisions(this.core, undefined, undefined, true)),
					},
					"/api/decision/:id": {
						GET: async (req: Request & { params: { id: string } }) =>
							this.decisionResponse(() => readDecision(this.core, req.params.id)),
					},
					"/api/decisions/:id": {
						GET: async (req: Request & { params: { id: string } }) =>
							this.decisionResponse(() => readDecision(this.core, req.params.id)),
						PUT: async (req: Request & { params: { id: string } }) =>
							this.decisionResponse(async () => this.core.editDecision(req.params.id, await req.json())),
						DELETE: async (req: Request & { params: { id: string } }) =>
							this.handleDecisionRequest(req, req.params.id, "delete"),
					},
					"/api/decisions/:id/history": {
						GET: async (req: Request & { params: { id: string } }) => {
							try {
								return Response.json(await decisionHistory(this.core, req.params.id));
							} catch (error) {
								return failedDocumentRead(error);
							}
						},
					},
					"/api/decisions/:id/:action": {
						POST: async (req: Request & { params: { id: string; action: DecisionAction } }) =>
							this.handleDecisionRequest(req, req.params.id, req.params.action),
					},
					"/api/docs": {
						GET: async () => await this.handleListDocs(),
						POST: async (req: Request) => await this.handleCreateDoc(req),
					},
					"/api/doc/:id": {
						GET: async (req: Request & { params: { id: string } }) => await this.handleGetDoc(req.params.id),
					},
					"/api/docs/:id": {
						GET: async (req: Request & { params: { id: string } }) => await this.handleGetDoc(req.params.id),
						PUT: async (req: Request & { params: { id: string } }) => await this.handleUpdateDoc(req, req.params.id),
					},
					"/api/docs/:id/backlinks": {
						GET: async (req: Request & { params: { id: string } }) => {
							try {
								const doc = await this.core.readDocumentLink(req.params.id);
								if (!doc) return Response.json({ error: "Document not found" }, { status: 404 });
								return Response.json(
									await documentBacklinks(
										this.core,
										doc,
										"legacyId" in doc ? await this.core.allDecisions() : undefined,
									),
								);
							} catch (error) {
								return failedDocumentRead(error);
							}
						},
					},
					"/api/docs/:id/archive": {
						POST: async (req: Request & { params: { id: string } }) => await this.handleArchiveDocument(req.params.id),
					},
					"/api/drafts": {
						GET: async () => await this.handleListDrafts(),
					},
					"/api/drafts/:id/promote": {
						GET: async (req: Request & { params: { id: string } }) => this.handlePromoteDraft(req.params.id, req),
						POST: async (req: Request & { params: { id: string } }) =>
							await this.handlePromoteDraft(req.params.id, req),
					},
					"/api/milestones": {
						GET: async () => await this.handleListMilestones(),
						POST: async (req: Request) => await this.handleCreateMilestone(req),
					},
					"/api/milestones/archived": {
						GET: async () => await this.handleListArchivedMilestones(),
					},
					"/api/milestones/:id": {
						GET: async (req: Request & { params: { id: string } }) => await this.handleGetMilestone(req.params.id),
						PUT: async (req: Request & { params: { id: string } }) =>
							await this.handleUpdateMilestone(req, req.params.id),
						DELETE: async (req: Request & { params: { id: string } }) =>
							await this.handleRemoveMilestone(req, req.params.id),
					},
					"/api/milestones/:id/archive": {
						POST: async (req: Request & { params: { id: string } }) => await this.handleArchiveMilestone(req.params.id),
					},
					"/api/tasks/reorder": {
						POST: async (req: Request) => await this.handleReorderTask(req),
					},
					"/api/tasks/move": {
						POST: async (req: Request) => await this.handleMoveTasks(req),
					},
					"/api/tasks/cleanup": {
						GET: async (req: Request) => await this.handleCleanupPreview(req),
					},
					"/api/tasks/duplicates": {
						GET: async () => await this.handleGetDuplicateTasks(),
						POST: async (req: Request) => await this.handleRepairDuplicateTasks(req),
					},
					"/api/tasks/cleanup/execute": {
						POST: async (req: Request) => await this.handleCleanupExecute(req),
					},
					"/api/version": {
						GET: async () => await this.handleGetVersion(),
					},
					"/api/overview": {
						GET: async () => {
							try {
								await this.ensureServicesReady();
								return Response.json(await loadProjectOverview(this.core));
							} catch (error) {
								console.error("Error loading project overview:", error);
								return Response.json({ error: "Failed to load project overview" }, { status: 500 });
							}
						},
					},
					"/api/statistics": {
						GET: async (req: Request) => this.handleGetStatistics(req),
					},
					"/api/status": {
						GET: async () => await this.handleGetStatus(),
					},
					"/api/init": {
						POST: async (req: Request) => await this.handleInit(req),
					},
					"/api/search": {
						GET: async (req: Request) => await this.handleSearch(req),
					},
					// Serve files placed under backlog/assets at /assets/<relative-path>
					"/assets/*": {
						GET: async (req: Request) => await this.handleAssetRequest(req),
					},
				},
				fetch: async (req: Request, server: Server<unknown>) => {
					const rejected = rejectUntrustedBrowserRequest(req, server.port ?? finalPort);
					if (rejected) return rejected;
					const res = await this.handleRequest(req, server);

					// Disable caching for GET/HEAD so browser always fetches latest content
					if (req.method === "GET" || req.method === "HEAD") {
						applyNoStoreHeaders(res.headers);
					}

					return res;
				},
				error: this.handleError.bind(this),
				websocket: {
					open: (ws: ServerWebSocket) => {
						this.sockets.add(ws);
						ws.send(JSON.stringify(this.browserLoadingState));
						if (this.browserLoadingState.type === "loading") {
							void this.ensureServicesReady().catch(() => {});
						}
					},
					message(ws: ServerWebSocket) {
						ws.send("pong");
					},
					close: (ws: ServerWebSocket) => {
						this.sockets.delete(ws);
					},
				},
				/* biome-ignore format: keep cast on single line below for type narrowing */
			};
			// Native Bun routes bypass the fallback fetch handler.
			for (const methods of Object.values(serveOptions.routes)) {
				if (methods === spaIndexHtml) continue;
				const route = methods as Record<string, (req: Request) => Response | Promise<Response>>;
				for (const [method, handler] of Object.entries(route)) {
					route[method] = (req) => rejectUntrustedBrowserRequest(req, this.server?.port ?? finalPort) ?? handler(req);
				}
			}
			const bundleAssetDirectory = process.env[BUNDLE_ASSET_DIR_ENV]?.trim();
			if (bundleAssetDirectory) {
				this.runtimeWorkingDirectory = process.cwd();
				process.chdir(bundleAssetDirectory);
			}

			try {
				this.server = Bun.serve(serveOptions as unknown as Parameters<typeof Bun.serve>[0]) as Server<unknown>;
			} catch (error) {
				this.restoreRuntimeWorkingDirectory();
				throw error;
			}
			const url = `http://${BROWSER_HOST}:${finalPort}`;
			console.log(`🚀 EasyBacklog browser interface running at ${url}`);
			console.log(`📊 Project: ${this.projectName}`);
			const stopKey = process.platform === "darwin" ? "Cmd+C" : "Ctrl+C";
			console.log(`⏹️  Press ${stopKey} to stop the server`);

			if (shouldOpenBrowser) {
				console.log("🌐 Opening browser...");
				await this.openBrowser(url);
			} else {
				console.log("💡 Open your browser and navigate to the URL above");
			}
		} catch (error) {
			// Handle port already in use error
			const errorCode = (error as { code?: string })?.code;
			const errorMessage = (error as Error)?.message;
			if (errorCode === "EADDRINUSE" || errorMessage?.includes("address already in use")) {
				console.error(`\n❌ Error: Port ${finalPort} is already in use. Use --port to specify a different port.\n`);
				process.exit(1);
			}

			// Handle other errors
			console.error("❌ Failed to start server:", errorMessage || error);
			process.exit(1);
		}
	}

	private _stopping = false;

	private restoreRuntimeWorkingDirectory(): void {
		if (!this.runtimeWorkingDirectory) return;
		process.chdir(this.runtimeWorkingDirectory);
		this.runtimeWorkingDirectory = null;
	}

	async stop(): Promise<void> {
		if (this.taskBroadcastTimer) clearTimeout(this.taskBroadcastTimer);
		if (this._stopping) return;
		this._stopping = true;

		// Stop filesystem watcher first to reduce churn
		try {
			this.unsubscribeContentStore?.();
			this.unsubscribeContentStore = undefined;
		} catch {}

		this.core.disposeSearchService();
		this.core.disposeContentStore();
		this.restoreRuntimeWorkingDirectory();
		this.searchService = null;
		this.contentStore = null;
		this.servicesReadyPromise = null;
		this.servicesInitialized = false;
		this.browserLoadingState = { type: "loading", message: null };
		this.storeReadyBroadcasted = false;

		// Proactively close WebSocket connections
		for (const ws of this.sockets) {
			try {
				ws.close();
			} catch {}
		}
		this.sockets.clear();

		// Attempt to stop the server but don't hang forever
		if (this.server) {
			const serverRef = this.server;
			const stopPromise = (async () => {
				try {
					await serverRef.stop();
				} catch {}
			})();
			const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500));
			await Promise.race([stopPromise, timeout]);
			this.server = null;
			console.log("Server stopped");
		}

		this._stopping = false;
	}

	private async openBrowser(url: string): Promise<void> {
		try {
			await launchBrowser(url);
		} catch (error) {
			console.warn("⚠️  Failed to open browser automatically:", error);
			console.log("💡 Please open your browser manually and navigate to the URL above");
		}
	}

	private async handleAssetRequest(req: Request): Promise<Response> {
		try {
			const url = new URL(req.url);
			const pathname = decodeURIComponent(url.pathname || "");
			const prefix = "/assets/";
			if (!pathname.startsWith(prefix)) return new Response("Not Found", { status: 404 });

			// Path relative to backlog/assets
			const relPath = pathname.slice(prefix.length);

			// disallow traversal
			if (relPath.includes("..")) return new Response("Not Found", { status: 404 });

			// derive backlog root from docsDir (parent of backlog/docs)
			const docsDir = this.core.filesystem.docsDir;
			const backlogRoot = dirname(docsDir);
			const assetsRoot = join(backlogRoot, "assets");
			const filePath = join(assetsRoot, relPath);

			if (!filePath.startsWith(assetsRoot)) return new Response("Not Found", { status: 404 });

			const file = Bun.file(filePath);
			if (!(await file.exists())) return new Response("Not Found", { status: 404 });

			const ext = (filePath.match(/\.([^./]+)$/) || [])[1]?.toLowerCase() || "";
			const mimeMap: Record<string, string> = {
				png: "image/png",
				jpg: "image/jpeg",
				jpeg: "image/jpeg",
				gif: "image/gif",
				svg: "image/svg+xml",
				webp: "image/webp",
				avif: "image/avif",
				pdf: "application/pdf",
				txt: "text/plain",
				css: "text/css",
				js: "application/javascript",
			};

			const mime = mimeMap[ext] ?? "application/octet-stream";
			return new Response(file, { headers: { "Content-Type": mime } });
		} catch (error) {
			console.error("Error serving asset:", error);
			return new Response("Internal Server Error", { status: 500 });
		}
	}

	private async handleRequest(req: Request, server: Server<unknown>): Promise<Response> {
		// Handle WebSocket upgrade
		if (req.headers.get("upgrade") === "websocket") {
			const success = server.upgrade(req, { data: undefined });
			if (success) {
				return new Response(null, { status: 101 }); // WebSocket upgrade response
			}
			return new Response("WebSocket upgrade failed", { status: 400 });
		}

		// For all other routes, return 404 since routes should handle all valid paths
		return new Response("Not Found", { status: 404 });
	}

	// Task handlers
	private async handleListTasks(req: Request): Promise<Response> {
		let refreshCrossBranch = this.servicesInitialized;
		await this.ensureServicesReady();
		const url = new URL(req.url);

		const assignee = url.searchParams.get("assignee") || undefined;
		const parent = url.searchParams.get("parent") || undefined;
		const priorityParam = url.searchParams.get("priority") || undefined;
		// The browser reads the cross-branch corpus the server already keeps in the content store, so
		// the default must not fall back to re-reading the working copy on every list request.
		const crossBranch = url.searchParams.get("crossBranch") !== "false";
		const excludeStatusParams = taskFilterValues(
			url.searchParams,
			"excludeStatus",
			"exclude-status",
			"excludeStatuses",
			"exclude-statuses",
		);
		const config = await this.core.filesystem.loadConfig();
		let priority: string | undefined;
		if (priorityParam) {
			const normalizedPriority = resolvePriorityValue(priorityParam, config);
			if (!normalizedPriority) {
				return Response.json(
					{ error: `Invalid priority filter. Valid values are: ${formatValidPriorityValues(config)}` },
					{ status: 400 },
				);
			}
			priority = normalizedPriority;
		}

		let excludeStatus: string[] | undefined;
		if (excludeStatusParams.length > 0) {
			const { values, invalid, validStatuses } = await getCanonicalStatuses(excludeStatusParams, this.core);
			if (invalid.length > 0) {
				return Response.json(
					{
						error: `Invalid excludeStatus filter: ${invalid.join(", ")}. Valid statuses are: ${formatValidStatuses(validStatuses)}`,
					},
					{ status: 400 },
				);
			}
			excludeStatus = values.length > 0 ? values : undefined;
		}

		// Resolve parent task ID if provided
		let parentTaskId: string | undefined;
		if (parent) {
			let parentTask: Task | null;
			try {
				parentTask = await this.core.getTask(parent, { refreshCrossBranch });
				refreshCrossBranch = false;
				if (!parentTask) {
					parentTask = await this.core.getTask(ensurePrefix(parent), { refreshCrossBranch: false });
				}
			} catch (error) {
				if (isAmbiguousTaskIdError(error)) {
					return Response.json({ error: error.message }, { status: 409 });
				}
				throw error;
			}
			if (!parentTask) {
				const normalizedParent = ensurePrefix(parent);
				return Response.json({ error: `Parent task ${normalizedParent} not found` }, { status: 404 });
			}
			parentTaskId = parentTask.id;
		}

		// Use Core.queryTasks which handles all filtering and cross-branch logic
		const tasks = await this.core.queryTasks({
			filters: {
				...taskQueryFilters(url),
				excludeStatus,
				assignee,
				priority,
				parentTaskId,
			},
			includeCrossBranch: crossBranch,
			refreshCrossBranch,
		});

		return Response.json(tasks.map(taskRow));
	}

	private async handleSearch(req: Request): Promise<Response> {
		try {
			const url = new URL(req.url);
			const query = url.searchParams.get("query") ?? undefined;
			const limitParam = url.searchParams.get("limit");
			const typeParams = [...url.searchParams.getAll("type"), ...url.searchParams.getAll("types")];

			const excludeStatusParams = taskFilterValues(
				url.searchParams,
				"excludeStatus",
				"exclude-status",
				"excludeStatuses",
				"exclude-statuses",
			);
			const priorityParamsRaw = url.searchParams.getAll("priority");
			const projectParamsRaw = url.searchParams.getAll("project");
			const assigneeParamsRaw = [...url.searchParams.getAll("assignee"), ...url.searchParams.getAll("assignees")];

			const modifiedFileParamsRaw = [
				...url.searchParams.getAll("modifiedFile"),
				...url.searchParams.getAll("modifiedFiles"),
			];
			const assigneesCsv = url.searchParams.get("assignees");
			if (assigneesCsv) {
				assigneeParamsRaw.push(...assigneesCsv.split(","));
			}
			const modifiedFilesCsv = url.searchParams.get("modifiedFiles");
			if (modifiedFilesCsv) {
				modifiedFileParamsRaw.push(...modifiedFilesCsv.split(","));
			}

			let limit: number | undefined;
			if (limitParam) {
				const parsed = Number.parseInt(limitParam, 10);
				if (Number.isNaN(parsed) || parsed <= 0) {
					return Response.json({ error: "limit must be a positive integer" }, { status: 400 });
				}
				limit = parsed;
			}

			let types: SearchResultType[] | undefined;
			if (typeParams.length > 0) {
				const allowed: SearchResultType[] = ["task", "document", "decision"];
				const normalizedTypes = typeParams
					.map((value) => value.toLowerCase())
					.filter((value): value is SearchResultType => {
						return allowed.includes(value as SearchResultType);
					});
				if (normalizedTypes.length === 0) {
					return Response.json({ error: "type must be task, document or decision" }, { status: 400 });
				}
				types = normalizedTypes;
			}

			const filters: SearchFilters = taskQueryFilters(url);
			if (excludeStatusParams.length > 0) {
				const { values, invalid, validStatuses } = await getCanonicalStatuses(excludeStatusParams, this.core);
				if (invalid.length > 0) {
					return Response.json(
						{
							error: `Invalid excludeStatus filter: ${invalid.join(", ")}. Valid statuses are: ${formatValidStatuses(validStatuses)}`,
						},
						{ status: 400 },
					);
				}
				filters.excludeStatus = values.length === 1 ? values[0] : values;
			}

			if (priorityParamsRaw.length > 0) {
				const config = await this.core.filesystem.loadConfig();
				const normalizedPriorities = priorityParamsRaw.map((value) => resolvePriorityValue(value, config));
				const invalidPriority = priorityParamsRaw[normalizedPriorities.findIndex((value) => !value)];
				if (invalidPriority) {
					return Response.json(
						{
							error: `Unsupported priority '${invalidPriority}'. Use ${formatValidPriorityValues(config)}.`,
						},
						{ status: 400 },
					);
				}
				const casted = normalizedPriorities.filter((value): value is SearchPriorityFilter => Boolean(value));
				filters.priority = casted.length === 1 ? casted[0] : casted;
			}

			if (projectParamsRaw.length > 0) {
				const config = await this.core.filesystem.loadConfig();
				if (getProjectValues(config).length === 0) {
					return Response.json(
						{ error: noProjectsConfiguredMessage(this.core.filesystem.configFilePath) },
						{ status: 400 },
					);
				}
				const { values: canonicalProjects, invalid } = resolveProjectValues(projectParamsRaw, config);
				if (invalid.length > 0) {
					return Response.json(
						{
							error: `Unsupported project '${invalid[0]}'. Use ${formatValidProjectValues(config)}.`,
						},
						{ status: 400 },
					);
				}
				filters.project = canonicalProjects.length === 1 ? canonicalProjects[0] : canonicalProjects;
			}

			if (assigneeParamsRaw.length > 0) {
				const normalizedAssignees = assigneeParamsRaw.map((value) => value.trim()).filter((value) => value.length > 0);
				if (normalizedAssignees.length > 0) {
					filters.assignee = normalizedAssignees.length === 1 ? normalizedAssignees[0] : normalizedAssignees;
				}
			}

			if (modifiedFileParamsRaw.length > 0) {
				const normalizedModifiedFiles = modifiedFileParamsRaw
					.map((value) => value.trim())
					.filter((value) => value.length > 0);
				if (normalizedModifiedFiles.length > 0) {
					filters.modifiedFiles =
						normalizedModifiedFiles.length === 1 ? normalizedModifiedFiles[0] : normalizedModifiedFiles;
				}
			}

			const servicesWereReady = this.servicesInitialized;
			const searchService = await this.getSearchServiceInstance();
			if (servicesWereReady && (!types || types.includes("task"))) {
				await this.core.refreshTasksForTaskRead();
			}

			if (!types || types.includes("decision")) searchService.setDecisions(await this.core.filesystem.listDecisions());
			const results = searchService.search({ query, limit, types, filters });
			// Fuse match values can contain the entire task body.
			return Response.json(
				results.map((result) =>
					result.type === "task" ? { type: result.type, score: result.score, task: taskRow(result.task) } : result,
				),
			);
		} catch (error) {
			console.error("Error performing search:", error);
			return Response.json({ error: "Search failed" }, { status: 500 });
		}
	}

	private async handleCreateTask(req: Request): Promise<Response> {
		const payload = await req.json();

		if (!payload || typeof payload.title !== "string" || payload.title.trim().length === 0) {
			return Response.json({ error: "Title is required" }, { status: 400 });
		}
		if (!validAttachments(payload))
			return Response.json({ error: "Expected lists of document or reference strings" }, { status: 400 });
		const dueDate = parseDueDatePayload(payload.dueDate, false);
		if (!dueDate.ok) return Response.json({ error: dueDate.error }, { status: 400 });

		const acceptanceCriteria = Array.isArray(payload.acceptanceCriteriaItems)
			? payload.acceptanceCriteriaItems
					.map((item: { text?: string; checked?: boolean }) => ({
						text: String(item?.text ?? ""),
						checked: Boolean(item?.checked),
					}))
					.filter((item: { text: string }) => item.text.length > 0)
			: [];
		const definitionOfDoneAdd = Array.isArray(payload.definitionOfDoneAdd)
			? payload.definitionOfDoneAdd.map((item: unknown) => String(item ?? "")).filter((item: string) => item.length > 0)
			: [];
		const disableDefinitionOfDoneDefaults = Boolean(payload.disableDefinitionOfDoneDefaults);

		try {
			const milestone = typeof payload.milestone === "string" ? payload.milestone : undefined;

			const { task: createdTask } = await this.core.createTaskFromInput({
				force: payload.force === true,
				title: payload.title,
				dueDate: dueDate.value ?? undefined,
				description: payload.description,
				status: payload.status,
				priority: payload.priority,
				type: typeof payload.type === "string" ? payload.type : undefined,
				project: typeof payload.project === "string" ? payload.project : undefined,
				milestone,
				labels: payload.labels,
				assignee: payload.assignee,
				dependencies: payload.dependencies,
				references: payload.references,
				documentation: payload.documentation,
				decisions: payload.decisions,
				modifiedFiles: payload.modifiedFiles,
				parentTaskId: payload.parentTaskId,
				implementationPlan: payload.implementationPlan,
				implementationNotes: payload.implementationNotes,
				finalSummary: payload.finalSummary,
				acceptanceCriteria,
				definitionOfDoneAdd,
				disableDefinitionOfDoneDefaults,
			});
			return Response.json(createdTask, { status: 201 });
		} catch (error) {
			const problem = taskWriteProblem(error);
			if (problem) return problem;
			if (isCreateLockError(error)) {
				const message = error instanceof Error ? error.message : "Failed to create task";
				return Response.json({ error: message }, { status: 409 });
			}
			const message = formatErrorForWeb(error instanceof Error ? error.message : "Failed to create task");
			return Response.json({ error: message }, { status: 400 });
		}
	}

	/**
	 * Resolve the one task a detail read is about, or the response that explains why it could not be
	 * resolved. Shared so every detail endpoint fails closed on an ambiguous ID the same way.
	 */
	private async resolveDetailTask(taskId: string): Promise<Task | Response> {
		if (!isValidTaskId(taskId)) return Response.json({ error: `Invalid task ID: ${taskId}` }, { status: 400 });
		if (isDraftId(taskId)) {
			try {
				const draft = await this.core.filesystem.loadDraft(taskId);
				return draft ?? Response.json({ error: `Task ${taskId} not found` }, { status: 404 });
			} catch (error) {
				if (isAmbiguousIdError(error)) {
					return Response.json({ error: error.message }, { status: 409 });
				}
				throw error;
			}
		}
		let resolvedTask: Task | null;
		try {
			resolvedTask = await this.core.getTask(taskId);
		} catch (error) {
			if (!isAmbiguousTaskIdError(error)) throw error;
			const message = error.candidates.some((candidate) => !isAbsolute(candidate))
				? `Task ID ${taskId} is ambiguous. Repair duplicate task IDs before opening it.`
				: error.message;
			return Response.json({ error: message }, { status: 409 });
		}
		return resolvedTask ?? Response.json({ error: `Task ${taskId} not found` }, { status: 404 });
	}

	/**
	 * One task, as a detail read returns it: the record plus the relationships derived at read time,
	 * so the browser gets the dependency graph in the same response that opens the task.
	 */
	private async handleGetTask(taskId: string): Promise<Response> {
		const resolved = await this.resolveDetailTask(taskId);
		if (resolved instanceof Response) return resolved;
		await this.ensureServicesReady();
		const detail = await loadTaskDetail(this.core, resolved, { includeCrossBranch: true });
		const linked = new Set(detail.documentLinks?.map((link) => link.value));
		for (const value of new Set(detail.documentation)) {
			if (linked.has(value) || webAddress(value)) continue;
			const file = !detail.branch && localDocumentPath(value) ? await this.resolveTaskFile(value, true) : null;
			detail.documentLinks ??= [];
			detail.documentLinks.push({ value, missing: typeof file !== "string" });
		}
		return Response.json(detail);
	}

	private async handleOpenTaskFile(req: Request, taskId: string): Promise<Response> {
		const origin = req.headers.get("origin");
		if (origin && origin !== new URL(req.url).origin)
			return Response.json({ error: "Invalid request origin" }, { status: 403 });
		if (!req.headers.get("content-type")?.startsWith("application/json"))
			return Response.json({ error: "Expected JSON" }, { status: 415 });
		const task = await this.resolveDetailTask(taskId);
		if (task instanceof Response) return task;
		let path: unknown;
		try {
			path = (await req.json()).path;
		} catch {
			return Response.json({ error: "Expected JSON" }, { status: 400 });
		}
		if (
			typeof path !== "string" ||
			(!task.modifiedFiles?.includes(path) &&
				(!task.documentation?.includes(path) || documentReferenceKey(path) || task.branch))
		) {
			return Response.json(
				{ error: "File is not listed in this task's modified files or documentation" },
				{ status: 404 },
			);
		}
		return this.openProjectFile(await this.resolveTaskFile(path, task.documentation?.includes(path)));
	}

	private async openProjectFile(filePath: string | Response) {
		if (typeof filePath !== "string") return filePath;
		try {
			const opened = await openInEditor(filePath, await this.core.filesystem.loadConfig(), { wait: false });
			return opened
				? Response.json({ success: true })
				: Response.json(
						{ error: "Could not open the editor. Set defaultEditor with backlog config set defaultEditor <command>." },
						{ status: 503 },
					);
		} catch {
			return Response.json({ error: "File not found or unavailable" }, { status: 404 });
		}
	}

	private async resolveTaskFile(path: string, allowFragment = false): Promise<string | Response> {
		const normalized = localDocumentPath(path);
		if (!normalized || isAbsolute(normalized)) {
			return Response.json({ error: "Only files inside the project can be opened" }, { status: 400 });
		}
		try {
			const root = await realpath(this.core.filesystem.rootDir);
			const filePath = await realpath(resolve(root, normalized)).catch((err) => {
				// A literal filename containing "#" takes precedence over a section link.
				const hash = normalized.indexOf("#", 1);
				if (!allowFragment || hash < 0 || err.code !== "ENOENT") throw err;
				return realpath(resolve(root, normalized.slice(0, hash)));
			});
			const withinRoot = relative(root, filePath);
			if (withinRoot === ".." || withinRoot.startsWith(`..${sep}`) || isAbsolute(withinRoot)) {
				return Response.json({ error: "Only files inside the project can be opened" }, { status: 403 });
			}
			const file = Bun.file(filePath);
			const stat = await file.stat();
			if (!stat.isFile()) return Response.json({ error: "Path is not a file" }, { status: 400 });
			return filePath;
		} catch {
			return Response.json({ error: "File not found or unavailable" }, { status: 404 });
		}
	}

	private async handleUpdateTask(req: Request, taskId: string): Promise<Response> {
		const updates = await req.json();
		if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
			return Response.json({ error: "Invalid task update" }, { status: 400 });
		}
		const dueDate = parseDueDatePayload(updates.dueDate, true);
		if (!dueDate.ok) return Response.json({ error: dueDate.error }, { status: 400 });

		const updateInput: TaskUpdateInput = { force: updates.force === true };
		if ("expectedRevision" in updates) {
			if (typeof updates.expectedRevision !== "string" || !updates.expectedRevision) {
				return Response.json({ error: "expectedRevision must be a non-empty string." }, { status: 400 });
			}
			updateInput.expectedRevision = updates.expectedRevision;
		}
		for (const [field, inputField] of [
			["definitionOfDoneRemove", "removeDefinitionOfDone"],
			["definitionOfDoneCheck", "checkDefinitionOfDone"],
			["definitionOfDoneUncheck", "uncheckDefinitionOfDone"],
		] as const) {
			if (!(field in updates)) continue;
			const indices = updates[field];
			if (
				!Array.isArray(indices) ||
				indices.some((value: unknown) => typeof value !== "number" || !Number.isFinite(value))
			) {
				return Response.json({ error: `${field} must be an array of finite numbers.` }, { status: 400 });
			}
			updateInput[inputField] = indices;
		}

		if ("title" in updates && typeof updates.title === "string") {
			updateInput.title = updates.title;
		}

		if ("dueDate" in updates) {
			updateInput.dueDate = dueDate.value ?? null;
		}

		if ("description" in updates && typeof updates.description === "string") {
			updateInput.description = updates.description;
		}

		if ("status" in updates && typeof updates.status === "string") {
			updateInput.status = updates.status;
		}

		if ("priority" in updates && typeof updates.priority === "string") {
			updateInput.priority = updates.priority;
		}

		if ("type" in updates && typeof updates.type === "string") {
			updateInput.type = updates.type;
		}

		if ("project" in updates && (typeof updates.project === "string" || updates.project === null)) {
			updateInput.project = updates.project;
		}

		if ("milestone" in updates && (typeof updates.milestone === "string" || updates.milestone === null)) {
			updateInput.milestone = updates.milestone;
		}

		if ("labels" in updates && Array.isArray(updates.labels)) {
			updateInput.labels = updates.labels;
		}

		if ("assignee" in updates && Array.isArray(updates.assignee)) {
			updateInput.assignee = updates.assignee;
		}

		if ("dependencies" in updates && Array.isArray(updates.dependencies)) {
			updateInput.dependencies = updates.dependencies;
		}

		if (!validAttachments(updates))
			return Response.json({ error: "Expected lists of document or reference strings" }, { status: 400 });
		if (updates.decisions !== undefined) updateInput.decisions = updates.decisions;
		if (updates.documentation !== undefined) updateInput.documentation = updates.documentation;
		if ("references" in updates && Array.isArray(updates.references)) {
			updateInput.references = updates.references;
		}

		if ("modifiedFiles" in updates && Array.isArray(updates.modifiedFiles)) {
			updateInput.modifiedFiles = updates.modifiedFiles;
		}

		if ("implementationPlan" in updates && typeof updates.implementationPlan === "string") {
			updateInput.implementationPlan = updates.implementationPlan;
		}

		if ("implementationNotes" in updates && typeof updates.implementationNotes === "string") {
			updateInput.implementationNotes = updates.implementationNotes;
		}

		if (isDraftId(taskId) && ("askQuestion" in updates || "answerQuestion" in updates)) {
			return Response.json({ error: "Questions are available on tasks after draft promotion." }, { status: 400 });
		}
		if (updates.askQuestion !== undefined) updateInput.askQuestion = updates.askQuestion;
		if (updates.answerQuestion !== undefined) updateInput.answerQuestion = updates.answerQuestion;
		if ("commentsAppend" in updates && Array.isArray(updates.commentsAppend)) {
			const author =
				typeof updates.commentAuthor === "string" && updates.commentAuthor.trim().length > 0
					? updates.commentAuthor.trim()
					: undefined;
			updateInput.appendComments = updates.commentsAppend
				.map((body: unknown) => ({
					body: String(body ?? "").trim(),
					...(author && { author }),
				}))
				.filter((comment: { body: string }) => comment.body.length > 0);
		}

		if ("finalSummary" in updates && typeof updates.finalSummary === "string") {
			updateInput.finalSummary = updates.finalSummary;
		}

		if ("acceptanceCriteriaItems" in updates && Array.isArray(updates.acceptanceCriteriaItems)) {
			updateInput.acceptanceCriteria = updates.acceptanceCriteriaItems
				.map((item: { text?: string; checked?: boolean }) => ({
					text: String(item?.text ?? ""),
					checked: Boolean(item?.checked),
				}))
				.filter((item: { text: string }) => item.text.length > 0);
		}

		if ("addDefinitionOfDone" in updates && Array.isArray(updates.addDefinitionOfDone)) {
			updateInput.addDefinitionOfDone = updates.addDefinitionOfDone.map((item: { text?: string }) => ({
				text: String(item?.text ?? ""),
				checked: false,
			}));
		} else if ("definitionOfDoneAdd" in updates && Array.isArray(updates.definitionOfDoneAdd)) {
			updateInput.addDefinitionOfDone = updates.definitionOfDoneAdd
				.map((item: unknown) => ({ text: String(item ?? ""), checked: false }))
				.filter((item: { text: string }) => item.text.length > 0);
		}

		try {
			// editTaskOrDraft keeps a draft a draft, or promotes it when a real status is requested.
			const demoting = updateInput.status?.trim().toLowerCase() === "draft";
			if (updates.expectedImpact !== undefined && (!demoting || typeof updates.expectedImpact !== "string")) {
				return Response.json({ error: "Invalid demotion preview revision" }, { status: 400 });
			}
			if (isDraftId(taskId) || demoting) {
				const result = await this.core.editTaskOrDraft(taskId, updateInput, undefined, {
					expectedImpact: updates.expectedImpact,
				});
				if (result.oldId) this.broadcastDataUpdated();
				return Response.json({
					...result.task,
					...(result.oldId
						? { oldId: result.oldId, newId: result.task.id, cleanedTaskIds: result.cleanedTaskIds }
						: {}),
				});
			}
			return Response.json(await this.core.updateTaskFromInput(taskId, updateInput));
		} catch (error) {
			const problem = taskWriteProblem(error);
			if (problem) return problem;
			if (error instanceof RecordChangedError) {
				return Response.json({ error: error.message, code: "TASK_CHANGED" }, { status: 409 });
			}
			const message = formatErrorForWeb(error instanceof Error ? error.message : "Failed to update task");
			// Editing a task into the Draft status demotes it, so the same "already moved" report the
			// demote endpoint makes applies here: refresh, and do not invite a retry.
			const demotionState = readMovedState(error, "demotionState");
			if (demotionState) {
				this.broadcastDataUpdated();
				const demotionFailureCause = readDemotionFailureCause(error);
				return Response.json(
					{ error: message, demotionState, ...(demotionFailureCause ? { demotionFailureCause } : {}) },
					{ status: 500 },
				);
			}
			const conflict = isAmbiguousIdError(error) || isAmbiguousTaskIdError(error) || isTaskLockError(error);
			return Response.json({ error: message }, { status: conflict ? 409 : 400 });
		}
	}

	/**
	 * POST /api/docs/<id>/archive: the archive the CLI runs, for
	 * the Archive button of the document pages. Core decides everything; this maps its
	 * answer to HTTP the way the task archive route does: 404 when no record claims the ID, 409 for an
	 * ambiguous ID, 400 with core's message for a refusal, and 500 with `archiveState` when the record
	 * moved and only the commit failed, so the page treats it as archived.
	 */
	private async handleArchiveDocument(id: string): Promise<Response> {
		try {
			if (!(await this.core.archiveDocument(id))) {
				return Response.json({ error: documentNotFoundMessage(id) }, { status: 404 });
			}
			this.broadcastDataUpdated();
			return Response.json({ success: true });
		} catch (error) {
			if (isTaskLockError(error))
				return Response.json({ error: error.message, code: "DOCUMENT_BUSY" }, { status: 409 });
			if (isAmbiguousIdError(error)) {
				return Response.json({ error: error.message }, { status: 409 });
			}
			if (error instanceof RecordRefusedError) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			const archiveState = readMovedState(error, "archiveState");
			if (archiveState) {
				this.broadcastDataUpdated();
				console.error("Error archiving document after it moved:", error);
				return Response.json({ error: (error as Error).message, archiveState }, { status: 500 });
			}
			throw error;
		}
	}

	private async handleListArchiveCategory(kind: string): Promise<Response> {
		switch (kind) {
			case "drafts":
				return Response.json(await this.core.filesystem.listArchivedDrafts());
			case "documents":
				return Response.json(await this.core.filesystem.listArchivedDocuments());
			case "milestones":
				return Response.json(await this.core.filesystem.listArchivedMilestones());
			default:
				return Response.json({ error: "Unknown archive category" }, { status: 404 });
		}
	}
	private async handleDeleteArchiveCategory(req: Request, kind: string, id: string): Promise<Response> {
		let body: unknown;
		try {
			body = await req.json();
		} catch {
			return Response.json({ error: "Explicit deletion confirmation required" }, { status: 400 });
		}
		if (!body || typeof body !== "object" || !("confirmed" in body) || body.confirmed !== true)
			return Response.json({ error: "Explicit deletion confirmation required" }, { status: 400 });
		try {
			let result: unknown;
			let cleanedTaskIds: string[] | undefined;
			const expectedImpact = "expectedImpact" in body ? body.expectedImpact : undefined;
			if (expectedImpact !== undefined && typeof expectedImpact !== "string")
				return Response.json({ error: "Invalid preview revision" }, { status: 400 });
			if (kind === "tasks") {
				const deleted = await this.core.deleteTask(id, undefined, { expectedImpact });
				result = deleted.success;
				cleanedTaskIds = deleted.cleanedTaskIds;
			} else if (kind === "documents") result = await this.core.deleteDocument(id);
			else if (kind === "drafts" || kind === "milestones")
				result = await this.core.deleteAuxiliaryRecord(
					kind === "drafts" ? "draft" : "milestone",
					id,
					undefined,
					expectedImpact,
				);
			else return Response.json({ error: "Unknown archive category" }, { status: 404 });
			if (!result) return Response.json({ error: `Archived record not found: ${id}` }, { status: 404 });
			this.broadcastDataUpdated(kind === "milestones" ? "milestones" : "tasks");
			return Response.json({ success: true, cleanedTaskIds });
		} catch (error) {
			if (error instanceof ChangeNotCommittedError || error instanceof TaskDeletionAppliedError) {
				this.broadcastDataUpdated(kind === "milestones" ? "milestones" : "tasks");
				return Response.json({ success: true, warning: error.message });
			}
			const conflict =
				error instanceof RecordChangedError ||
				error instanceof RecordRefusedError ||
				isAmbiguousIdError(error) ||
				isAmbiguousTaskIdError(error) ||
				isCreateLockError(error) ||
				isTaskLockError(error);
			return Response.json(
				{ error: error instanceof Error ? error.message : "Delete failed" },
				{ status: conflict ? 409 : 500 },
			);
		}
	}

	private async handleRestoreArchiveCategory(kind: string, id: string): Promise<Response> {
		try {
			let restored: unknown;
			if (kind === "documents") restored = await this.core.restoreDocument(id);
			else if (kind === "drafts" || kind === "milestones")
				restored = await this.core.restoreAuxiliaryRecord(kind === "drafts" ? "draft" : "milestone", id);
			else return Response.json({ error: "Unknown archive category" }, { status: 404 });
			if (!restored) return Response.json({ error: `Archived record not found: ${id}` }, { status: 404 });
			this.broadcastDataUpdated(kind === "milestones" ? "milestones" : "tasks");
			return Response.json({ success: true });
		} catch (error) {
			if (error instanceof ChangeNotCommittedError) {
				this.broadcastDataUpdated(kind === "milestones" ? "milestones" : "tasks");
				return Response.json({ success: true, warning: error.message });
			}
			const conflict =
				error instanceof RecordRefusedError ||
				isAmbiguousIdError(error) ||
				isAmbiguousTaskIdError(error) ||
				isCreateLockError(error) ||
				isTaskLockError(error);
			return Response.json(
				{ error: error instanceof Error ? error.message : "Restore failed" },
				{ status: conflict ? 409 : 500 },
			);
		}
	}

	private async handleListArchivedTasks(): Promise<Response> {
		const tasks = await this.core.filesystem.listArchivedTasks({ summary: true });
		return Response.json(tasks.map((task) => ({ ...taskRow(task), source: "archived" })));
	}

	private async handleRestoreTask(id: string): Promise<Response> {
		try {
			if (!(await this.core.restoreTask(id))) return Response.json({ error: taskNotFoundMessage(id) }, { status: 404 });
			this.broadcastDataUpdated();
			return Response.json({ success: true });
		} catch (error) {
			if (error instanceof ChangeNotCommittedError) {
				this.broadcastDataUpdated();
				return Response.json({ success: true, warning: error.message });
			}
			const conflict =
				isAmbiguousTaskIdError(error) ||
				isCreateLockError(error) ||
				isTaskLockError(error) ||
				error instanceof RecordRefusedError;
			return Response.json(
				{ error: error instanceof Error ? error.message : "Failed to restore task" },
				{ status: conflict ? 409 : 500 },
			);
		}
	}

	private async handleArchiveTask(taskId: string): Promise<Response> {
		try {
			if (!(await this.core.archiveTask(taskId))) {
				return Response.json({ error: taskNotFoundMessage(taskId) }, { status: 404 });
			}
			this.broadcastDataUpdated();
			return Response.json({ success: true });
		} catch (error) {
			if (error instanceof RecordRefusedError) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			// The task reached the archive and the commit after that failed. Say so, and refresh:
			// a client told only "error" would offer to archive a task that is already archived.
			const archiveState = readMovedState(error, "archiveState");
			if (archiveState) {
				this.broadcastDataUpdated();
				const message = error instanceof Error ? error.message : "Failed to archive task";
				console.error("Error archiving task after it moved:", error);
				return Response.json({ error: message, archiveState }, { status: 500 });
			}
			if (isAmbiguousTaskIdError(error)) {
				return Response.json({ error: error.message }, { status: 409 });
			}
			throw error;
		}
	}

	private async handleDemoteTask(req: Request, taskId: string): Promise<Response> {
		try {
			if (req.method === "GET") return Response.json(await this.core.previewTaskRemoval(taskId, "demote"));
			const { expectedImpact } = await this.readOptionalJsonBody(req);
			if (expectedImpact !== undefined && typeof expectedImpact !== "string")
				return Response.json({ error: "Invalid preview revision" }, { status: 400 });
			const { success, newId, cleanedTaskIds } = await this.core.demoteTask(taskId, undefined, { expectedImpact });
			if (!success) {
				return Response.json({ error: taskNotFoundMessage(taskId) }, { status: 404 });
			}

			this.broadcastDataUpdated();
			return Response.json({ success: true, oldId: taskId, newId, cleanedTaskIds });
		} catch (error) {
			if (error instanceof MilestoneOperationError) return Response.json({ error: error.message }, { status: 400 });
			if (error instanceof RecordChangedError) return Response.json({ error: error.message }, { status: 409 });
			if (error instanceof Error && error.message.startsWith("Task not found:"))
				return Response.json({ error: error.message }, { status: 404 });
			const message = error instanceof Error ? error.message : "Failed to demote task";
			const conflict = isAmbiguousTaskIdError(error) || isCreateLockError(error) || isTaskLockError(error);
			const knownDemotionState = readMovedState(error, "demotionState");
			const demotionFailureCause = readDemotionFailureCause(error);
			if (knownDemotionState) {
				this.broadcastDataUpdated();
			}
			if (!conflict) {
				console.error("Error demoting task:", error);
			}
			const status = knownDemotionState ? 500 : conflict ? 409 : 500;
			return Response.json(
				{
					error: message,
					...(knownDemotionState ? { demotionState: knownDemotionState } : {}),
					...(demotionFailureCause ? { demotionFailureCause } : {}),
				},
				{ status },
			);
		}
	}

	private async handleGetStatuses(): Promise<Response> {
		const statuses = await getValidStatuses(this.core);
		return Response.json(statuses);
	}

	private async decisionResponse(run: () => Promise<unknown>, status = 200) {
		try {
			return Response.json(await run(), { status });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof RecordChangedError)
				return Response.json({ error: message, code: "DOCUMENT_CHANGED" }, { status: 409 });
			return Response.json(
				{ error: message },
				{
					status: message.startsWith("Decision not found")
						? 404
						: message.startsWith("Ambiguous") || isCreateLockError(error)
							? 409
							: 400,
				},
			);
		}
	}
	private async handleDecisionRequest(
		req: Request,
		id: string,
		action?: DecisionAction | "archive" | "restore" | "delete" | "open-in-editor",
	): Promise<Response> {
		if (action === "delete")
			return this.decisionResponse(async () =>
				this.core.deleteDecision(id, req.body ? (await req.json()).expectedRevision : undefined),
			);
		if (action === "open-in-editor") {
			const origin = req.headers.get("origin");
			if (origin && origin !== new URL(req.url).origin)
				return Response.json({ error: "Invalid request origin" }, { status: 403 });
			if (!req.headers.get("content-type")?.startsWith("application/json"))
				return Response.json({ error: "Expected JSON" }, { status: 415 });
			const record = await readDecision(this.core, id).catch(() => null);
			if (!record || record.archived || !/^decision-/i.test(record.id))
				return Response.json({ error: "Active decision not found" }, { status: 404 });
			const path = relative(this.core.filesystem.rootDir, this.core.filesystem.decisionFilePath(record));
			return this.openProjectFile(await this.resolveTaskFile(path));
		}
		if (action === "archive" || action === "restore")
			return this.decisionResponse(async () =>
				this.core.moveDecision(id, action === "archive", req.body ? (await req.json()).expectedRevision : undefined),
			);
		if (action && !decisionActions.includes(action)) return new Response(null, { status: 404 });
		try {
			const body = req.body ? await req.json() : {};
			if (!body || typeof body !== "object" || Array.isArray(body))
				throw new RecordRefusedError("Invalid request payload");
			if (
				body.expectedRevision !== undefined &&
				(typeof body.expectedRevision !== "string" || !body.expectedRevision)
			) {
				throw new RecordRefusedError("expectedRevision must be a non-empty string.");
			}
			if (!action && isDraftId(id)) throw new RecordRefusedError("Only answers on active tasks can become decisions.");
			if (action === "supersede" && body.by === undefined) {
				if (body.existingId !== undefined) {
					const superseded = await changeDecision(this.core, id, action, body.existingId, body.expectedRevision);
					return Response.json({
						superseded,
						successor: await readDecision(this.core, superseded.supersededBy ?? body.existingId),
						createdSuccessor: false,
					});
				}
				if (body.title !== undefined) return Response.json(await this.core.supersedeWithNewDecision(id, body));
			}
			const doc = action
				? await changeDecision(this.core, id, action, body.by, body.expectedRevision)
				: await this.core.promoteTaskAnswer(id, body.number, body);
			return Response.json(doc);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (error instanceof RecordChangedError)
				return Response.json({ error: message, code: action ? "DOCUMENT_CHANGED" : "TASK_CHANGED" }, { status: 409 });
			if (
				isAmbiguousIdError(error) ||
				isAmbiguousTaskIdError(error) ||
				isTaskLockError(error) ||
				isCreateLockError(error)
			)
				return Response.json({ error: message }, { status: 409 });
			if (message.startsWith("Decision not found:") || message.startsWith("Task not found:"))
				return Response.json({ error: message }, { status: 404 });
			return Response.json(
				{ error: message },
				{
					status:
						error instanceof SyntaxError ||
						error instanceof RecordRefusedError ||
						(error instanceof Error && isDocumentValidationError(error))
							? 400
							: 500,
				},
			);
		}
	}

	// Documentation handlers
	private async handleListDocs(): Promise<Response> {
		try {
			const store = await this.getContentStoreInstance();
			const docs = store.getDocuments();
			const docFiles = docs.map((doc) => ({
				name: doc.path?.split(/[\\/]+/).pop() ?? `${doc.title}.md`,
				id: doc.id,
				title: doc.title,
				type: doc.type,
				decisionStatus: doc.decisionStatus,
				supersededBy: doc.supersededBy,
				sourceQuestion: doc.sourceQuestion,
				revision: doc.revision,
				path: doc.path,
				createdDate: doc.createdDate,
				updatedDate: doc.updatedDate,
				lastModified: doc.updatedDate || doc.createdDate,
				tags: doc.tags || [],
			}));
			return Response.json(docFiles);
		} catch (error) {
			return failedDocumentRead(error);
		}
	}

	private async handleGetDoc(docId: string): Promise<Response> {
		try {
			const doc = await this.core.readDocumentLink(docId);
			if (!doc) {
				return Response.json({ error: "Document not found" }, { status: 404 });
			}
			return Response.json(doc);
		} catch (error) {
			return failedDocumentRead(error);
		}
	}

	private async handleCreateDoc(req: Request): Promise<Response> {
		try {
			const body = await req.json();
			const filename = typeof body?.filename === "string" ? body.filename : undefined;
			const title = typeof body?.title === "string" ? body.title : filename?.replace(/\.md$/i, "");
			if (!title || title.trim().length === 0) {
				return Response.json({ error: "Document title is required" }, { status: 400 });
			}
			const type = parseDocumentType(body?.type);
			const path = parseCreateDocumentPath(body?.path);
			const tags = parseDocumentTags(body?.tags);

			const document = await this.core.createDocumentFromInput({
				title,
				content: typeof body?.content === "string" ? body.content : undefined,
				decisionStatus: body?.decisionStatus,
				supersededBy: body?.supersededBy,
				type,
				path,
				tags,
			});
			return Response.json({ success: true, ...document }, { status: 201 });
		} catch (error) {
			if (isAmbiguousIdError(error)) return Response.json({ error: error.message }, { status: 409 });
			if (isTaskLockError(error) || isCreateLockError(error))
				return Response.json({ error: error.message, code: "DOCUMENT_BUSY" }, { status: 409 });
			if (error instanceof SyntaxError) {
				return Response.json({ error: "Invalid request payload" }, { status: 400 });
			}
			if (error instanceof Error && isDocumentValidationError(error)) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			console.error("Error creating document:", error);
			return Response.json({ error: "Failed to create document" }, { status: 500 });
		}
	}

	private async handleUpdateDoc(req: Request, docId: string): Promise<Response> {
		try {
			const body = await req.json();
			const content = typeof body?.content === "string" ? body.content : undefined;
			const title = typeof body?.title === "string" ? body.title : undefined;
			const path = parseUpdateDocumentPath(body?.path);
			const type = parseDocumentType(body?.type);
			const tags = parseDocumentTags(body?.tags);

			if (
				content === undefined &&
				(body?.content !== undefined || (body?.decisionStatus === undefined && body?.supersededBy === undefined))
			) {
				return Response.json({ error: "Document content is required" }, { status: 400 });
			}

			let normalizedTitle: string | undefined;

			if (typeof title === "string") {
				normalizedTitle = title.trim();
				if (normalizedTitle.length === 0) {
					return Response.json({ error: "Document title cannot be empty" }, { status: 400 });
				}
			}

			if (
				body.expectedRevision !== undefined &&
				(typeof body.expectedRevision !== "string" || !body.expectedRevision)
			) {
				return Response.json({ error: "expectedRevision must be a non-empty string." }, { status: 400 });
			}
			const document = await this.core.updateDocumentFromInput({
				id: docId,
				expectedRevision: body.expectedRevision,
				content,
				decisionStatus: body?.decisionStatus,
				supersededBy: body?.supersededBy,
				...(normalizedTitle && { title: normalizedTitle }),
				...(path !== undefined && { path }),
				...(type !== undefined && { type }),
				...(tags !== undefined && { tags }),
			});
			return Response.json({ success: true, ...document });
		} catch (error) {
			if (isTaskLockError(error) || isCreateLockError(error))
				return Response.json({ error: error.message, code: "DOCUMENT_BUSY" }, { status: 409 });
			if (error instanceof RecordChangedError)
				return Response.json({ error: error.message, code: "DOCUMENT_CHANGED" }, { status: 409 });
			if (error instanceof SyntaxError) {
				return Response.json({ error: "Invalid request payload" }, { status: 400 });
			}
			if (isAmbiguousIdError(error)) {
				return Response.json({ error: error.message }, { status: 409 });
			}
			// Core refused the save, for example because the document is archived. Its message is the answer.
			if (error instanceof RecordRefusedError) {
				return Response.json({ error: error.message }, { status: 400 });
			}
			if (error instanceof Error) {
				if (error.message.startsWith("Document not found")) {
					return Response.json({ error: error.message }, { status: 404 });
				}
				if (isDocumentValidationError(error)) {
					return Response.json({ error: error.message }, { status: 400 });
				}
			}
			console.error("Error updating document:", error);
			return Response.json({ error: "Failed to update document" }, { status: 500 });
		}
	}

	private async handleGetConfig(): Promise<Response> {
		try {
			const config = await this.core.filesystem.loadConfig();
			if (!config) {
				return Response.json({ error: "Configuration not found" }, { status: 404 });
			}
			return Response.json(config);
		} catch (error) {
			console.error("Error loading config:", error);
			return Response.json({ error: "Failed to load configuration" }, { status: 500 });
		}
	}

	private async handleUpdateConfig(req: Request): Promise<Response> {
		try {
			const input = await req.json();
			if (!input || typeof input !== "object" || Array.isArray(input)) {
				return Response.json({ error: "Invalid configuration" }, { status: 400 });
			}
			this.core.filesystem.invalidateConfigCache();
			const currentConfig = await this.core.filesystem.loadConfig();
			if (!currentConfig) return Response.json({ error: "Configuration not found" }, { status: 404 });
			const updatedConfig = { ...currentConfig };
			// The only settings a browser may change. Every other field in the request is ignored and
			// keeps its saved value, so this endpoint can never set a setting that runs a command, such
			// as onStatusChange or defaultEditor. A new Settings field is saved once it is added here
			// with its check below.
			const editableFields = [
				"projectName",
				"dateFormat",
				"taskResolutionStrategy",
				"automaticTaskManagement",
				"autoCommit",
				"remoteOperations",
				"defaultStatus",
				"definitionOfDone",
				"defaultPort",
				"autoOpenBrowser",
				"hideEmptyColumns",
				"maxColumnWidth",
				"zeroPaddedIds",
			] as const;
			for (const field of editableFields) {
				if (Object.hasOwn(input, field)) {
					const value = input[field];
					let valid = false;
					switch (field) {
						case "projectName":
							valid = typeof value === "string" && !!value.trim() && !/[\r\n\u2028\u2029]/.test(value);
							break;
						case "dateFormat":
						case "defaultStatus":
							valid = typeof value === "string" && !/[\r\n\u2028\u2029]/.test(value);
							break;
						case "definitionOfDone":
							valid =
								Array.isArray(value) &&
								value.every((item) => typeof item === "string" && !/[\r\n\u2028\u2029]/.test(item));
							break;
						case "defaultPort":
							valid = Number.isInteger(value) && value >= 1 && value <= 65535;
							break;
						case "maxColumnWidth":
							valid = Number.isInteger(value) && value > 0;
							break;
						case "zeroPaddedIds":
							valid = Number.isInteger(value) && value >= 0;
							break;
						case "taskResolutionStrategy":
							valid = value === "most_recent" || value === "most_progressed";
							break;
						case "automaticTaskManagement":
						case "autoCommit":
						case "remoteOperations":
						case "autoOpenBrowser":
						case "hideEmptyColumns":
							valid = typeof value === "boolean";
							break;
					}
					if (!valid) return Response.json({ error: `Invalid ${field}` }, { status: 400 });
					(updatedConfig as unknown as Record<string, unknown>)[field] = value;
				}
			}

			// Save configuration
			await this.core.filesystem.saveConfig(updatedConfig);

			// Update local project name if changed
			if (updatedConfig.projectName !== this.projectName) {
				this.projectName = updatedConfig.projectName;
			}

			return Response.json(updatedConfig);
		} catch (error) {
			if (error instanceof SyntaxError) return Response.json({ error: "Invalid configuration" }, { status: 400 });
			console.error("Error updating config:", error);
			return Response.json({ error: "Failed to update configuration" }, { status: 500 });
		}
	}

	private handleError(error: Error): Response {
		console.error("Server Error:", error);
		return new Response("Internal Server Error", { status: 500 });
	}

	// Draft handlers
	private async handleListDrafts(): Promise<Response> {
		try {
			const drafts = await this.core.filesystem.listDrafts();
			return Response.json(drafts.map(taskRow));
		} catch (error) {
			console.error("Error listing drafts:", error);
			return Response.json([]);
		}
	}

	private async handlePromoteDraft(draftId: string, req?: Request): Promise<Response> {
		try {
			if (req?.method === "GET") return Response.json(await this.core.previewDraftPromotion(draftId));
			const input = await req?.json().catch(() => null);
			const success = await this.core.promoteDraft(draftId, undefined, input?.force === true, input?.expectedImpact);
			if (!success) {
				return Response.json({ error: "Draft not found" }, { status: 404 });
			}
			this.broadcastDataUpdated();
			return Response.json({ success: true, ...success });
		} catch (error) {
			const problem = taskWriteProblem(error);
			if (problem) return problem;
			console.error("Error promoting draft:", error);
			if (isCreateLockError(error) || isAmbiguousIdError(error) || isTaskLockError(error)) {
				return Response.json({ error: error.message }, { status: 409 });
			}
			return Response.json(
				{ error: error instanceof Error ? formatErrorForWeb(error.message) : "Failed to promote draft" },
				{ status: 500 },
			);
		}
	}

	// Milestone handlers
	private async readOptionalJsonBody(req: Request): Promise<Record<string, unknown>> {
		const text = await req.text();
		if (!text.trim()) {
			return {};
		}

		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			throw new MilestoneOperationError("Request body must be valid JSON.", "VALIDATION_ERROR");
		}

		if (!body || typeof body !== "object" || Array.isArray(body)) {
			throw new MilestoneOperationError("Request body must be a JSON object.", "VALIDATION_ERROR");
		}

		return body as Record<string, unknown>;
	}

	private milestoneMutationErrorResponse(error: unknown, context: string): Response {
		const status =
			error instanceof MilestoneOperationError
				? error.code === "NOT_FOUND"
					? 404
					: error.code === "VALIDATION_ERROR"
						? 400
						: 500
				: 500;
		const message = error instanceof Error ? error.message : context;
		if (status === 500) {
			console.error(context, error);
		}
		return Response.json(
			{ error: message, code: error instanceof MilestoneOperationError ? error.code : "INTERNAL_ERROR" },
			{ status },
		);
	}

	private async handleListMilestones(): Promise<Response> {
		try {
			const milestones = await this.core.filesystem.listMilestones();
			return Response.json(milestones);
		} catch (error) {
			console.error("Error listing milestones:", error);
			return Response.json([]);
		}
	}

	private async handleListArchivedMilestones(): Promise<Response> {
		try {
			const milestones = await this.core.filesystem.listArchivedMilestones();
			return Response.json(milestones);
		} catch (error) {
			console.error("Error listing archived milestones:", error);
			return Response.json([]);
		}
	}

	private async handleGetMilestone(milestoneId: string): Promise<Response> {
		try {
			const milestone = await this.core.filesystem.loadMilestone(milestoneId);
			if (!milestone) {
				return Response.json({ error: "Milestone not found" }, { status: 404 });
			}
			return Response.json(milestone);
		} catch (error) {
			console.error("Error loading milestone:", error);
			return Response.json({ error: "Milestone not found" }, { status: 404 });
		}
	}

	private async handleCreateMilestone(req: Request): Promise<Response> {
		try {
			const body = (await req.json()) as { title?: string; description?: string; dueDate?: unknown };
			const title = body.title?.trim();

			if (!title) {
				return Response.json({ error: "Milestone title is required" }, { status: 400 });
			}
			const dueDate = parseDueDatePayload(body.dueDate, false);
			if (!dueDate.ok) return Response.json({ error: dueDate.error }, { status: 400 });

			// Check for duplicates
			const existingMilestones = await this.core.filesystem.listMilestones();
			const requestedKeys = buildMilestoneMatchKeys(title, []);
			const duplicate = existingMilestones.find((milestone) =>
				keySetsIntersect(
					requestedKeys,
					new Set([...buildMilestoneMatchKeys(milestone.id, []), ...buildMilestoneMatchKeys(milestone.title, [])]),
				),
			);
			if (duplicate) {
				return Response.json({ error: "A milestone with this title or ID already exists" }, { status: 400 });
			}

			const milestone = await this.core.filesystem.createMilestone(title, body.description, dueDate.value ?? undefined);
			this.broadcastDataUpdated("milestones");
			return Response.json(milestone, { status: 201 });
		} catch (error) {
			console.error("Error creating milestone:", error);
			return Response.json({ error: "Failed to create milestone" }, { status: 500 });
		}
	}

	private async handleUpdateMilestone(req: Request, milestoneId: string): Promise<Response> {
		try {
			const body = await this.readOptionalJsonBody(req);
			const title = typeof body.title === "string" ? body.title.trim() : "";
			const updateTasks = typeof body.updateTasks === "boolean" ? body.updateTasks : true;
			const dueDate = parseDueDatePayload(body.dueDate, true);
			if (!dueDate.ok) return Response.json({ error: dueDate.error }, { status: 400 });

			if (!title) {
				return Response.json({ error: "Milestone title is required" }, { status: 400 });
			}

			const sourceMilestone = await this.core.filesystem.loadMilestone(milestoneId);
			const result = await new MilestoneOperations(this.core).renameMilestone({
				from: milestoneId,
				to: title,
				updateTasks,
				dueDate: "dueDate" in body ? (dueDate.value ?? null) : undefined,
			});
			const milestone =
				(await this.core.filesystem.loadMilestone(sourceMilestone?.id ?? milestoneId)) ??
				(await this.core.filesystem.loadMilestone(title));
			this.broadcastDataUpdated("milestones");
			return Response.json({
				success: true,
				milestone: milestone ?? null,
				message: result,
			});
		} catch (error) {
			return this.milestoneMutationErrorResponse(error, "Error updating milestone");
		}
	}

	private async handleRemoveMilestone(req: Request, milestoneId: string): Promise<Response> {
		try {
			const body = await this.readOptionalJsonBody(req);
			const rawTaskHandling = body.taskHandling;
			const taskHandling =
				rawTaskHandling === undefined
					? "clear"
					: rawTaskHandling === "clear" || rawTaskHandling === "keep" || rawTaskHandling === "reassign"
						? rawTaskHandling
						: null;
			const reassignTo = typeof body.reassignTo === "string" ? body.reassignTo : undefined;

			if (!taskHandling) {
				return Response.json({ error: "taskHandling must be clear, keep, or reassign" }, { status: 400 });
			}

			const result = await new MilestoneOperations(this.core).removeMilestone({
				name: milestoneId,
				taskHandling,
				reassignTo,
			});
			this.broadcastDataUpdated("milestones");
			return Response.json({
				success: true,
				message: result,
			});
		} catch (error) {
			return this.milestoneMutationErrorResponse(error, "Error removing milestone");
		}
	}

	private async handleArchiveMilestone(milestoneId: string): Promise<Response> {
		try {
			const result = await this.core.archiveMilestone(milestoneId);
			if (!result.success) {
				return Response.json({ error: "Milestone not found" }, { status: 404 });
			}
			this.broadcastDataUpdated("milestones");
			return Response.json({ success: true, milestone: result.milestone ?? null });
		} catch (error) {
			const message = error instanceof Error ? error.message : "Failed to archive milestone";
			console.error("Error archiving milestone:", error);
			return Response.json({ error: message }, { status: 500 });
		}
	}

	private async handleGetVersion(): Promise<Response> {
		try {
			const version = await getVersion();
			return Response.json({ version });
		} catch (error) {
			console.error("Error getting version:", error);
			return Response.json({ error: "Failed to get version" }, { status: 500 });
		}
	}

	private async handleReorderTask(req: Request): Promise<Response> {
		try {
			const body = await req.json();
			const taskId = typeof body.taskId === "string" ? body.taskId : "";
			const targetStatus = typeof body.targetStatus === "string" ? body.targetStatus : "";
			const orderedTaskIds = Array.isArray(body.orderedTaskIds) ? body.orderedTaskIds : [];
			const targetMilestone =
				typeof body.targetMilestone === "string"
					? body.targetMilestone
					: body.targetMilestone === null
						? null
						: undefined;

			if (!taskId || !targetStatus || orderedTaskIds.length === 0) {
				return Response.json(
					{ error: "Missing required fields: taskId, targetStatus, and orderedTaskIds" },
					{ status: 400 },
				);
			}

			const { updatedTask, changedTasks } = await this.core.reorderTask({
				force: body.force === true,
				taskId,
				targetStatus,
				orderedTaskIds,
				targetMilestone,
				commitMessage: `Reorder tasks in ${targetStatus}`,
			});

			return Response.json({ success: true, task: taskRow(updatedTask), changedTasks: changedTasks.map(taskRow) });
		} catch (error) {
			const problem = taskWriteProblem(error);
			if (problem) return problem;
			const message = error instanceof Error ? error.message : "Failed to reorder task";
			if (isAmbiguousTaskIdError(error)) {
				return Response.json({ error: message }, { status: 409 });
			}
			// Cross-branch and validation errors are client errors (400), not server errors (500)
			const isCrossBranchError = message.includes("exists in branch");
			const isValidationError = message.includes("not found") || message.includes("Missing required");
			const status = isCrossBranchError || isValidationError ? 400 : 500;
			if (status === 500) {
				console.error("Error reordering task:", error);
			}
			return Response.json({ error: message }, { status });
		}
	}

	private async handleMoveTasks(req: Request): Promise<Response> {
		try {
			const body = await req.json();
			const taskIds = Array.isArray(body.taskIds) ? body.taskIds.filter((id: unknown) => typeof id === "string") : [];
			const targetStatus = typeof body.targetStatus === "string" ? body.targetStatus : "";
			// Same shape as the reorder endpoint: a string names a lane, null is the no-milestone lane,
			// and an absent field leaves each task's milestone alone.
			const targetMilestone =
				typeof body.targetMilestone === "string"
					? body.targetMilestone
					: body.targetMilestone === null
						? null
						: undefined;

			if (taskIds.length === 0 || !targetStatus) {
				return Response.json({ error: "Missing required fields: taskIds and targetStatus" }, { status: 400 });
			}

			const { movedTasks, changedTasks, failures } = await this.core.moveTasksToStatus({
				force: body.force === true,
				taskIds,
				targetStatus,
				targetMilestone,
				commitMessage: `Move ${taskIds.length} tasks to ${targetStatus}`,
			});

			return Response.json({
				success: failures.length === 0,
				tasks: movedTasks.map(taskRow),
				changedTasks: changedTasks.map(taskRow),
				failures,
			});
		} catch (error) {
			const problem = taskWriteProblem(error);
			if (problem) return problem;
			const message = error instanceof Error ? error.message : "Failed to move tasks";
			const isValidationError = message.includes("required");
			if (!isValidationError) {
				console.error("Error moving tasks:", error);
			}
			return Response.json({ error: message }, { status: isValidationError ? 400 : 500 });
		}
	}

	private async handleGetDuplicateTasks(): Promise<Response> {
		try {
			await this.ensureServicesReady();
			const plan = await this.core.previewDuplicateTaskIdRepair();
			const ids = this.core.getContestedTaskIds();
			return Response.json(ids?.size ? { ...plan, contestedIds: [...ids] } : plan);
		} catch (error) {
			return Response.json({ error: String(error) }, { status: 500 });
		}
	}

	private async handleRepairDuplicateTasks(req: Request): Promise<Response> {
		try {
			const body = (await req.json()) as { fingerprint?: unknown };
			const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.trim() : "";
			if (!fingerprint) {
				return Response.json({ error: "A repair preview fingerprint is required." }, { status: 400 });
			}
			const result = await this.core.repairDuplicateTaskIds(fingerprint);
			return Response.json(result);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message.includes("changed after the preview") ? 409 : 400;
			return Response.json({ error: message }, { status });
		}
	}

	private async handleCleanupPreview(req: Request): Promise<Response> {
		try {
			const url = new URL(req.url);
			const ageParam = url.searchParams.get("age");

			if (!ageParam) {
				return Response.json({ error: "Missing age parameter" }, { status: 400 });
			}

			const age = Number.parseInt(ageParam, 10);
			if (Number.isNaN(age) || age < 0) {
				return Response.json({ error: "Invalid age parameter" }, { status: 400 });
			}

			const tasksToCleanup = await this.core.getTerminalStatusTasksByAge(age);

			// Return preview of tasks to be cleaned up
			const preview = tasksToCleanup.map((task) => ({
				id: task.id,
				title: task.title,
				updatedDate: task.updatedDate,
				createdDate: task.createdDate,
			}));

			return Response.json({
				count: preview.length,
				tasks: preview,
			});
		} catch (error) {
			console.error("Error getting cleanup preview:", error);
			return Response.json({ error: "Failed to get cleanup preview" }, { status: 500 });
		}
	}

	private async handleCleanupExecute(req: Request): Promise<Response> {
		try {
			// The browser posts the IDs its preview showed, as `backlog cleanup` passes the IDs it listed,
			// so a task that became eligible after the preview is not archived.
			const body = (await req.json().catch(() => null)) as { taskIds?: unknown } | null;
			const taskIds = body?.taskIds;
			if (
				!Array.isArray(taskIds) ||
				taskIds.length === 0 ||
				!taskIds.every((id): id is string => typeof id === "string" && id.trim() !== "")
			) {
				return Response.json({ error: "taskIds must be a non-empty list of task IDs" }, { status: 400 });
			}
			const totalCount = taskIds.length;

			const result = await this.core.archiveTerminalStatusTasks(taskIds);
			const lines = formatCleanupResult(result, totalCount);
			for (const line of lines.failed) console.error(line);

			// Notify listeners to refresh
			this.broadcastDataUpdated();

			return Response.json({
				success: true,
				movedCount: result.archivedTaskIds.length,
				totalCount,
				failedTasks: result.failures.length > 0 ? result.failures.map((failure) => failure.taskId) : undefined,
				message: [...lines.skipped, ...lines.failed, lines.summary].join("\n"),
			});
		} catch (error) {
			console.error("Error executing cleanup:", error);
			return Response.json({ error: "Failed to execute cleanup" }, { status: 500 });
		}
	}

	private async handleGetStatistics(req: Request): Promise<Response> {
		let days: number | null;
		try {
			days = statisticsDays(new URL(req.url).searchParams.get("days") ?? undefined);
		} catch (error) {
			return Response.json({ error: String(error) }, { status: 400 });
		}
		try {
			const servicesWereReady = this.servicesInitialized;
			const store = await this.getContentStoreInstance();
			const currentConfig = await this.core.filesystem.loadConfig();
			await store.ensureConfigWatcher();
			if (servicesWereReady) await this.core.refreshTasksForTaskRead();
			const corpus = store.getTaskCorpusSnapshot();
			const corpusConfig = corpus.config ?? currentConfig;
			const drafts = await this.core.filesystem.listDrafts();
			const statuses = (corpusConfig?.statuses || DEFAULT_STATUSES) as string[];
			const tasks = corpus.identityIndex?.getTasks(true) ?? corpus.activeTasks;
			const priorities = currentConfig?.priorities ?? corpusConfig?.priorities ?? [];

			// Calculate statistics using the exact same function as CLI
			const statistics = getTaskStatistics(tasks, drafts, statuses, priorities, {
				days,
				documents: await this.core.allDecisions(),
				ambiguousIds: corpus.identityIndex?.getContestedIds(),
			});

			// Convert Maps to objects for JSON serialization
			const response = {
				...statistics,
				recentActivity: {
					created: statistics.recentActivity.created.map(taskRow),
					updated: statistics.recentActivity.updated.map(taskRow),
				},
				projectHealth: {
					...statistics.projectHealth,
					staleTasks: statistics.projectHealth.staleTasks.map(taskRow),
					blockedTasks: statistics.projectHealth.blockedTasks.map((t) => ({
						...taskRow(t),
						missingDependencies: t.missingDependencies,
					})),
				},
				statusCounts: Object.fromEntries(statistics.statusCounts),
				priorityCounts: Object.fromEntries(statistics.priorityCounts),
			};

			return Response.json(response);
		} catch (error) {
			console.error("Error getting statistics:", error);
			return Response.json({ error: "Failed to get statistics" }, { status: 500 });
		}
	}

	private async handleGetStatus(): Promise<Response> {
		try {
			const config = await this.core.filesystem.loadConfig();
			const backlogResolution = this.core.filesystem.resolveBacklogDirectoryInfo();
			return Response.json({
				initialized: !!config,
				projectPath: this.core.filesystem.rootDir,
				backlogDirectory: backlogResolution.backlogDir,
				backlogDirectorySource: backlogResolution.source,
				configLocation: backlogResolution.configSource,
				rootConfigPath: backlogResolution.rootConfigPath,
			});
		} catch (error) {
			console.error("Error getting status:", error);
			return Response.json({
				initialized: false,
				projectPath: this.core.filesystem.rootDir,
				backlogDirectory: null,
				backlogDirectorySource: null,
				configLocation: null,
				rootConfigPath: null,
			});
		}
	}

	private async handleInit(req: Request): Promise<Response> {
		try {
			const body = await req.json();
			const projectName = typeof body.projectName === "string" ? body.projectName.trim() : "";
			const backlogDirectory = typeof body.backlogDirectory === "string" ? body.backlogDirectory.trim() : undefined;
			const backlogDirectorySource =
				body.backlogDirectorySource === "backlog" ||
				body.backlogDirectorySource === ".backlog" ||
				body.backlogDirectorySource === "custom"
					? body.backlogDirectorySource
					: undefined;
			const configLocation =
				body.configLocation === "folder" || body.configLocation === "root" ? body.configLocation : undefined;
			const integrationMode = body.integrationMode as "mcp" | "cli" | "none" | undefined;
			const mcpClients = Array.isArray(body.mcpClients) ? body.mcpClients : [];
			const agentInstructions = Array.isArray(body.agentInstructions) ? body.agentInstructions : [];
			const installClaudeAgentFlag = parseOptionalBoolean(body.installClaudeAgent) ?? false;
			const filesystemOnly = parseOptionalBoolean(body.filesystemOnly) ?? false;
			if (body.automaticTaskManagement !== undefined && typeof body.automaticTaskManagement !== "boolean") {
				return Response.json({ error: "automaticTaskManagement must be true or false" }, { status: 400 });
			}
			const advancedConfig = body.advancedConfig || {};

			// Input validation (browser layer responsibility)
			if (!projectName) {
				return Response.json({ error: "Project name is required" }, { status: 400 });
			}
			const taskPrefixError = getTaskPrefixError(
				typeof advancedConfig.taskPrefix === "string" ? advancedConfig.taskPrefix : "",
			);
			if (taskPrefixError) {
				return Response.json({ error: taskPrefixError }, { status: 400 });
			}

			// Check if already initialized (for browser, we don't allow re-init)
			const existingConfig = await this.core.filesystem.loadConfig();
			if (existingConfig) {
				return Response.json({ error: "Project is already initialized" }, { status: 400 });
			}

			// Call shared core init function
			const result = await initializeProject(this.core, {
				automaticTaskManagement: body.automaticTaskManagement,
				projectName,
				backlogDirectory,
				backlogDirectorySource,
				configLocation,
				integrationMode: integrationMode || "none",
				mcpClients,
				agentInstructions,
				installClaudeAgent: installClaudeAgentFlag,
				filesystemOnly,
				advancedConfig,
				existingConfig: null,
			});

			// Update server's project name
			this.projectName = result.projectName;

			// Ensure config watcher is set up now that config file exists
			if (this.contentStore) {
				await this.contentStore.ensureConfigWatcher();
			}

			return Response.json({
				success: result.success,
				projectName: result.projectName,
				mcpResults: result.mcpResults,
			});
		} catch (error) {
			console.error("Error initializing project:", error);
			const message = error instanceof Error ? error.message : "Failed to initialize project";
			return Response.json({ error: message }, { status: 500 });
		}
	}
}
