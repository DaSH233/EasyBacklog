import { couldMentionDocument, explicitlyReferencesDocument, taskMentionsDocument } from "../markdown/record-links.ts";
import { taskWithDetails } from "../markdown/task-body.ts";
import type { Decision, Document, Task } from "../types/index.ts";
import { decisionIndex, decisionReferenceKey } from "../utils/decision-id.ts";
import { fromAnswer } from "../utils/document-decision.ts";
import { documentIdKey } from "../utils/document-id.ts";
import { documentResolver } from "../utils/task-documents.ts";
import { buildTaskIdIndex, canonicalTaskId } from "../utils/task-id.ts";
import type { Core } from "./backlog.ts";
import { attachmentLibrary } from "./task-detail.ts";

export interface DocumentBacklink extends Pick<Task, "id" | "title"> {
	question?: number;
	archived: boolean;
	relation: "origin" | "explicit" | "mention";
}

export async function documentBacklinks(core: Core, doc: Document, library?: Decision[]) {
	const key = decisionReferenceKey(doc.id) ?? documentIdKey(doc.id);
	if (!key) return [];
	const resolve = library
		? documentResolver(library, core.filesystem.backlogDirName)
		: (await attachmentLibrary(core, [key])).resolve;
	const decision = library ? decisionIndex(library, core.filesystem.backlogDirName) : undefined;
	const keys = [key];
	if ("legacyId" in doc && typeof doc.legacyId === "string") keys.push(documentIdKey(doc.legacyId) ?? doc.legacyId);
	const corpus = (await core.getContentStore()).getTaskCorpusSnapshot();
	const contested = corpus.identityIndex?.getContestedIds();
	const tasks = corpus.identityIndex?.getTasks(true) ?? [...corpus.tasks, ...corpus.archivedTasks];
	const rows: DocumentBacklink[] = [];
	for (const task of buildTaskIdIndex(tasks).values()) {
		if (contested?.has(canonicalTaskId(task.id))) continue;
		const origin = task.questions?.find((q) => fromAnswer(doc, task, q));
		const explicit =
			explicitlyReferencesDocument(task, key) ||
			[...(task.documentation ?? []), ...(task.references ?? []), ...(task.decisions ?? [])].some((entry) =>
				decision ? decision(entry)?.id === doc.id : resolve(entry).key === key,
			);
		if (!origin && !explicit) {
			if (task.bodyDeferred && !keys.some((k) => couldMentionDocument(task.rawContent, k))) continue;
			if (!keys.some((k) => taskMentionsDocument(taskWithDetails(task), k))) continue;
		}
		rows.push({
			id: task.id,
			title: task.title,
			archived: task.source === "archived",
			question: origin?.index,
			relation: origin ? "origin" : explicit ? "explicit" : "mention",
		});
	}
	return rows;
}
