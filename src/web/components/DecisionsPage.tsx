import { RelatedTask } from "./ReferencedBy";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { DecisionAction, DecisionHistory } from "../../core/decisions";
import { DECISION_STATUSES, type Document } from "../../types";
import { filterDecisions } from "../../utils/document-decision";
import { decisionKey, decisionPath as path, decisionReferenceKey } from "../../utils/decision-id";
import { useTranslation } from "../contexts/LanguageContext";
import { apiClient, hasConflictCode } from "../lib/api";
import { DecisionStatusBadge, decisionStatusLabels } from "./DecisionStatusBadge";
import LoadingSpinner from "./LoadingSpinner";
import StoredDate from "./StoredDate";

const link = "text-blue-600 hover:underline dark:text-blue-400";
const control =
	"rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-800 dark:hover:bg-gray-700";
const primary = "rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50";
const secondary = "text-xs text-gray-500 dark:text-gray-400";
const decisionIdsEqual = (a: string, b: string) => decisionKey(a) === decisionKey(b);

export function History({ id, dataVersion, close }: { id: string; dataVersion: number; close: () => void }) {
	const { t } = useTranslation();
	const [history, setHistory] = useState<DecisionHistory>();
	const [error, setError] = useState("");
	const [retry, setRetry] = useState(0);
	useEffect(() => {
		let active = true;
		setError("");
		apiClient
			.decisionHistory(id)
			.then((result) => {
				if (active) setHistory(result);
			})
			.catch((failure) => {
				if (active) setError(failure instanceof Error ? failure.message : "Failed to load decision history");
			});
		return () => {
			active = false;
		};
	}, [id, dataVersion, retry]);
	return (
		<section
			aria-label={t("Decision history")}
			className="min-w-0 rounded-xl border border-gray-200 bg-white p-5 dark:border-gray-700 dark:bg-gray-800"
		>
			<div className="mb-4 flex items-center justify-between gap-2">
				<h3 className="font-semibold">
					{t("Decision history")} · {id}
				</h3>
				<button
					type="button"
					aria-label={t("Close")}
					className="rounded px-2 text-lg hover:bg-gray-100 dark:hover:bg-gray-700"
					onClick={close}
				>
					×
				</button>
			</div>
			{error ? (
				<p role="alert" className="text-sm text-red-600">
					{t(error)}{" "}
					<button type="button" className={link} onClick={() => setRetry((v) => v + 1)}>
						{t("Retry")}
					</button>
				</p>
			) : !history ? (
				<LoadingSpinner />
			) : (
				<>
					<ol className="ml-2 space-y-5 border-l border-gray-200 dark:border-gray-600">
						{history.history.map((item) => (
							<li
								key={item.id}
								aria-current={decisionIdsEqual(item.id, history.id) ? "step" : undefined}
								className="relative pl-5"
							>
								<span
									aria-hidden="true"
									className={`absolute -left-1.5 top-1 h-3 w-3 rounded-full ring-4 ring-white dark:ring-gray-800 ${item.id === history.current ? "bg-emerald-500" : decisionIdsEqual(item.id, history.id) ? "bg-blue-500" : "bg-gray-300"}`}
								/>
								<div className="flex flex-wrap items-center gap-2">
									<span className={secondary + " font-mono"}>{item.id}</span>
									{item.decisionStatus && <DecisionStatusBadge status={item.decisionStatus} />}
									{item.archived && <span className={secondary}>{t("Archived")}</span>}
									{item.id === history.current && (
										<strong className="text-xs text-emerald-700 dark:text-emerald-400">{t("Current decision")}</strong>
									)}
								</div>
								<Link className={link + " mt-1 block break-words text-sm font-medium"} to={path(item.id)}>
									{item.title}
								</Link>
								{item.supersededBy && (
									<div className={secondary + " mt-1"}>
										{t("Superseded by")} → {item.supersededBy}
									</div>
								)}
							</li>
						))}
					</ol>
					{history.missing && (
						<p className="mt-4 text-sm text-amber-700 dark:text-amber-300">
							{t("Replacement unavailable")} · {history.missing}
						</p>
					)}
					{!history.current && <p className={secondary + " mt-4"}>{t("No current accepted decision")}</p>}
					{history.tasks.length > 0 && (
						<div className="mt-5 space-y-2 border-t border-gray-200 pt-4 text-sm dark:border-gray-700">
							<h4 className="font-semibold">{t("Related tasks")}</h4>
							{history.tasks.map((task) => (
								<RelatedTask key={task.id} task={task} />
							))}
						</div>
					)}
				</>
			)}
		</section>
	);
}

interface Props {
	docs: Document[];
	isLoading: boolean;
	dataVersion: number;
	dateFormat?: string;
	onRefresh: () => Promise<void>;
}

export default function DecisionsPage({ docs, isLoading, dataVersion, dateFormat, onRefresh }: Props) {
	const { t } = useTranslation();
	const [params, setParams] = useSearchParams();
	const history = params.get("history");
	const status = DECISION_STATUSES.find((value) => value === params.get("status"));
	const query = params.get("q") ?? "";
	const [replacing, setReplacing] = useState<Document>();
	const [by, setBy] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const all = useMemo(() => filterDecisions(docs, undefined, query), [docs, query]);
	const visible = status ? all.filter((doc) => doc.decisionStatus === status) : all;
	const changeParam = (name: string, value?: string) => {
		setNotice("");
		setError("");
		const next = new URLSearchParams(params);
		if (value) next.set(name, value);
		else next.delete(name);
		setParams(next, { replace: name === "q" });
		if (name !== "history") setReplacing(undefined);
	};
	const apply = async (doc: Document, action: DecisionAction) => {
		if (busy) return;
		setBusy(true);
		setError("");
		setNotice("");
		try {
			const saved = await apiClient.changeDecision(doc, action, action === "supersede" ? by : undefined);
			setReplacing(undefined);
			if (saved.decisionStatus)
				setNotice(
					`${saved.id} · ${t(decisionStatusLabels[saved.decisionStatus])}${saved.supersededBy ? ` → ${saved.supersededBy}` : ""}`,
				);
			await onRefresh();
		} catch (failure) {
			if (hasConflictCode(failure, "DOCUMENT_CHANGED")) {
				setReplacing(undefined);
				setError(t("A newer version of this document is available."));
				await onRefresh().catch(() => {});
			} else setError(failure instanceof Error ? t(failure.message) : t("Failed to save decision"));
		} finally {
			setBusy(false);
		}
	};
	if (isLoading && !docs.length) return <LoadingSpinner className="h-full" />;
	return (
		<div className="mx-auto max-w-7xl space-y-5 p-4 text-gray-900 sm:p-8 dark:text-gray-100">
			<header className="flex flex-wrap items-center justify-between gap-3">
				<h2 className="text-2xl font-bold tracking-tight">{t("Decisions")}</h2>
				<div className="flex items-center gap-3">
					<Link className={link + " text-sm"} to="/archive?category=decisions">
						{t("Archived")}
					</Link>
					<Link className={primary} to="/decisions/new">
						+ {t("New decision")}
					</Link>
				</div>
			</header>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap gap-1" role="group" aria-label={t("Decision status")}>
					{[undefined, ...DECISION_STATUSES].map((value) => {
						const count = value ? all.filter((d) => d.decisionStatus === value).length : all.length;
						return (
							<button
								key={value ?? "all"}
								type="button"
								aria-pressed={status === value}
								className={`rounded-lg px-3 py-2 text-sm font-medium ${status === value ? "bg-blue-50 text-blue-700 dark:bg-blue-900/60 dark:text-blue-200" : "text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"}`}
								onClick={() => changeParam("status", value)}
							>
								{value ? t(decisionStatusLabels[value]) : t("All decisions")}{" "}
								<span className="ml-1 tabular-nums opacity-75">{count}</span>
							</button>
						);
					})}
				</div>
				<input
					type="search"
					value={query}
					aria-label={t("Search decisions")}
					placeholder={t("Search decisions")}
					className={control + " min-w-0 w-full sm:w-60"}
					onChange={(e) => changeParam("q", e.target.value)}
				/>
			</div>
			{error && (
				<div role="alert" className="text-sm text-red-600 dark:text-red-400">
					{error}
				</div>
			)}
			{notice && (
				<div role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
					{notice}
				</div>
			)}
			<div className={history ? "grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,35%)]" : ""}>
				{history && (
					<aside className="min-w-0 lg:sticky lg:top-4 lg:col-start-2 lg:row-start-1 lg:max-h-[75vh] lg:overflow-auto">
						<History key={history} id={history} dataVersion={dataVersion} close={() => changeParam("history")} />
					</aside>
				)}
				<section className="min-w-0 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white dark:divide-gray-700 dark:border-gray-700 dark:bg-gray-800">
					{!visible.length && (
						<div className="py-16 text-center text-sm text-gray-500 dark:text-gray-400">
							{query || status ? t("No matching decisions") : t("No decisions yet")}
						</div>
					)}
					{visible.map((doc) => {
						const isSelected = !!history && decisionIdsEqual(history, doc.id);
						const canReplace = doc.decisionStatus !== "superseded" && !doc.supersededBy;
						return (
							<article
								key={doc.id + ":" + doc.path}
								className={`space-y-3 p-5 first:rounded-t-xl last:rounded-b-xl ${isSelected ? "bg-blue-50/50 dark:bg-blue-900/20" : ""}`}
							>
								<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
									<span className={secondary + " font-mono"}>{doc.id}</span>
									{doc.decisionStatus && <DecisionStatusBadge status={doc.decisionStatus} />}
									{doc.sourceQuestion && (
										<span className={secondary}>
											{doc.sourceQuestion.taskId} · Q{doc.sourceQuestion.index}
										</span>
									)}
									<StoredDate
										className={secondary + " ml-auto"}
										value={doc.updatedDate || doc.createdDate}
										dateFormat={dateFormat}
										compact
									/>
								</div>
								<Link
									className="block break-words font-semibold hover:text-blue-600 dark:hover:text-blue-400"
									to={path(doc.id)}
								>
									{doc.title}
								</Link>
								<div className="flex flex-wrap items-center gap-2 text-sm">
									{doc.supersededBy && (
										<Link className={link} to={path(doc.supersededBy)}>
											{t("Superseded by")} → {doc.supersededBy}
										</Link>
									)}
									{canReplace && doc.decisionStatus !== "accepted" && (
										<button
											type="button"
											disabled={busy}
											className={control + " text-emerald-700 dark:text-emerald-400"}
											onClick={() => void apply(doc, "accept")}
										>
											{t("Accept")}
										</button>
									)}
									{canReplace && doc.decisionStatus !== "rejected" && (
										<button
											type="button"
											disabled={busy}
											className={control + " text-red-600 dark:text-red-400"}
											onClick={() => void apply(doc, "reject")}
										>
											{t("Reject")}
										</button>
									)}
									{canReplace && doc.decisionStatus !== "rejected" && (
										<button
											type="button"
											disabled={busy}
											aria-expanded={replacing?.id === doc.id}
											className={control}
											onClick={() => {
												setNotice("");
												setError("");
												setReplacing(replacing?.id === doc.id ? undefined : doc);
												setBy("");
											}}
										>
											{t("Supersede")}
										</button>
									)}
									<button
										type="button"
										className={link + " ml-auto"}
										aria-expanded={isSelected}
										onClick={() => changeParam("history", isSelected ? undefined : doc.id)}
									>
										{t("Decision history")}
									</button>
								</div>
								{replacing?.id === doc.id && (
									<div className="flex flex-wrap items-center gap-2">
										<select
											className={control + " min-w-0 max-w-full flex-1"}
											aria-label={t("Superseded by")}
											value={by}
											onChange={(e) => setBy(e.target.value)}
										>
											<option value="">{t("Select replacement decision")}</option>
											{docs
												.filter(
													(d) =>
														d.type === "decision" &&
														!d.archived &&
														d.decisionStatus !== "rejected" &&
														!!decisionReferenceKey(d.id) === !!decisionReferenceKey(doc.id) &&
														!decisionIdsEqual(d.id, doc.id),
												)
												.map((d) => (
													<option key={d.id} value={d.id}>
														{d.id} · {d.title}
														{d.decisionStatus && ` (${t(decisionStatusLabels[d.decisionStatus])})`}
													</option>
												))}
										</select>
										<button
											type="button"
											disabled={busy || !by}
											className={primary}
											onClick={() => void apply(replacing, "supersede")}
										>
											{t("Confirm replacement")}
										</button>
										<button type="button" className={control} disabled={busy} onClick={() => setReplacing(undefined)}>
											{t("Cancel")}
										</button>
									</div>
								)}
							</article>
						);
					})}
				</section>
			</div>
		</div>
	);
}
