import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import type { Decision, DecisionInput, Document } from "../../types";
import { DECISION_STATUSES } from "../../types";
import { decisionKey, decisionPath, decisionReferenceKey } from "../../utils/decision-id";
import { getAdditionalDecisionMarkdown } from "../../markdown/structured-sections";
import { useTranslation } from "../contexts/LanguageContext";
import { useUnsavedChangesWarning } from "../hooks/useUnsavedChangesWarning";
import { apiClient, hasConflictCode } from "../lib/api";
import { DecisionStatusBadge, decisionStatusLabels } from "./DecisionStatusBadge";
import { History } from "./DecisionsPage";
import MermaidMarkdown from "./MermaidMarkdown";
import StoredDate from "./StoredDate";
import LoadingSpinner from "./LoadingSpinner";

const fields = {
	context: "Background",
	decision: "Decision",
	consequences: "Consequences",
	alternatives: "Alternatives",
} as const;
const keys = Object.keys(fields) as Array<keyof typeof fields>;
const button =
	"rounded-md border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50";
const primary = "rounded-md bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50";
const input = "w-full rounded-md border border-gray-300 bg-white p-2 dark:border-gray-600 dark:bg-gray-900";
const link = "text-sm text-blue-600 hover:underline dark:text-blue-400";
type Props = { docs: Document[]; onRefresh: () => Promise<void>; dataVersion: number; dateFormat?: string };
export default function DecisionDetail(props: Props) {
	const { id = "" } = useParams();
	return <Reader key={id} id={id} {...props} />;
}
function Reader({ id, docs, onRefresh, dataVersion, dateFormat }: Props & { id: string }) {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const creating = id === "new";
	const [record, setRecord] = useState<Decision>();
	const [edits, setEdits] = useState<DecisionInput>({});
	const [editing, setEditing] = useState(creating);
	const [history, setHistory] = useState(true);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [stale, setStale] = useState(false);
	const [retry, setRetry] = useState(0);
	const leaving = useRef(false);
	const dirty = editing && Object.keys(edits).length > 0;
	const mayLeave = () => !dirty || window.confirm(t("Discard unsaved changes?"));
	useUnsavedChangesWarning(dirty);
	useBlocker(
		({ currentLocation, nextLocation }) =>
			!leaving.current && currentLocation.pathname !== nextLocation.pathname && !mayLeave(),
	);
	useEffect(() => {
		if (creating) return;
		let live = true;
		void apiClient
			.fetchDecision(id)
			.then((row) => {
				if (!live) return;
				if (editing && record) {
					if (row.revision !== record.revision || !!row.archived !== !!record.archived) setStale(true);
					return;
				}
				if (row.id !== id) {
					navigate(decisionPath(row.id) + window.location.search + window.location.hash, { replace: true });
					return;
				}
				setRecord(row);
				setStale(false);
				setError("");
			})
			.catch((e) => {
				if (live) setError(t(e.message));
			});
		return () => {
			live = false;
		};
	}, [id, dataVersion, retry, editing]);
	const legacy = record && !decisionReferenceKey(record.id);
	const status = edits.status ?? record?.status ?? "proposed";
	const title = edits.title ?? record?.title ?? "";
	const replacement = edits.supersededBy ?? record?.supersededBy ?? "";
	const older = docs.filter(
		(d) => d.type === "decision" && d.supersededBy && decisionKey(d.supersededBy) === decisionKey(id),
	);
	const others = docs.filter(
		(d) =>
			decisionReferenceKey(d.id) &&
			d.decisionStatus !== "rejected" &&
			!d.archived &&
			decisionKey(d.id) !== decisionKey(id),
	);
	const save = async () => {
		if (busy || !title.trim() || stale) return;
		setBusy(true);
		setError("");
		try {
			const saved = await apiClient.saveDecision(
				{ ...edits, title: title.trim(), expectedRevision: record?.revision },
				creating ? undefined : id,
			);
			setRecord(saved);
			setEdits({});
			setEditing(false);
			if (creating) {
				leaving.current = true;
				navigate(decisionPath(saved.id), { replace: true });
			}
			await onRefresh();
		} catch (e) {
			if (hasConflictCode(e, "DOCUMENT_CHANGED")) setStale(true);
			else setError(t(e instanceof Error ? e.message : "Failed to save decision"));
		} finally {
			setBusy(false);
		}
	};
	const move = async (action: "archive" | "restore" | "delete") => {
		if (
			!record ||
			busy ||
			!window.confirm(
				t(
					action === "delete"
						? "Permanently delete this decision and remove its links from tasks and decisions?"
						: action === "restore"
							? "Restore this decision?"
							: "Archive this decision?",
				),
			)
		)
			return;
		setBusy(true);
		setError("");
		try {
			await apiClient.moveDecision(record, action);
			if (action === "delete") navigate("/archive?category=decisions", { replace: true });
			else setRetry((n) => n + 1);
			await onRefresh();
		} catch (e) {
			setError(t(e instanceof Error ? e.message : "Failed to save decision"));
		} finally {
			setBusy(false);
		}
	};
	const cancel = () => {
		if (creating) {
			navigate("/decisions");
			return;
		}
		if (mayLeave()) {
			setEditing(false);
			setEdits({});
			setStale(false);
			setError("");
		}
	};
	const extra = record && !legacy ? getAdditionalDecisionMarkdown(record.rawContent) : "";
	return (
		<div className="mx-auto max-w-7xl space-y-5 p-4 text-gray-900 sm:p-8 dark:text-gray-100">
			<header className="flex flex-wrap items-center gap-3">
				<Link className={link} to="/decisions">
					← {t("Decisions")}
				</Link>
				{record && (
					<>
						<span className="font-mono text-sm">{record.id}</span>
						<DecisionStatusBadge status={record.status} />
						<StoredDate dateFormat={dateFormat} value={record.updatedDate || record.date} compact />
						{record.archived && <span className="text-sm">{t("Archived")}</span>}
					</>
				)}
				<div className="ml-auto flex flex-wrap gap-2">
					{editing ? (
						<>
							<button disabled={busy} className={button} onClick={cancel}>
								{t("Cancel")}
							</button>
							<button className={primary} disabled={!title.trim() || busy || stale || !dirty} onClick={save}>
								{t("Save")}
							</button>
						</>
					) : (
						record && (
							<>
								<button className={button} aria-pressed={history} onClick={() => setHistory(!history)}>
									{t("Decision history")}
								</button>
								{legacy ? (
									!record.archived && (
										<Link className={button} to={"/documentation/" + record.id + "?legacy=edit&edit=true"}>
											{t("Edit")}
										</Link>
									)
								) : record.archived ? (
									<>
										<button className={button} disabled={busy} onClick={() => move("restore")}>
											{t("Restore")}
										</button>
										<button className={button + " text-red-600"} disabled={busy} onClick={() => move("delete")}>
											{t("Delete permanently")}
										</button>
									</>
								) : (
									<>
										<button disabled={busy} className={button} onClick={() => move("archive")}>
											{t("Archive")}
										</button>
										<button disabled={busy} className={primary} onClick={() => setEditing(true)}>
											{t("Edit")}
										</button>
									</>
								)}
							</>
						)
					)}
				</div>
			</header>
			{error && (
				<div role="alert" className="text-sm text-red-600">
					{error}{" "}
					<button className={link} onClick={() => setRetry((n) => n + 1)}>
						{t("Retry")}
					</button>
				</div>
			)}
			{stale && (
				<div role="alert" className="text-sm text-orange-600">
					{t("A newer decision is available.")}{" "}
					<button className={link} onClick={cancel}>
						{t("Refresh and discard edits")}
					</button>
				</div>
			)}
			{!creating && !record && !error && <LoadingSpinner />}
			{(creating || record) && (
				<div className={history && !editing ? "grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]" : ""}>
					<article className="min-w-0 space-y-6 rounded-xl border border-gray-200 bg-white p-5 sm:p-7 dark:border-gray-700 dark:bg-gray-800">
						{editing ? (
							<>
								<h2 className="text-xl font-semibold">{t(creating ? "New decision" : "Edit decision")}</h2>
								<label className="block text-sm font-medium">
									{t("Decision title")}
									<input
										className={input + " mt-2"}
										value={title}
										onChange={(e) => setEdits({ ...edits, title: e.target.value })}
									/>
								</label>
								<div className="flex flex-wrap gap-4">
									<label className="text-sm">
										{t("Decision status")}
										<select
											className={input + " mt-2"}
											value={status}
											onChange={(e) =>
												setEdits({
													...edits,
													status: e.target.value,
													...(!creating && e.target.value !== "superseded" && { supersededBy: "" }),
												})
											}
										>
											{DECISION_STATUSES.map((key) => (
												<option key={key} value={key}>
													{t(decisionStatusLabels[key])}
												</option>
											))}
										</select>
									</label>
									{!creating && status === "superseded" && (
										<label className="min-w-0 flex-1 text-sm">
											{t("Superseded by")}
											<select
												className={input + " mt-2"}
												value={replacement}
												onChange={(e) => setEdits({ ...edits, supersededBy: e.target.value })}
											>
												<option value="">{t("Select replacement decision")}</option>
												{others.map((d) => (
													<option key={d.id} value={d.id}>
														{d.id} · {d.title}
													</option>
												))}
											</select>
										</label>
									)}
								</div>
							</>
						) : (
							<>
								<h1 className="break-words text-2xl font-semibold">{title}</h1>
								{record?.sourceQuestion && (
									<Link className={link} to={"/tasks/" + encodeURIComponent(record.sourceQuestion.taskId)}>
										{record.sourceQuestion.taskId} · Q{record.sourceQuestion.index}
									</Link>
								)}
								{replacement && (
									<p>
										{t("Superseded by")}{" "}
										<Link className={link} to={decisionPath(replacement)}>
											{replacement} · {docs.find((d) => decisionKey(d.id) === decisionKey(replacement))?.title}
										</Link>
									</p>
								)}
								{older.map((d) => (
									<p key={d.id}>
										{t("Supersedes")}{" "}
										<Link className={link} to={decisionPath(d.id)}>
											{d.id} · {d.title}
										</Link>
									</p>
								))}
							</>
						)}
						{legacy ? (
							<MermaidMarkdown source={record.rawContent} />
						) : (
							keys.map((key) => {
								const value = edits[key] ?? record?.[key] ?? "";
								if (!editing && !value) return null;
								return (
									<section key={key} className="space-y-2">
										<h3 className="text-base font-semibold">{t(fields[key])}</h3>
										{editing ? (
											<textarea
												aria-label={t(fields[key])}
												className={input + " resize-y text-sm leading-relaxed"}
												rows={key === "decision" ? 6 : 4}
												value={value}
												onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
											/>
										) : (
											<MermaidMarkdown source={value} />
										)}
									</section>
								);
							})
						)}
						{extra && <MermaidMarkdown source={extra} />}
					</article>
					{!editing && history && record && (
						<History id={record.id} dataVersion={dataVersion + retry} close={() => setHistory(false)} />
					)}
				</div>
			)}
		</div>
	);
}

export function ArchivedDecisions() {
	const { t } = useTranslation();
	const [rows, setRows] = useState<Decision[]>();
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	useEffect(() => {
		let live = true;
		void apiClient
			.archivedDecisions()
			.then((result) => {
				if (live) setRows(result);
			})
			.catch((e) => {
				if (live) setError(t(e.message));
			});
		return () => {
			live = false;
		};
	}, []);
	if (error) return <p role="alert">{error}</p>;
	if (!rows) return <LoadingSpinner />;
	const visible = rows.filter((row) =>
		[row.title, row.id, row.rawContent].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
	);
	return (
		<div className="space-y-4 p-5 text-gray-900 dark:text-gray-100">
			<input
				className={input + " max-w-sm"}
				aria-label={t("Search decisions")}
				placeholder={t("Search decisions")}
				value={query}
				onChange={(e) => setQuery(e.target.value)}
			/>
			{visible.length === 0 && <p>{t("No matching decisions")}</p>}
			{visible.map((row) => (
				<Link
					key={row.id}
					className="flex items-center gap-3 rounded-lg border p-4 hover:border-blue-500 dark:border-gray-700"
					to={decisionPath(row.id)}
				>
					<span className="text-sm">{row.id}</span>
					<span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
					<DecisionStatusBadge status={row.status} />
				</Link>
			))}
		</div>
	);
}
