import type { DecisionStatus } from "../../types";
import { useTranslation } from "../contexts/LanguageContext";

export const decisionStatusLabels = {
	proposed: "Proposed",
	accepted: "Accepted",
	rejected: "Rejected",
	superseded: "Superseded",
} satisfies Record<DecisionStatus, string>;

const colors = {
	proposed: "bg-amber-50 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
	accepted: "bg-green-50 text-green-800 dark:bg-green-900/40 dark:text-green-200",
	rejected: "bg-red-50 text-red-800 dark:bg-red-900/40 dark:text-red-200",
	superseded: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200",
};

export function DecisionStatusBadge({ status }: { status: DecisionStatus }) {
	const { t } = useTranslation();
	return (
		<span className={`shrink-0 rounded px-2 py-0.5 text-xs font-medium ${colors[status]}`} title={t("Decision record")}>
			{t(decisionStatusLabels[status])}
		</span>
	);
}
