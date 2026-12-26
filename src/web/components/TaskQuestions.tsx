import { useState } from "react";
import type { Document, TaskQuestion, TaskQuestionMessage, TaskUpdateInput } from "../../types";
import { questionsForDisplay } from "../../utils/task-questions";
import { useTranslation } from "../contexts/LanguageContext";
import MermaidMarkdown from "./MermaidMarkdown";
import StoredDate from "./StoredDate";

type Entry = { index?: number; author: string; body: string };
interface Props {
	questions: TaskQuestion[];
	dateFormat?: string;
	readOnly: boolean;
	busy: boolean;
	onPromote: (index: number, title: string, decision: string) => Promise<Document>;
	onDirty: (dirty: boolean) => void;
	onSubmit: (updates: Pick<TaskUpdateInput, "askQuestion" | "answerQuestion">) => Promise<void>;
}

export default function TaskQuestions({ questions, dateFormat, readOnly, busy, onDirty, onPromote, onSubmit }: Props) {
	const { t } = useTranslation();
	const [entry, setEntry] = useState<Entry>();
	const [proposal, setProposal] = useState<{ index: number; title: string; decision: string }>();
	const [promoting, setPromoting] = useState(false);
	const [links, setLinks] = useState<Record<number, string>>({});
	const [error, setError] = useState("");
	const { open, answered } = questionsForDisplay(questions);
	if (readOnly && !questions.length) return null;
	const change = (next?: Entry) => {
		setEntry(next);
		setError("");
		onDirty(!!(next?.body.trim() || next?.author.trim()));
	};
	const submit = async () => {
		if (!entry?.body.trim() || busy) return;
		const message = { body: entry.body.trim(), author: entry.author.trim() || undefined };
		try {
			await onSubmit(entry.index ? { answerQuestion: { ...message, index: entry.index } } : { askQuestion: message });
			change();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t("Failed to save question or answer"));
		}
	};
	const promote = async () => {
		if (!proposal || promoting || busy || !proposal.title.trim() || !proposal.decision.trim()) return;
		setPromoting(true);
		setError("");
		try {
			const doc = await onPromote(proposal.index, proposal.title.trim(), proposal.decision.trim());
			setLinks((previous) => ({ ...previous, [proposal.index]: doc.id }));
			setProposal(undefined);
			onDirty(false);
		} catch (failure) {
			setError(failure instanceof Error ? t(failure.message) : t("Failed to save decision"));
		} finally {
			setPromoting(false);
		}
	};
	const button =
		"shrink-0 rounded-md px-2 py-1 text-sm font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-50 dark:text-blue-400 dark:hover:bg-blue-900/30";
	const renderMessage = (label: string, message: TaskQuestionMessage) => (
		<div className="min-w-0 break-words">
			<div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
				<strong className="text-gray-800 dark:text-gray-200">{label}</strong>
				{message.author && <span>{message.author}</span>}
				<StoredDate value={message.createdDate} dateFormat={dateFormat} />
			</div>
			<MermaidMarkdown source={message.body} />
		</div>
	);
	const renderThread = (question: TaskQuestion) => {
		const docId = question.decisionId ?? links[question.index];
		return (
			<article
				key={question.index}
				className={`mt-3 space-y-2 border-l-2 pl-3 ${question.answer ? "border-emerald-500" : "border-amber-400"}`}
			>
				{renderMessage(`Q${question.index}`, question)}
				{question.answer
					? renderMessage(t("Answer"), question.answer)
					: !readOnly &&
						!entry &&
						!proposal && (
							<button
								type="button"
								className={button}
								disabled={busy}
								onClick={() => change({ index: question.index, body: "", author: "" })}
							>
								{t("Answer Q{number}", { number: question.index })}
							</button>
						)}
				{question.answer &&
					(docId ? (
						<a className={button} href={`/documentation/${encodeURIComponent(docId)}`}>
							{t("Decision record")} · {docId} →
						</a>
					) : (
						!readOnly &&
						!entry &&
						!proposal && (
							<button
								type="button"
								className={button}
								disabled={busy}
								onClick={() => {
									setProposal({
										index: question.index,
										title: question.body.split("\n")[0]?.slice(0, 120) ?? "",
										decision: question.answer?.body ?? "",
									});
									onDirty(true);
									setError("");
								}}
							>
								{t("Create decision from answer")}
							</button>
						)
					))}
				{proposal?.index === question.index && !readOnly && (
					<div className="mt-3 space-y-2 rounded-md border border-gray-200 p-3 dark:border-gray-600">
						<input
							className="w-full rounded-md border border-gray-300 bg-transparent p-2 text-sm dark:border-gray-600"
							aria-label={t("Decision title")}
							placeholder={t("Decision title")}
							value={proposal.title}
							disabled={promoting || busy}
							onChange={(event) => setProposal({ ...proposal, title: event.target.value })}
						/>
						<textarea
							className="w-full rounded-md border border-gray-300 bg-transparent p-2 text-sm dark:border-gray-600"
							rows={4}
							aria-label={t("Decision text")}
							value={proposal.decision}
							disabled={promoting || busy}
							onChange={(event) => setProposal({ ...proposal, decision: event.target.value })}
						/>
						<div className="flex justify-end gap-2">
							<button
								type="button"
								className={button}
								disabled={promoting}
								onClick={() => {
									setProposal(undefined);
									setError("");
									onDirty(false);
								}}
							>
								{t("Cancel")}
							</button>
							<button
								type="button"
								className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
								disabled={promoting || busy || !proposal.title.trim() || !proposal.decision.trim()}
								onClick={() => void promote()}
							>
								{t("Create proposed decision")}
							</button>
						</div>
						{error && (
							<div role="alert" className="text-sm text-red-600 dark:text-red-400">
								{error}
							</div>
						)}
					</div>
				)}
			</article>
		);
	};
	const action = entry?.index ? t("Answer Q{number}", { number: entry.index }) : t("Ask a question");
	const answeredElsewhere = entry?.index && !open.some((q) => q.index === entry.index);
	return (
		<section
			aria-label={t("Questions & answers")}
			className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800"
		>
			<div className="flex items-center justify-between gap-2">
				<h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
					{t("Questions & answers")}{" "}
					{open.length > 0 && (
						<span className="ml-2 text-xs font-medium text-amber-700 dark:text-amber-300">
							{t("Needs feedback")} {open.length}
						</span>
					)}
				</h3>
				{!readOnly && !entry && !proposal && (
					<button type="button" className={button} disabled={busy} onClick={() => change({ body: "", author: "" })}>
						{t("Ask a question")}
					</button>
				)}
			</div>
			{open.map(renderThread)}
			{entry && !readOnly && (
				<div className="mt-3 space-y-2">
					<textarea
						rows={3}
						aria-label={action}
						placeholder={action}
						disabled={busy}
						value={entry.body}
						onChange={(e) => change({ ...entry, body: e.target.value })}
						className="block w-full rounded-md border border-gray-300 bg-transparent p-2 text-sm dark:border-gray-600 dark:text-gray-100"
					/>
					<div className="flex flex-wrap items-center gap-2">
						<input
							aria-label={t("Author (optional)")}
							placeholder={t("Author (optional)")}
							disabled={busy}
							value={entry.author}
							onChange={(e) => change({ ...entry, author: e.target.value })}
							className="mr-auto min-w-0 rounded-md border border-gray-300 bg-transparent px-2 py-1.5 text-sm dark:border-gray-600 dark:text-gray-100"
						/>
						<button type="button" disabled={busy} className={button} onClick={() => change()}>
							{t("Cancel")}
						</button>
						<button
							type="button"
							disabled={busy || !entry.body.trim() || !!answeredElsewhere}
							onClick={() => void submit()}
							className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
						>
							{action}
						</button>
					</div>
					{(error || answeredElsewhere) && (
						<div role="alert" className="text-sm text-red-600 dark:text-red-400">
							{answeredElsewhere ? t("This question has already been answered.") : error}
						</div>
					)}
				</div>
			)}
			{answered.length > 0 && (
				<details className="mt-3">
					<summary className="cursor-pointer text-sm text-gray-600 dark:text-gray-300">
						{t("Answered ({count})", { count: answered.length })}
					</summary>
					{answered.map(renderThread)}
				</details>
			)}
		</section>
	);
}
