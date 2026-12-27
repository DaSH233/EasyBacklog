import type { Task, TaskUpdateInput } from "../types/index.ts";
import { decisionIndex, decisionKey, decisionReferenceKey } from "../utils/decision-id.ts";
import { getRecordRevision } from "../utils/record-revision.ts";
import { normalizeStringList, stringArraysEqual } from "../utils/task-builders.ts";
import { attachmentValue } from "../utils/task-documents.ts";
import type { Core } from "./backlog.ts";
import { attachmentLibrary } from "./task-detail.ts";

type Attachments = Pick<Task, "references" | "documentation" | "decisions">;

export async function editAttachments(core: Core, current: Attachments, input: TaskUpdateInput) {
	const {
		references,
		documentation,
		decisions,
		addDecisions,
		removeDecisions,
		addReferences,
		removeReferences,
		addDocumentation,
		removeDocumentation,
	} = input;
	const values = [
		decisions,
		addDecisions,
		removeDecisions,
		references,
		documentation,
		addReferences,
		removeReferences,
		addDocumentation,
		removeDocumentation,
	];
	if (values.every((value) => value === undefined)) return;
	const beforeRefs = current.references ?? [];
	const beforeDocs = current.documentation ?? [];
	const unique = (values: string[] | undefined) => normalizeStringList(values) ?? [];
	const { resolve } = await attachmentLibrary(core, [...beforeDocs, ...beforeRefs, ...values.flatMap(unique)]);
	const decisionValues = [...unique(decisions), ...unique(addDecisions), ...unique(removeDecisions)];
	const linked =
		decisionValues.length || [...values.flatMap(unique)].some((v) => resolve(v).key || decisionReferenceKey(v));
	const lookup = decisionIndex(linked ? await core.allDecisions() : [], core.filesystem.backlogDirName);
	const identity = (value: string) => decisionKey(lookup(value)?.id ?? value) ?? value;
	const drop = new Set(unique(removeDecisions).map(identity));
	const choices = new Map<string, string>();
	const add = (value: string, existing = false) => {
		const id = identity(value);
		if (!existing && (!decisionKey(value) || lookup(value) === null || (!decisionReferenceKey(id) && !lookup(value))))
			throw new Error(`Invalid or ambiguous decision: ${value}`);
		if (!drop.has(id)) choices.set(id, existing ? value : id);
	};
	for (const value of decisions === undefined ? (current.decisions ?? []) : unique(decisions))
		add(value, decisions === undefined);
	for (const value of unique(addDecisions)) add(value);
	const key = (value: string) => attachmentValue(resolve(value));
	const removeDocs = new Set(unique(removeDocumentation).map(key));
	const removeRefs = new Set(unique(removeReferences));
	for (const value of removeRefs) if (resolve(value).key) removeDocs.add(key(value));

	// Keep legacy spellings on unrelated edits. Explicit document replacement covers
	// the whole visible list, including internal documents stored in references.
	const docs = new Map<string, string>();
	const refs = new Set<string>();
	const attach = (value: string, preserve = false) => {
		if (!preserve && (decisionReferenceKey(value) || decisionReferenceKey(lookup(value)?.id ?? "")))
			return add(lookup(value)?.id ?? value);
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
		if (resolve(value).key || decisionReferenceKey(value) || lookup(value)) attach(value);
		else refs.add(value);
	}
	const next = {
		decisions: [...choices.values()],
		documentation: [...docs.values()],
		references: [...refs].filter((value) => !docs.has(key(value))),
	};
	if (
		stringArraysEqual(current.decisions ?? [], next.decisions) &&
		stringArraysEqual(beforeDocs, next.documentation) &&
		stringArraysEqual(beforeRefs, next.references)
	)
		return;
	return next;
}

export async function previewAttachments(core: Core, task: Task) {
	const before = {
		decisions: task.decisions ?? [],
		documentation: task.documentation ?? [],
		references: task.references ?? [],
	};
	const after = (await editAttachments(core, {}, before)) ?? { decisions: [], documentation: [], references: [] };
	const revision = getRecordRevision(JSON.stringify([task.id, task.revision, before, after]));
	return {
		id: task.id,
		before,
		after,
		revision,
		changed:
			!stringArraysEqual(before.decisions, after.decisions) ||
			!stringArraysEqual(before.documentation, after.documentation) ||
			!stringArraysEqual(before.references, after.references),
	};
}
