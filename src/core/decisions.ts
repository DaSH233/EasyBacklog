import { lstat } from "node:fs/promises";
import { fromMarkdown } from "mdast-util-from-markdown";
import { decisionBody, serializeDecision } from "../markdown/serializer.ts";
import { getDecisionSections } from "../markdown/structured-sections.ts";
import type { Decision, Document, Task } from "../types/index.ts";
import { decisionIndex, decisionReferenceKey } from "../utils/decision-id.ts";
import { filterDecisions } from "../utils/document-decision.ts";
import { documentReferenceKey } from "../utils/document-id.ts";
import { generateNextDecisionId } from "../utils/id-generators.ts";
import { generateNextId } from "../utils/prefix-config.ts";
import { assertRecordRevision, getRecordRevision } from "../utils/record-revision.ts";
import { type Core, RecordRefusedError } from "./backlog.ts";
import { documentBacklinks } from "./document-backlinks.ts";

export const decisionActions = ["accept", "reject", "supersede"] as const;
export type DecisionAction = (typeof decisionActions)[number];

export function decisionLinkChange(target: (value: string) => string | undefined) {
	return (task: Task) => {
		const decisions = new Set<string>();
		let changed = false;
		for (const value of task.decisions ?? []) {
			const next = target(value);
			if (next !== undefined && next !== value) changed = true;
			if (next !== "") decisions.add(next ?? value);
		}
		const keep = (value: string) => {
			const next = target(value);
			if (next === undefined) return true;
			changed = true;
			if (next) decisions.add(next);
			return false;
		};
		const references = task.references?.filter(keep);
		const documentation = task.documentation?.filter(keep);
		return changed ? { ...task, decisions: [...decisions], documentation, references } : null;
	};
}

// Translate only actual top-level template headings. Examples in code blocks are user content.
function migrateHeadings(content: string) {
	let body = content;
	const aliases = new Map([
		["Background", "Context"],
		["背景", "Context"],
		["备选方案", "Alternatives"],
		["最终决策", "Decision"],
		["影响与代价", "Consequences"],
	]);
	for (const node of fromMarkdown(body).children.reverse()) {
		if (node.type !== "heading" || node.depth !== 2) continue;
		const start = node.position?.start.offset;
		const end = node.position?.end.offset;
		if (start === undefined || end === undefined) continue;
		const heading = body.slice(start, end).trimEnd();
		const replacement = heading.startsWith("## ") && aliases.get(heading.slice(3));
		if (replacement) body = `${body.slice(0, start)}## ${replacement}${body.slice(end)}`;
	}
	return body;
}

export async function migrationPlan(core: Core) {
	const library = await core.allDecisions(true);
	const docs = library
		.filter((d) => documentReferenceKey(d.id))
		.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
	const resolve = decisionIndex(library, core.filesystem.backlogDirName);
	const fs = core.filesystem;
	const config = await fs.loadConfig();
	const tasks = (
		await Promise.all([
			fs.listTasks(),
			fs.listArchivedTasks(),
			fs.listHealthyDrafts(),
			fs.listHealthyDrafts({ archived: true }),
		])
	).flat();
	const reserved = new Set(
		tasks
			.flatMap((t) => [...(t.decisions ?? []), ...(t.references ?? []), ...(t.documentation ?? [])])
			.map(decisionReferenceKey),
	);
	const ids = new Map<string, string>();
	let next = docs.length ? await generateNextDecisionId(core) : "";
	for (const doc of docs) {
		if (resolve(doc.id) !== doc) throw new RecordRefusedError(`Ambiguous document ID: ${doc.id}`);
		while (reserved.has(decisionReferenceKey(next)))
			next = generateNextId([next], "decision", config?.zeroPaddedIds).toLowerCase();
		ids.set(doc.id, next);
		next = generateNextId([next], "decision", config?.zeroPaddedIds).toLowerCase();
	}
	const target = (value: string) => {
		if (!documentReferenceKey(value) && !/[\\/]/.test(value)) return;
		const doc = resolve(value);
		if (doc === null) throw new RecordRefusedError(`Ambiguous document link: ${value}`);
		return doc ? ids.get(doc.id) : undefined;
	};
	const change = decisionLinkChange(target);
	const records = await Promise.all(
		docs.map(async (doc) => {
			const path = fs.documentFilePath(doc);
			if (!(await lstat(path)).isFile()) throw new RecordRefusedError(`Cannot migrate a linked document: ${doc.id}`);
			const original = await Bun.file(path).text();
			const rawContent = migrateHeadings(decisionBody(original));
			const record: Decision = {
				...legacyDecision({ ...doc, rawContent }),
				id: ids.get(doc.id) ?? "",
				path: undefined,
				legacyId: doc.id,
				legacyPath: doc.path,
				supersededBy: doc.supersededBy && (target(doc.supersededBy) ?? doc.supersededBy),
			};
			if (getRecordRevision(original) !== doc.revision)
				throw new RecordRefusedError(`Document changed during preview: ${doc.id}`);
			serializeDecision(record, original, true);
			return { doc, record };
		}),
	);
	const affected = tasks.filter(change).sort((a, b) => a.id.localeCompare(b.id));
	const mapping = records.map(({ doc, record }) => ({
		from: doc.id,
		to: record.id,
		title: doc.title,
		archived: !!doc.archived,
		path: doc.path,
	}));
	const revision = getRecordRevision(
		JSON.stringify([
			mapping,
			docs.map((d) => d.revision),
			affected.map((t) => [t.id, t.revision, t.source, t.filePath]),
		]),
	);
	return { records, change, preview: { mapping, tasks: affected.map((t) => t.id), revision } };
}
export function legacyDecision(doc: Document): Decision {
	const status = doc.decisionStatus ?? "proposed";
	const fields = getDecisionSections(doc.rawContent);
	return {
		...doc,
		type: "decision",
		date: doc.createdDate,
		status,
		decisionStatus: status,
		context: fields.context ?? "",
		decision: fields.decision ?? "",
		consequences: fields.consequences ?? "",
		alternatives: fields.alternatives,
	};
}
export function resolveDecision(records: Decision[], id: string) {
	const found = decisionIndex(records)(id);
	if (found === null) throw new RecordRefusedError(`Ambiguous decision ID: ${id}`);
	if (!found) throw new RecordRefusedError(`Decision not found: ${id}`);
	return found;
}
export async function listDecisions(core: Core, status?: string, search?: string, archived = false) {
	return filterDecisions(await core.allDecisions(), status, search, archived);
}
export async function readDecision(core: Core, id: string) {
	return resolveDecision(await core.allDecisions(), id);
}

/** Legacy document IDs remain valid before and after migration. */
export async function changeDecision(
	core: Core,
	id: string,
	action: DecisionAction,
	by?: string,
	expectedRevision?: string,
) {
	const doc = await readDecision(core, id);
	assertRecordRevision("Decision", doc, expectedRevision);
	if (doc.archived) throw new RecordRefusedError(`Decision ${doc.id} is archived.`);
	if (!decisionActions.includes(action)) throw new RecordRefusedError("Unknown decision action.");
	if (action === "supersede") {
		if (typeof by !== "string" || !by.trim()) throw new RecordRefusedError("Replacement decision ID is required.");
	} else if (by !== undefined) throw new RecordRefusedError("Only supersede accepts a replacement.");
	if (doc.decisionStatus === "superseded" || doc.supersededBy)
		throw new RecordRefusedError("Decision already superseded.");
	if (decisionReferenceKey(doc.id))
		return core.editDecision(doc.id, {
			status: action === "accept" ? "accepted" : action === "reject" ? "rejected" : "superseded",
			supersededBy: by,
			expectedRevision: expectedRevision ?? doc.revision,
		});
	return core.updateDocumentFromInput({
		id: doc.id,
		expectedRevision: expectedRevision ?? doc.revision,
		decisionStatus: action === "accept" ? "accepted" : action === "reject" ? "rejected" : "superseded",
		supersededBy: by,
	});
}

export function decisionSummary(doc: Document) {
	const { id, title, decisionStatus, supersededBy, createdDate, updatedDate, archived, sourceQuestion } = doc;
	return {
		id,
		title,
		...(decisionStatus && { status: decisionStatus, date: createdDate }),
		decisionStatus,
		supersededBy,
		createdDate,
		updatedDate,
		archived,
		sourceQuestion,
	};
}

/** One outgoing link per decision, potentially several incoming links. Walk both directions,
 * including archived documents. A broken or cyclic hand-written link must not invent a current decision. */
export async function decisionHistory(core: Core, id: string) {
	const docs = await core.allDecisions();
	const lookup = decisionIndex(docs);
	const resolve = (id: string) => {
		const result = lookup(id);
		if (result === null) throw new RecordRefusedError(`Ambiguous decision ID: ${id}`);
		return result;
	};
	const predecessors = new Map<string, Decision[]>();
	for (const record of docs) {
		if (!record.supersededBy) continue;
		const target = resolve(record.supersededBy);
		if (!target) continue;
		const older = predecessors.get(target.id) ?? [];
		older.push(record);
		predecessors.set(target.id, older);
	}
	const selected = resolve(id);
	if (!selected) throw new RecordRefusedError(`Decision not found: ${id}`);
	let last = selected;
	const seen = new Set([last.id]);
	let missing: string | undefined;
	while (last.supersededBy) {
		const next = resolve(last.supersededBy);
		if (!next) {
			missing = last.supersededBy;
			break;
		}
		const key = next.id;
		if (seen.has(key)) throw new RecordRefusedError("Replacement decision cannot create a cycle or refer to itself.");
		seen.add(key);
		last = next;
	}
	const chain = [last];
	for (const current of chain) {
		for (const older of predecessors.get(current.id) ?? []) {
			const record = resolve(older.id);
			if (record) chain.push(record);
		}
	}
	const tasks = await documentBacklinks(core, selected, docs);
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
				`${task.id}${task.question ? ` Q${task.question}` : ""} - ${task.title} [${task.relation}]${task.archived ? " [archived]" : ""}`,
		),
	].join("\n");
}
