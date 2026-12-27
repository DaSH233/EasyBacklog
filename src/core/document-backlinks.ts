import { couldMentionDocument, explicitlyReferencesDocument, taskMentionsDocument } from "../markdown/record-links.ts";
import { taskWithDetails } from "../markdown/task-body.ts";
import type { Document, Task } from "../types/index.ts";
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

export async function documentBacklinks(core: Core, doc: Document, library?: Document[]) {
	const key = documentIdKey(doc.id);
	if (!key) return [];
	const resolve = library
		? documentResolver(library, core.filesystem.backlogDirName)
		: (await attachmentLibrary(core, [key])).resolve;
	const corpus = (await core.getContentStore()).getTaskCorpusSnapshot();
	const contested = corpus.identityIndex?.getContestedIds();
	const tasks = corpus.identityIndex?.getTasks(true) ?? [...corpus.tasks, ...corpus.archivedTasks];
	const rows: DocumentBacklink[] = [];
	for (const task of buildTaskIdIndex(tasks).values()) {
		if (contested?.has(canonicalTaskId(task.id))) continue;
		const origin = task.questions?.find((q) => fromAnswer(doc, task, q));
		const explicit =
			explicitlyReferencesDocument(task, key) ||
			[...(task.documentation ?? []), ...(task.references ?? [])].some((entry) => resolve(entry).key === key);
		if (!origin && !explicit) {
			if (task.bodyDeferred && !couldMentionDocument(task.rawContent, key)) continue;
			if (!taskMentionsDocument(taskWithDetails(task), key)) continue;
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
