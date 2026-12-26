import type { Milestone } from "../types/index.ts";

export class InvalidMilestoneError extends Error {}

function key(value: string) {
	return value
		.trim()
		.toLowerCase()
		.replace(/^(?:m-)?0*(\d+)$/, "m-$1");
}

/** An exact ID wins over a numeric title. Never assign a name shared by two records. */
export function resolveMilestoneInputForStorage(value: string, milestones: Pick<Milestone, "id" | "title">[]) {
	const normalized = value.trim().toLowerCase();
	// Preserve the historical exact and unpadded ID tie-breaks for legacy m-1 / m-01 projects.
	const exact = milestones.filter((m) => m.id.trim().toLowerCase() === normalized);
	const canonical = milestones.filter((m) => m.id.trim().toLowerCase() === key(value));
	const ids = exact.length ? exact : canonical.length ? canonical : milestones.filter((m) => key(m.id) === key(value));
	const matches = ids.length ? ids : milestones.filter((m) => m.title.trim().toLowerCase() === normalized);
	if (matches.length === 1 && matches[0]) return matches[0].id;
	if (matches.length)
		throw new InvalidMilestoneError(
			`Ambiguous milestone "${value}". Specify a unique milestone ID (${matches.map((m) => m.id).join(", ")}).`,
		);
	throw new InvalidMilestoneError(
		`Milestone not found: ${value}. Run 'backlog milestone list --json' or create it with 'backlog milestone add'.`,
	);
}
