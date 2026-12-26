import type { DocumentType } from "../types/index.ts";

const headings = {
	readme: ["Overview", "Installation", "Quick start", "Configuration", "Usage examples"],
	guide: ["Goal", "Prerequisites", "Steps", "Verification", "Troubleshooting"],
	specification: ["Scope", "Requirements", "Constraints", "Acceptance criteria", "Open questions"],
	other: ["Summary", "Details", "Further reading"],
	decision: ["Background", "Alternatives", "Decision", "Rationale", "Consequences", "Related tasks"],
} satisfies Record<DocumentType, string[]>;

export function documentTemplate(
	type: DocumentType,
	translate: (heading: string) => string = (heading) => heading,
	sections: Partial<Record<string, string>> = {},
) {
	return headings[type]
		.map((heading) => [`## ${translate(heading)}`, sections[heading]].filter(Boolean).join("\n\n"))
		.join("\n\n");
}
