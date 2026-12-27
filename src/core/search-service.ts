import Fuse, { type FuseResult, type FuseResultMatch } from "fuse.js";
import type {
	Decision,
	Document,
	SearchMatch,
	SearchOptions,
	SearchResult,
	SearchResultType,
	Task,
} from "../types/index.ts";
import {
	buildTaskSearchFields,
	createTaskFilterMatcher,
	TASK_SEARCH_FUSE_OPTIONS,
	type TaskSearchFields,
} from "../utils/task-search.ts";
import type { ContentStore, ContentStoreEvent } from "./content-store.ts";

/**
 * Documents are indexed with the same Fuse keys as tasks, so they expose the task
 * search fields with empty values for the task-only ones.
 */
const EMPTY_TASK_SEARCH_FIELDS: Omit<TaskSearchFields, "title" | "bodyText" | "id"> = {
	idVariants: [],
	dependencyIds: [],
	modifiedFiles: [],
};

type SearchEntity =
	| { type: "task"; task: Task }
	| { type: "document"; document: Document }
	| { type: "decision"; decision: Decision };
type IndexedEntity = SearchEntity & TaskSearchFields;

export class SearchService {
	private initialized = false;
	private initializing: Promise<void> | null = null;
	private unsubscribe?: () => void;
	private fuse: Fuse<IndexedEntity> | null = null;
	private collection: SearchEntity[] = [];
	private version = 0;
	private decisions: Decision[] = [];
	setDecisions(rows: Decision[]) {
		if (
			rows.length === this.decisions.length &&
			rows.every((row, i) => row.path === this.decisions[i]?.path && row.revision === this.decisions[i]?.revision)
		)
			return;
		this.decisions = rows;
		this.collection = this.collection.filter((e) => e.type !== "decision");
		this.collection.push(...rows.map((decision) => ({ type: "decision" as const, decision })));
		this.fuse = null;
	}

	constructor(private readonly store: ContentStore) {}

	async ensureInitialized(): Promise<void> {
		if (this.initialized) {
			return;
		}

		if (!this.initializing) {
			this.initializing = this.initialize().catch((error) => {
				this.initializing = null;
				throw error;
			});
		}

		await this.initializing;
	}

	dispose(): void {
		if (this.unsubscribe) {
			this.unsubscribe();
			this.unsubscribe = undefined;
		}
		this.fuse = null;
		this.collection = [];
		this.initialized = false;
		this.initializing = null;
	}

	search(options: SearchOptions = {}): SearchResult[] {
		if (!this.initialized) {
			throw new Error("SearchService not initialized. Call ensureInitialized() first.");
		}

		const { query = "", limit, types, filters } = options;

		const trimmedQuery = query.trim();
		const allowedTypes = new Set<SearchResultType>(
			types && types.length > 0 ? types : ["task", "document", "decision"],
		);
		const matchesTaskFilters = createTaskFilterMatcher(filters ?? {});

		if (trimmedQuery === "") {
			return this.collectWithoutQuery(allowedTypes, matchesTaskFilters, limit);
		}

		// The board and filtered lists do not need the text index. Build it once per
		// snapshot, only when someone actually searches the bodies.
		this.fuse ??= new Fuse(
			this.collection.map((entity): IndexedEntity => {
				if (entity.type === "task") return { ...entity, ...buildTaskSearchFields(entity.task) };
				const { id, title, rawContent } = entity.type === "decision" ? entity.decision : entity.document;
				return { ...entity, ...EMPTY_TASK_SEARCH_FIELDS, id, title, bodyText: rawContent ?? "" };
			}),
			{ ...TASK_SEARCH_FUSE_OPTIONS, includeMatches: true },
		);
		const fuseResults = this.fuse.search(trimmedQuery);
		const results: SearchResult[] = [];

		for (const result of fuseResults) {
			const entity = result.item;
			if (!allowedTypes.has(entity.type)) {
				continue;
			}

			if (entity.type === "task" && !matchesTaskFilters(entity.task)) {
				continue;
			}

			results.push(this.mapEntityToResult(entity, result));
			if (limit && results.length >= limit) {
				break;
			}
		}

		return results;
	}

	private async initialize(): Promise<void> {
		const snapshot = await this.store.ensureInitialized();
		this.applySnapshot(snapshot.tasks, snapshot.documents);

		if (!this.unsubscribe) {
			this.unsubscribe = this.store.subscribe((event) => {
				this.handleStoreEvent(event);
			});
		}

		this.initialized = true;
		this.initializing = null;
	}

	private handleStoreEvent(event: ContentStoreEvent): void {
		if (event.version <= this.version) {
			return;
		}
		this.version = event.version;
		this.applySnapshot(event.snapshot.tasks, event.snapshot.documents);
	}

	private applySnapshot(tasks: Task[], documents: Document[]): void {
		this.collection = [
			...tasks.map((task): SearchEntity => ({ type: "task", task })),
			...this.decisions.map((decision): SearchEntity => ({ type: "decision", decision })),
			...documents.map((document): SearchEntity => ({ type: "document", document })),
		];
		this.fuse = null;
	}

	private collectWithoutQuery(
		allowedTypes: Set<SearchResultType>,
		matchesTaskFilters: (task: Task) => boolean,
		limit?: number,
	): SearchResult[] {
		const results: SearchResult[] = [];

		for (const entity of this.collection) {
			if (!allowedTypes.has(entity.type)) continue;
			if (entity.type === "task" && !matchesTaskFilters(entity.task)) continue;
			results.push(this.mapEntityToResult(entity));
			if (limit && results.length >= limit) break;
		}
		return results;
	}

	private mapEntityToResult(entity: SearchEntity, result?: FuseResult<SearchEntity>): SearchResult {
		const score = result?.score ?? null;
		const matches = this.mapMatches(result?.matches);

		if (entity.type === "task") {
			return {
				type: "task",
				score,
				task: entity.task,
				matches,
			};
		}

		if (entity.type === "decision") return { type: "decision", score, matches, decision: entity.decision };
		return {
			type: "document",
			score,
			document: entity.document,
			matches,
		};
	}

	private mapMatches(matches?: readonly FuseResultMatch[]): SearchMatch[] | undefined {
		if (!matches || matches.length === 0) {
			return undefined;
		}

		return matches.map((match) => ({
			key: match.key,
			indices: match.indices.map(([start, end]) => [start, end] as [number, number]),
			value: match.value,
		}));
	}
}
