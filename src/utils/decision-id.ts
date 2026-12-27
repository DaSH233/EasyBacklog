import type { Decision } from "../types/index.ts";
import { documentReferenceKey } from "./document-id.ts";
import { entityIdKey } from "./entity-id.ts";

export function decisionReferenceKey(value: string) {
	const match = /^(?:#?(decision-\d+)|\/decisions\/((?:decision-)?\d+)(?:\/[^/?#]+)?)(?:#.*)?$/i.exec(value.trim());
	const id = match?.[1] ?? match?.[2];
	return id ? entityIdKey("decision", id) : null;
}
export function decisionKey(value: string) {
	return (
		decisionReferenceKey(value) ??
		documentReferenceKey(value) ??
		(/^\d+$/.test(value.trim()) ? entityIdKey("decision", value) : null)
	);
}
export function decisionPath(id: string) {
	return `/decisions/${encodeURIComponent(id)}`;
}
export function decisionIndex(records: readonly Decision[], base?: string) {
	const map = new Map<string, Decision | null>();
	for (const record of records) {
		const keys = new Set([decisionKey(record.id), record.legacyId && documentReferenceKey(record.legacyId)]);
		if (base) {
			const legacy = record.legacyPath ?? (documentReferenceKey(record.id) ? record.path : undefined);
			for (const prefix of ["", "archive/"]) {
				if (legacy) keys.add(`${base}/${prefix}docs/${legacy}`);
				if (record.path && decisionReferenceKey(record.id)) keys.add(`${base}/${prefix}decisions/${record.path}`);
			}
		}
		for (const key of keys) if (key) map.set(key, map.has(key) ? null : record);
	}
	return (value: string) => {
		const path = value
			.trim()
			.replaceAll("\\", "/")
			.replace(/^(?:\.\/)+/, "");
		const key = base ? (decisionReferenceKey(value) ?? documentReferenceKey(value)) : decisionKey(value);
		if (key) return map.get(key);
		if (map.has(path)) return map.get(path);
		const hash = path.lastIndexOf("#");
		return hash > 0 ? map.get(path.slice(0, hash)) : undefined;
	};
}
