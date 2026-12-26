import type { TaskRemovalPreview } from "../../types/index.ts";
import type { useTranslation } from "../contexts/LanguageContext";

export function removalLines(impact: TaskRemovalPreview, t: ReturnType<typeof useTranslation>["t"]): string {
	return impact.affected
		.map((row) => {
			const changes = [
				row.milestone && t("Clear milestone"),
				row.dependency && t("Remove dependency"),
				row.reference && t("Remove reference"),
				row.becomesReady && t("Becomes ready"),
			].filter(Boolean);
			return `${row.id} (${t(row.kind === "task" ? "Task" : row.kind === "archived" ? "Archived" : row.kind === "archivedDraft" ? "Archived draft" : "Draft")}) — ${changes.join(" · ")}`;
		})
		.join("\n");
}
