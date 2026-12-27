import type { Task, TaskUpdateInput } from "../types/index.ts";
import { getRecordRevision } from "../utils/record-revision.ts";
import { normalizeStringList, stringArraysEqual } from "../utils/task-builders.ts";
import { attachmentValue } from "../utils/task-documents.ts";
import type { Core } from "./backlog.ts";
import { attachmentLibrary } from "./task-detail.ts";

type Attachments = Pick<Task, "references" | "documentation">;

export async function editAttachments(core: Core, current: Attachments, input: TaskUpdateInput) {
	const { references, documentation, addReferences, removeReferences, addDocumentation, removeDocumentation } = input;
	const values = [references, documentation, addReferences, removeReferences, addDocumentation, removeDocumentation];
	if (values.every((value) => value === undefined)) return;
	const beforeRefs = current.references ?? [];
	const beforeDocs = current.documentation ?? [];
	const unique = (values: string[] | undefined) => normalizeStringList(values) ?? [];
	const { resolve } = await attachmentLibrary(core, [...beforeDocs, ...beforeRefs, ...values.flatMap(unique)]);
	const key = (value: string) => attachmentValue(resolve(value));
	const removeDocs = new Set(unique(removeDocumentation).map(key));
	const removeRefs = new Set(unique(removeReferences));
	for (const value of removeRefs) if (resolve(value).key) removeDocs.add(key(value));

	// Keep legacy spellings on unrelated edits. Explicit document replacement covers
	// the whole visible list, including internal documents stored in references.
	const docs = new Map<string, string>();
	const refs = new Set<string>();
	const attach = (value: string, preserve = false) => {
		const normalized = key(value);
		if (!removeDocs.has(normalized)) docs.set(normalized, preserve ? value : normalized);
	};
	for (const value of documentation === undefined ? beforeDocs : unique(documentation))
		attach(value, documentation === undefined);
	for (const value of unique(addDocumentation)) attach(value);
	for (const value of beforeRefs) {
		const link = resolve(value);
		if (removeRefs.has(value)) continue;
		if (link.key || link.ambiguous) {
			if (documentation === undefined && !removeDocs.has(key(value))) refs.add(value);
		} else if (references === undefined) refs.add(value);
	}
	for (const value of [...unique(references), ...unique(addReferences)]) {
		if (removeRefs.has(value) || refs.has(value)) continue;
		if (resolve(value).key) attach(value);
		else refs.add(value);
	}
	const next = { documentation: [...docs.values()], references: [...refs].filter((value) => !docs.has(key(value))) };
	if (stringArraysEqual(beforeDocs, next.documentation) && stringArraysEqual(beforeRefs, next.references)) return;
	return next;
}

export async function previewAttachments(core: Core, task: Task) {
	const before = { documentation: task.documentation ?? [], references: task.references ?? [] };
	const after = (await editAttachments(core, {}, before)) ?? { documentation: [], references: [] };
	const revision = getRecordRevision(JSON.stringify([task.id, task.revision, before, after]));
	return {
		id: task.id,
		before,
		after,
		revision,
		changed:
			!stringArraysEqual(before.documentation, after.documentation) ||
			!stringArraysEqual(before.references, after.references),
	};
}
