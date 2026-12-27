import { ARCHIVED_DOCUMENT_NOTICE } from "../../core/backlog.ts";
import { stripDecisionSectionMarkers } from "../../markdown/structured-sections.ts";
import type { Document } from "../../types/index.ts";
import { formatUtcDateForDisplay } from "../../utils/utc-date-display.ts";
import type { CallToolResult } from "../types.ts";

function formatTags(tags?: string[]): string {
	if (!tags || tags.length === 0) {
		return "Tags: (none)";
	}
	return `Tags: ${tags.join(", ")}`;
}

function buildDocumentText(document: Document, options?: { includeContent?: boolean }): string {
	const lines: string[] = [
		// The same line the CLI prints above an archived document.
		...(document.archived ? [ARCHIVED_DOCUMENT_NOTICE, ""] : []),
		`${document.id.toLowerCase().startsWith("decision-") ? "Decision" : "Document"} ${document.id} - ${document.title}`,
		`Type: ${document.type}`,
		...(document.supersededBy ? [`Superseded by: ${document.supersededBy}`] : []),
		...(document.decisionStatus ? [`Decision status: ${document.decisionStatus}`] : []),
		...(document.sourceQuestion ? [`Source: ${document.sourceQuestion.taskId} Q${document.sourceQuestion.index}`] : []),
		`Path: ${document.path ?? "(unknown)"}`,
		`Created: ${formatUtcDateForDisplay(document.createdDate, { appendUtcLabel: true })}`,
	];

	if (document.updatedDate) {
		lines.push(`Updated: ${formatUtcDateForDisplay(document.updatedDate, { appendUtcLabel: true })}`);
	}

	lines.push(formatTags(document.tags));

	if (options?.includeContent !== false) {
		lines.push("");
		const content = document.id.toLowerCase().startsWith("decision-")
			? stripDecisionSectionMarkers(document.rawContent)
			: document.rawContent;
		lines.push(content?.trim() ? content : "(empty document)");
	}

	return lines.join("\n");
}

export async function formatDocumentCallResult(
	document: Document,
	options: { includeContent?: boolean; summaryLines?: string[] } = {},
): Promise<CallToolResult> {
	const summary = options.summaryLines?.filter((line) => line.trim().length > 0).join("\n");
	const documentText = buildDocumentText(document, { includeContent: options.includeContent });
	const text = summary ? `${summary}\n\n${documentText}` : documentText;

	return {
		content: [
			{
				type: "text",
				text,
			},
		],
	};
}
