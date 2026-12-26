import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { DocumentBacklink } from "../../core/document-backlinks";
import { useRecordLinks } from "../contexts/TaskIdIndexContext";
import { useTranslation } from "../contexts/LanguageContext";
import { apiClient } from "../lib/api";

export function RelatedTask({ task }: { task: DocumentBacklink }) {
	const { t } = useTranslation();
	return (
		<Link
			className="block text-blue-600 dark:text-blue-400 hover:underline break-words"
			to={`/tasks/${encodeURIComponent(task.id)}`}
		>
			{task.id} — {task.title} ·{" "}
			{task.question
				? `${t("Source question")} Q${task.question}`
				: task.relation === "explicit"
					? t("Explicit reference")
					: t("Mention")}
			{task.archived && ` (${t("Archived")})`}
		</Link>
	);
}

export default function ReferencedBy({ recordKey }: { recordKey: string }) {
	const { dataVersion } = useRecordLinks();
	const { t } = useTranslation();
	const [result, setResult] = useState<{ id: string; tasks?: DocumentBacklink[] }>();
	useEffect(() => {
		const request = new AbortController();
		apiClient
			.fetchDocBacklinks(recordKey, request.signal)
			.then((tasks) => {
				if (!request.signal.aborted) setResult({ id: recordKey, tasks });
			})
			.catch(() => {
				if (!request.signal.aborted) setResult({ id: recordKey });
			});
		return () => request.abort();
	}, [recordKey, dataVersion]);
	if (result?.id !== recordKey) return null;
	if (!result.tasks) return <p role="alert">{t("Failed to load related tasks")}</p>;
	if (!result.tasks.length) return null;
	return (
		<section className="mt-8 border-t border-gray-200 dark:border-gray-700 pt-6">
			<h2 className="text-lg font-semibold mb-3">{t("Referenced by")}</h2>
			<ul className="space-y-2">
				{result.tasks.map((task) => (
					<li key={task.id}>
						<RelatedTask task={task} />
					</li>
				))}
			</ul>
		</section>
	);
}
