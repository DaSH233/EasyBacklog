import type { Document, Task } from "../types/index.ts";
import { documentReferenceKey } from "./document-id.ts";

export type LinkedDocument = Pick<Document, "id" | "title" | "archived" | "decisionStatus" | "type">;
export type DocumentLink = {
	value: string;
	key?: string;
	document?: LinkedDocument;
	ambiguous?: boolean;
	missing?: boolean;
	fragment?: string;
};

export function webAddress(value: string) {
	return /^https?:\/\/\S+$/i.test(value) && URL.canParse(value);
}

export function localDocumentPath(value: string) {
	const path = value
		.trim()
		.replaceAll("\\", "/")
		.replace(/^(?:\.\/)+/, "");
	if (!path || path.startsWith("/") || path.includes(":") || path.split("/").includes("..")) return null;
	return path;
}

/** Resolve only full project paths. Never infer a document from a filename, title or URL. */
export function documentResolver(docs: readonly Document[], backlogDir?: string) {
	const ids = new Map<string, LinkedDocument | null>();
	const paths = new Map<string, string | null>();
	for (const doc of docs) {
		const key = /^doc-\d+$/i.test(doc.id) ? documentReferenceKey(doc.id) : null;
		if (!key) continue;
		const { id, title, type, decisionStatus, archived } = doc;
		ids.set(key, ids.has(key) ? null : { id, title, type, decisionStatus, archived });
		if (!doc.path || !backlogDir) continue;
		for (const base of ["docs", "archive/docs"]) {
			const path = localDocumentPath([backlogDir, base, doc.path].join("/"));
			if (path) paths.set(path, paths.has(path) ? null : key);
		}
	}
	return (value: string): DocumentLink => {
		const direct = documentReferenceKey(value);
		const path = localDocumentPath(value);
		let key = direct ?? (path ? paths.get(path) : undefined);
		const hash = value.trim().indexOf("#", 1);
		let fragment = direct && hash > 0 ? value.trim().slice(hash) : undefined;
		if (key === undefined && path) {
			// A filename itself may contain '#'. Prefer the entire filename over a fragment.
			for (let i = path.lastIndexOf("#"); i > 0; i = path.lastIndexOf("#", i - 1)) {
				key = paths.get(path.slice(0, i));
				if (key !== undefined) {
					fragment = path.slice(i);
					break;
				}
			}
		}
		const document = key ? ids.get(key) : undefined;
		if (key === null || document === null) return { value, ambiguous: true };
		if (key) return { value, key, document, missing: !document, fragment };
		return { value };
	};
}

export function attachmentValue(link: DocumentLink) {
	if (link.ambiguous) return link.value;
	if (link.key) return link.key + (link.fragment ?? "");
	const path = localDocumentPath(link.value);
	// A literal file "./doc-1" must not turn into a document ID on the next read.
	return path && !documentReferenceKey(path) ? path : link.value;
}

export function attachmentEntries(
	task: Pick<Task, "documentation" | "references">,
	resolve: (value: string) => DocumentLink,
) {
	const documents = (task.documentation ?? []).map(resolve);
	const references: string[] = [];
	for (const ref of task.references ?? []) {
		const link = resolve(ref);
		if (link.key || link.ambiguous || task.documentation?.includes(ref)) documents.push(link);
		else references.push(ref);
	}
	return { documents, references };
}
