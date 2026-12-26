import type { Document } from "../types/index.ts";
import { decisionReferenceKey, filterDecisions, fromAnswer } from "../utils/document-decision.ts";
import { documentIdKey, findDocumentById } from "../utils/document-id.ts";
import { assertRecordRevision } from "../utils/record-revision.ts";
import { type Core, RecordRefusedError } from "./backlog.ts";

export const decisionActions = ["accept", "reject", "supersede"] as const;
export type DecisionAction = (typeof decisionActions)[number];

export async function listDecisions(core: Core, status?: string, search?: string) {
	return filterDecisions(await core.filesystem.listDocuments(), status, search);
}

export async function readDecision(core: Core, id: string) {
	const record = await core.getDocument(id);
	if (record?.type !== "decision") throw new RecordRefusedError(`Decision not found: ${id}`);
	return record;
}

/** Reuse the document write lock and revision check. Never convert a regular document through a shortcut. */
export async function changeDecision(
	core: Core,
	id: string,
	action: DecisionAction,
	by?: string,
	expectedRevision?: string,
) {
	const doc = await readDecision(core, id);
	assertRecordRevision("Document", doc, expectedRevision);
	if (doc.archived) throw new RecordRefusedError(`Decision ${doc.id} is archived.`);
	if (!decisionActions.includes(action)) throw new RecordRefusedError("Unknown decision action.");
	if (action === "supersede") {
		if (typeof by !== "string" || !by.trim()) throw new RecordRefusedError("Replacement decision ID is required.");
	} else if (by !== undefined) throw new RecordRefusedError("Only supersede accepts a replacement.");
	if (doc.decisionStatus === "superseded" && doc.supersededBy)
		throw new RecordRefusedError("Decision already superseded.");
	return core.updateDocumentFromInput({
		id: doc.id,
		expectedRevision: expectedRevision ?? doc.revision,
		decisionStatus: action === "accept" ? "accepted" : action === "reject" ? "rejected" : "superseded",
		supersededBy: by,
	});
}

export function decisionSummary(doc: Document) {
	const { id, title, decisionStatus, supersededBy, createdDate, updatedDate, archived, sourceQuestion } = doc;
	return { id, title, decisionStatus, supersededBy, createdDate, updatedDate, archived, sourceQuestion };
}

/** One outgoing link per decision, potentially several incoming links. Walk both directions,
 * including archived documents. A broken or cyclic hand-written link must not invent a current decision. */
export async function decisionHistory(core: Core, id: string) {
	const docs = await core.decisionLibrary();
	const byKey = new Map<string, Document[]>();
	const predecessors = new Map<string, Document[]>();
	for (const doc of docs) {
		const key = documentIdKey(doc.id);
		if (!key) continue;
		const group = byKey.get(key) ?? [];
		group.push(doc);
		byKey.set(key, group);
		const target = doc.type === "decision" && doc.supersededBy && documentIdKey(doc.supersededBy);
		if (target) {
			const older = predecessors.get(target) ?? [];
			older.push(doc);
			predecessors.set(target, older);
		}
	}
	const resolve = (value: string) => {
		const doc = findDocumentById(byKey.get(documentIdKey(value) ?? "") ?? [], value, (item) =>
			core.filesystem.documentProjectPath(item),
		);
		return doc?.type === "decision" ? doc : undefined;
	};
	const selected = resolve(id);
	if (!selected) throw new RecordRefusedError(`Decision not found: ${id}`);
	let last = selected;
	const seen = new Set([documentIdKey(last.id)]);
	let missing: string | undefined;
	while (last.supersededBy) {
		const next = resolve(last.supersededBy);
		if (!next) {
			missing = last.supersededBy;
			break;
		}
		const key = documentIdKey(next.id);
		if (seen.has(key)) throw new RecordRefusedError("Replacement decision cannot create a cycle or refer to itself.");
		seen.add(key);
		last = next;
	}
	const chain = [last];
	for (const current of chain) {
		for (const older of predecessors.get(documentIdKey(current.id) ?? "") ?? []) {
			const record = resolve(older.id);
			if (record) chain.push(record);
		}
	}
	const tasks = (await core.loadWorkingCopyTasks(true)).flatMap((task) => {
		const origin = task.questions?.find((q) => fromAnswer(selected, task, q));
		const linked = task.references?.some((ref) => decisionReferenceKey(ref) === documentIdKey(selected.id));
		return linked || origin
			? [{ id: task.id, title: task.title, question: origin?.index, archived: task.source === "archived" }]
			: [];
	});
	return {
		id: selected.id,
		history: chain.reverse().map(decisionSummary),
		missing,
		current: !missing && !last.archived && last.decisionStatus === "accepted" ? last.id : undefined,
		tasks,
	};
}

export type DecisionHistory = Awaited<ReturnType<typeof decisionHistory>>;

export function decisionLine(doc: Pick<Document, "id" | "title" | "decisionStatus" | "archived" | "supersededBy">) {
	return `${doc.id} - ${doc.title} [${doc.decisionStatus}]${doc.archived ? " [archived]" : ""}${doc.supersededBy ? ` → ${doc.supersededBy}` : ""}`;
}

export function formatDecisionHistory(result: DecisionHistory) {
	return [
		...result.history.map(decisionLine),
		...(result.missing ? [`Missing replacement: ${result.missing}`] : []),
		`Current accepted decision: ${result.current ?? "(none)"}`,
		...result.tasks.map(
			(task) =>
				`${task.id}${task.question ? ` Q${task.question}` : ""} - ${task.title}${task.archived ? " [archived]" : ""}`,
		),
	].join("\n");
}
