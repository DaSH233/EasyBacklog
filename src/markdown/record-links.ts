import { fromMarkdown } from "mdast-util-from-markdown";
import type { Task } from "../types/index.ts";
import { decisionReferenceKey } from "../utils/decision-id.ts";
import { documentIdKey, documentReferenceKey } from "../utils/document-id.ts";

type RecordIdentity = { id: string; title: string };
type Node = { type: string; value?: string; url?: string; children?: Node[] };
export type RecordLinkIndex = Map<string, RecordIdentity>;
const skipped = new Set(["link", "linkReference", "definition", "code", "inlineCode"]);

export function buildRecordLinkIndex(docs: RecordIdentity[]): RecordLinkIndex {
	const index: RecordLinkIndex = new Map();
	const seen = new Set<string>();
	for (const record of docs) {
		const key = decisionReferenceKey(record.id) ?? documentIdKey(record.id);
		if (!key) continue;
		if (seen.has(key)) {
			index.delete(key);
			continue;
		}
		seen.add(key);
		index.set(key, record);
	}
	return index;
}

function matches(value: string) {
	return Array.from(value.matchAll(/#?(?:doc|decision)-[0-9]+/gi))
		.filter((match) => {
			const start = match.index;
			const end = start + match[0].length;
			return (
				!/[\p{L}\p{N}\p{M}_/\\.#-]$/u.test(value.slice(0, start)) &&
				!/^[\p{L}\p{N}\p{M}_/\\-]|^\.[\p{L}\p{N}\p{M}]/u.test(value.slice(end))
			);
		})
		.map((match) => {
			const id = match[0].replace(/^#/, "");
			return {
				start: match.index,
				text: match[0],
				key: (decisionReferenceKey(id) ?? documentIdKey(id)) as string,
				route: decisionReferenceKey(id) ? "decisions" : "documentation",
			};
		});
}

function visit(node: Node, onText: (node: Node) => Node[]): void {
	if (skipped.has(node.type) || !node.children) return;
	node.children = node.children.flatMap((child) => {
		if (child.type === "text") return onText(child);
		visit(child, onText);
		return [child];
	});
}

export function createRecordLinkPlugin(index: RecordLinkIndex) {
	return () => (tree: Node) =>
		visit(tree, (node) => {
			const value = node.value ?? "";
			const parts: Node[] = [];
			let cursor = 0;
			for (const ref of matches(value)) {
				parts.push({ type: "text", value: value.slice(cursor, ref.start) });
				const title = index.get(ref.key)?.title;
				parts.push({
					type: "link",
					url: `/${ref.route}/${ref.key}`,
					children: [{ type: "text", value: title ? `${ref.text} — ${title}` : ref.text }],
				});
				cursor = ref.start + ref.text.length;
			}
			parts.push({ type: "text", value: value.slice(cursor) });
			return parts;
		});
}

/** Fast candidate check before expanding deferred task sections or constructing an AST. */
export function couldMentionDocument(text: string | undefined, key: string) {
	return (
		text?.match(/(?:doc|decision)-\d+/gi)?.some((id) => (decisionReferenceKey(id) ?? documentIdKey(id)) === key) ??
		false
	);
}

export function taskMentionsDocument(task: Task, key: string, parse = fromMarkdown) {
	const bodies = [
		task.description,
		task.implementationPlan,
		task.implementationNotes,
		task.finalSummary,
		...(task.comments ?? []).map((comment) => comment.body),
		...(task.questions ?? []).flatMap((q) => [q.body, q.answer?.body]),
	];
	return bodies.some((body) => {
		if (!body || !couldMentionDocument(body, key)) return false;
		const tree = parse(body, { extensions: [{ disable: { null: ["htmlFlow", "htmlText"] } }] });
		let found = false;
		visit(tree, (node) => {
			if (!found) found = matches(node.value ?? "").some((ref) => ref.key === key);
			return [node];
		});
		return found;
	});
}

export function explicitlyReferencesDocument(task: Task, key: string) {
	return [
		...(task.references ?? task.rowSummary?.decisionReferences ?? []),
		...(task.documentation ?? []),
		...(task.decisions ?? []),
	].some((ref) => (decisionReferenceKey(ref) ?? documentReferenceKey(ref)) === key);
}
