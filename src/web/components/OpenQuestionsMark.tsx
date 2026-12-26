import type { Task } from "../../types";
import { newestOpenQuestion } from "../../utils/task-questions";
import { useTranslation } from "../contexts/LanguageContext";

export default function OpenQuestionsMark({ task, compact }: { task: Task; compact?: boolean }) {
	const { t } = useTranslation();
	const open = newestOpenQuestion(task);
	if (!open) return null;
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
			aria-label={`${t("Needs feedback")} ${open.more + 1}`}
			title={`${t("Needs feedback")} · Q${open.question.index} · ${open.question.body}`}
		>
			{compact ? (
				<svg
					aria-hidden="true"
					className="h-3.5 w-3.5"
					viewBox="0 0 20 20"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.6"
					strokeLinecap="round"
				>
					<path d="M5 14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6l-5 3zM8 7a2 2 0 1 1 3 1.7Q10 9 10 10m0 1.7v.1" />
				</svg>
			) : (
				t("Needs feedback")
			)}{" "}
			{open.more + 1}
		</span>
	);
}
