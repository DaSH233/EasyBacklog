import { DECISION_STATUSES, type DecisionStatus, type DocumentType } from "../types/index.ts";

export function documentDecisionStatus(type: DocumentType, value: unknown): DecisionStatus | undefined {
	if (type !== "decision") {
		if (value !== undefined) throw new Error("Decision status requires a document of type decision.");
		return undefined;
	}
	if (value === undefined) return "proposed";
	const status = DECISION_STATUSES.find((candidate) => candidate === value);
	if (!status) throw new Error(`Decision status must be one of: ${DECISION_STATUSES.join(", ")}.`);
	return status;
}

export function decisionTemplate(translate: (heading: string) => string = (heading) => heading): string {
	return ["Background", "Alternatives", "Decision", "Rationale", "Consequences", "Related tasks"]
		.map((heading) => `## ${translate(heading)}`)
		.join("\n\n");
}
