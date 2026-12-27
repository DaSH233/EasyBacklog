import { decisionKey, decisionPath } from "../../utils/decision-id";
import { useState } from "react";
import type { Document } from "../../types";
import { documentReferenceKey } from "../../utils/document-id";
import { attachmentValue, type DocumentLink, localDocumentPath, webAddress } from "../../utils/task-documents";
import { useTranslation } from "../contexts/LanguageContext";
import { apiClient } from "../lib/api";
import { DecisionStatusBadge } from "./DecisionStatusBadge";

type Props = {
	entries: DocumentLink[];
	decisionMode?: boolean;
	documents: Document[];
	taskId?: string;
	readOnly: boolean;
	disabled: boolean;
	resolve: (value: string) => DocumentLink;
	onChange: (value: string, remove: boolean) => void;
};

const anchor = "min-w-0 break-words text-left text-sm font-medium text-blue-600 hover:underline dark:text-blue-400";
const muted = "text-xs text-gray-500 dark:text-gray-400";

export default function TaskDocuments({
	decisionMode = false,
	entries,
	documents,
	taskId,
	readOnly,
	disabled,
	resolve,
	onChange,
}: Props) {
	const { t } = useTranslation();
	const [adding, setAdding] = useState(false);
	const [query, setQuery] = useState("");
	const [error, setError] = useState("");
	const lookup = decisionMode ? decisionKey : documentReferenceKey;
	const attached = new Map(entries.map((entry) => [attachmentValue(entry), entry]));
	const text = query.trim();
	const choices = !adding
		? []
		: documents.filter((doc) => {
				const key = lookup(doc.id);
				return (
					key &&
					!doc.archived &&
					!attached.has(key) &&
					resolve(key).document &&
					(!text ||
						lookup(text) === key ||
						[doc.title, doc.id, ...(doc.tags ?? [])].join(" ").toLowerCase().includes(text.toLowerCase()))
				);
			});
	const toggle = () => {
		setAdding(!adding);
		setQuery("");
		setError("");
	};
	const attach = (value: string) => {
		if (disabled || !value) return;
		const link = resolve(value);
		const key = attachmentValue(link);
		if (decisionMode && link.document?.type !== "decision") return setError(t("Choose a decision"));
		if (!decisionMode && link.document?.type === "decision") return setError(t("Choose a document"));
		if (link.ambiguous) return setError(t("Ambiguous document"));
		if (attached.has(key)) return setError(t("Already attached"));
		if (link.missing || link.document?.archived) return setError(t("Document unavailable"));
		if (!link.key && !webAddress(value) && !localDocumentPath(value))
			return setError(t("Use a project path or an HTTP(S) URL"));
		onChange(key, false);
		toggle();
	};
	if (!attached.size && readOnly) return null;
	return (
		<section className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
			<div className="flex items-center justify-between gap-3">
				<h3 className="text-sm font-semibold tracking-tight text-gray-900 dark:text-gray-100">
					{t(decisionMode ? "Decisions" : "Documentation")}
				</h3>
				{!readOnly && (
					<button
						type="button"
						disabled={disabled}
						aria-expanded={adding}
						onClick={toggle}
						className="rounded-md px-2 py-1 text-sm font-medium text-blue-600 hover:bg-blue-50 disabled:opacity-50 dark:text-blue-400 dark:hover:bg-gray-700"
					>
						{adding ? t("Cancel") : "+ " + t(decisionMode ? "Add decision" : "Add document")}
					</button>
				)}
			</div>
			{adding && !readOnly && (
				<form
					className="mt-3"
					onSubmit={(event) => {
						event.preventDefault();
						if (lookup(text) || (!decisionMode && (/[./\\:]/.test(text) || !choices.length))) return attach(text);
						const matches = choices.filter((doc) => doc.title.toLowerCase() === text.toLowerCase());
						if (matches.length !== 1 || !matches[0])
							return setError(t(decisionMode ? "Choose a decision" : "Choose a document"));
						attach(matches[0].id);
					}}
				>
					<div className="flex gap-2">
						<input
							aria-label={t(decisionMode ? "Search decisions" : "Search documents")}
							placeholder={t(decisionMode ? "Search decisions" : "Search documents, enter a URL or project path")}
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								setError("");
							}}
							disabled={disabled}
							className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
						/>
						<button
							type="submit"
							disabled={disabled || !text}
							className="rounded-md bg-blue-600 px-3 text-sm text-white disabled:opacity-50"
						>
							{t("Add")}
						</button>
					</div>
					{choices.length > 0 && (
						<ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-gray-200 dark:border-gray-600">
							{choices.map((doc) => (
								<li key={doc.id}>
									<button
										type="button"
										disabled={disabled}
										onClick={() => attach(doc.id)}
										className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-blue-50 dark:hover:bg-gray-700"
									>
										<span className="truncate">{doc.title}</span>
										<span className={muted}>{doc.id}</span>
										{doc.decisionStatus && <DecisionStatusBadge status={doc.decisionStatus} />}
									</button>
								</li>
							))}
						</ul>
					)}
				</form>
			)}
			{error && (
				<p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
					{error}
				</p>
			)}
			{attached.size > 0 && (
				<ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700">
					{[...attached].map(([value, link]) => {
						const doc = link.document;
						const path = localDocumentPath(value);
						return (
							<li key={value} className="flex items-center gap-2 py-2 text-sm">
								<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 break-all">
									{link.ambiguous || link.missing ? (
										<>
											<span className="break-all">{link.value}</span>
											<span className="text-xs text-amber-700 dark:text-amber-400">
												{t(
													link.ambiguous ? (decisionMode ? "Ambiguous decision" : "Ambiguous document") : "Broken link",
												)}
											</span>
										</>
									) : doc && link.key ? (
										<>
											<a
												className={anchor}
												href={
													(doc.type === "decision" ? decisionPath(link.key) : "/documentation/" + link.key) +
													(link.fragment ?? "")
												}
											>
												{doc.title}
											</a>
											<span className={muted}>
												{link.key}
												{link.fragment}
											</span>
											{doc.decisionStatus && <DecisionStatusBadge status={doc.decisionStatus} />}
											{doc.archived && <span className={muted}>{t("Archived")}</span>}
										</>
									) : webAddress(value) ? (
										<a href={value} className={anchor} rel="noopener noreferrer" target="_blank">
											{value} ↗
										</a>
									) : path && taskId ? (
										<button
											type="button"
											title={t("Open in local editor")}
											className={anchor}
											onClick={async () => {
												setError("");
												try {
													await apiClient.openTaskFile(taskId, link.value);
												} catch (e) {
													setError(t(e instanceof Error ? e.message : "File not found or unavailable"));
												}
											}}
										>
											{path}
										</button>
									) : (
										<span>{value}</span>
									)}
								</div>
								{!readOnly && (
									<button
										type="button"
										aria-label={t(decisionMode ? "Detach decision" : "Detach document") + " " + value}
										title={t(decisionMode ? "Detach decision" : "Detach document")}
										className="shrink-0 rounded px-2 text-lg text-gray-500 hover:text-red-500"
										disabled={disabled}
										onClick={() => {
											setError("");
											onChange(value, true);
										}}
									>
										×
									</button>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
