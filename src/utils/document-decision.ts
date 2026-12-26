import {
	DECISION_STATUSES,
	type DecisionSource,
	type DecisionStatus,
	type Document,
	type DocumentType,
	type Task,
	type TaskQuestion,
} from "../types/index.ts";
import { documentIdKey } from "./document-id.ts";
import { isValidTaskId, taskIdsEqual } from "./task-id.ts";

export function documentDecisionStatus(type: DocumentType, value: unknown): DecisionStatus | undefined {
	if (type !== "decision") {
		if (value !== undefined) throw new Error("Decision status requires a document of type decision.");
		return undefined;
	}
	if (value === undefined) return "proposed";
	const status = DECISION_STATUSES.find((candidate) => candidate === value);
	if (!status) throw new Error(`Decision status must be one of: ${DECISION_STATUSES.join(", ")}.`);
	return status;
}

export function parseDecisionSource(value: unknown, askedAt: unknown): DecisionSource | undefined {
	if (typeof value !== "string") return;
	const match = /^([^#]+)#q([1-9]\d*)$/i.exec(value);
	if (!match?.[1] || !isValidTaskId(match[1]) || typeof askedAt !== "string") return;
	const index = Number(match[2]);
	if (Number.isSafeInteger(index)) return { taskId: match[1], index, askedAt };
}

export function fromAnswer(doc: Document, task: Task, question: TaskQuestion): boolean {
	const source = doc.sourceQuestion;
	return (
		!!source &&
		!!question.answer &&
		source.index === question.index &&
		source.askedAt === question.createdDate &&
		taskIdsEqual(task.id, source.taskId)
	);
}

export function decisionReferenceKey(value: string) {
	return /^doc-\d+$/i.test(value.trim()) ? documentIdKey(value) : null;
}

export function filterDecisions(docs: Document[], status?: string, query?: string) {
	if (status !== undefined) documentDecisionStatus("decision", status);
	const text = query?.trim().toLowerCase();
	return docs
		.filter(
			(doc) =>
				doc.type === "decision" &&
				!doc.archived &&
				(!status || doc.decisionStatus === status) &&
				(!text ||
					[doc.id, doc.title, doc.rawContent, doc.supersededBy, doc.sourceQuestion?.taskId, ...(doc.tags ?? [])].some(
						(value) => value?.toLowerCase().includes(text),
					)),
		)
		.sort(
			(a, b) =>
				(b.updatedDate || b.createdDate).localeCompare(a.updatedDate || a.createdDate) ||
				b.id.localeCompare(a.id, undefined, { numeric: true }),
		);
}
