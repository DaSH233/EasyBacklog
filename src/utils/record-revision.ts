import { createHash } from "node:crypto";

/** A revision describes the file that was read, including edits outside Backlog's owned fields. */
export function getRecordRevision(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

export class RecordChangedError extends Error {
	constructor(kind: "Task" | "Document" | "Decision", id: string) {
		super(`${kind} ${id} has changed. Refresh and discard your edits before saving.`);
		this.name = "RecordChangedError";
	}
}

/** Compare the locked record with the version the editor opened, before changing any fields. */
export function assertRecordRevision(
	kind: "Task" | "Document" | "Decision",
	record: { id: string; revision?: string },
	expectedRevision?: string,
): void {
	if (expectedRevision !== undefined && record.revision !== expectedRevision)
		throw new RecordChangedError(kind, record.id);
}
