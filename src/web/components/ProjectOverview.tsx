import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { OverviewItem, ProjectOverviewData } from "../../core/overview";
import { useTranslation } from "../contexts/LanguageContext";
import { apiClient } from "../lib/api";
import LoadingSpinner from "./LoadingSpinner";
import StoredDate from "./StoredDate";

interface Props {
	dataVersion: number;
	isLoading: boolean;
	dateFormat?: string;
	onNewTask: () => void;
	onOpen: (id: string, isDraft?: boolean) => void;
}

const panel = "min-w-0 rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800";
const button =
	"flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-gray-50 focus-visible:outline-blue-500 dark:hover:bg-gray-700/60";
const muted = "shrink-0 text-xs text-gray-500 dark:text-gray-400";
const link = "text-sm font-medium text-blue-600 hover:underline dark:text-blue-400";

function Group({
	title,
	count,
	children,
	action,
	limit = 5,
}: {
	title: string;
	count: number;
	children: ReactNode[];
	action?: ReactNode;
	limit?: number;
}) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	return (
		<section className={panel + " p-4"} aria-label={title}>
			<div className="mb-2 flex items-center justify-between gap-3 px-2">
				<h3 className="font-semibold">
					{title}{" "}
					<span className="ml-1 text-sm font-normal tabular-nums text-gray-500 dark:text-gray-400">{count}</span>
				</h3>
				{action}
			</div>
			{count ? (
				expanded ? (
					children
				) : (
					children.slice(0, limit)
				)
			) : (
				<div className="px-2 py-3 text-sm text-gray-500 dark:text-gray-400">{t("None")}</div>
			)}
			{count > limit && (
				<button
					type="button"
					aria-expanded={expanded}
					className={link + " mt-2 px-2"}
					onClick={() => setExpanded(!expanded)}
				>
					{expanded ? t("Show less") : t("Show all ({count})", { count })}
				</button>
			)}
		</section>
	);
}

export default function ProjectOverview({ dataVersion, isLoading, dateFormat, onOpen, onNewTask }: Props) {
	const { t } = useTranslation();
	const [data, setData] = useState<ProjectOverviewData>();
	const [failed, setFailed] = useState(false);
	const [retry, setRetry] = useState(0);
	useEffect(() => {
		if (isLoading) return;
		let active = true;
		setFailed(false);
		apiClient.fetchOverview().then(
			(next) => {
				if (active) setData(next);
			},
			() => {
				if (active) setFailed(true);
			},
		);
		return () => {
			active = false;
		};
	}, [dataVersion, isLoading, retry]);
	if (!data && !failed) return <LoadingSpinner className="h-full" />;
	const taskRows = (items: OverviewItem[], draft = false, showDate = false) =>
		items.map((item) => (
			<button type="button" className={button} key={item.id} onClick={() => onOpen(item.id, draft)}>
				<span className={muted + " font-mono"}>{item.id}</span>
				<span className="min-w-0 flex-1 truncate" title={item.title}>
					{item.title}
				</span>
				{item.missingDependencies?.length ? (
					<span className={muted}>
						{t("Unresolved dependencies")} · {item.missingDependencies.join(", ")}
					</span>
				) : showDate && !draft && !item.completedAt ? (
					<span className={muted}>{t("Completion date unknown")}</span>
				) : showDate ? (
					<StoredDate
						className={muted}
						value={draft ? item.createdDate : item.completedAt || ""}
						dateFormat={dateFormat}
						compact
					/>
				) : (
					<span className={muted}>{item.status}</span>
				)}
			</button>
		));
	const percent = data?.total ? Math.round((data.done / data.total) * 100) : 0;
	return (
		<div className="mx-auto max-w-7xl space-y-5 p-4 text-gray-900 md:p-8 dark:text-gray-100">
			<header className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-wrap items-center gap-3">
					<h2 className="text-2xl font-bold tracking-tight">{t("Project overview")}</h2>
					{data?.branch && (
						<span
							title={data.branch}
							className={muted + " max-w-52 truncate rounded-md bg-gray-100 px-2 py-1 font-mono dark:bg-gray-800"}
						>
							{data.branch}
						</span>
					)}
				</div>
				<button
					type="button"
					onClick={onNewTask}
					className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
				>
					+ {t("New Task")}
				</button>
			</header>
			{failed && (
				<div role="alert" className="flex gap-4 text-sm text-red-600 dark:text-red-400">
					{t("Failed to load project overview")}
					<button type="button" className={link} onClick={() => setRetry((n) => n + 1)}>
						{t("Retry")}
					</button>
				</div>
			)}
			{data && (
				<>
					<section className={panel + " p-6"}>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<h3 className="font-semibold">{t("Board progress")}</h3>
							<Link className={link} to="/board">
								{t("Kanban Board")} →
							</Link>
						</div>
						<div className="mt-3 flex items-baseline gap-3">
							<strong className="text-3xl font-semibold tabular-nums">{percent}%</strong>
							<span className="text-sm text-gray-500 dark:text-gray-400">
								{t("{done} of {total} completed", { done: data.done, total: data.total })}
							</span>
						</div>
						<div
							role="progressbar"
							aria-label={t("Board progress")}
							aria-valuenow={percent}
							className="my-4 h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-700"
						>
							<div className="h-full rounded-full bg-emerald-500" style={{ width: `${percent}%` }} />
						</div>
						<div className="flex flex-wrap gap-x-6 gap-y-2">
							{data.statuses.map(({ status, count }) => (
								<Link
									to={`/tasks?status=${encodeURIComponent(status)}`}
									key={status}
									className="flex items-center gap-2 text-sm text-gray-600 hover:text-blue-600 dark:text-gray-300 dark:hover:text-blue-400"
								>
									{status} <strong className="tabular-nums text-gray-900 dark:text-gray-100">{count}</strong>
								</Link>
							))}
						</div>
					</section>
					{data.waiting && (
						<section className={panel + " p-4"}>
							<h3 className="font-semibold px-2">
								{t("Waiting for review")} · {data.waiting.total}
							</h3>
							<div className="flex flex-wrap gap-x-4 text-sm px-2 pt-2">
								<span>
									{t("Needs feedback")} {data.waiting.questions}
								</span>
								<span>
									{t("Proposed decisions")} {data.waiting.proposals}
								</span>
								<span>
									{t("Drafts")} {data.waiting.drafts}
								</span>
							</div>
						</section>
					)}
					{!!data.unblockers?.length && (
						<Group title={t("Unblock next")} count={data.unblockerCount}>
							{data.unblockers.map((item) => (
								<button className={button} key={item.id} type="button" onClick={() => onOpen(item.id)}>
									<span className="truncate flex-1">
										{item.id} · {item.title}
									</span>
									<span className={muted}>
										{item.blocked ? t("Blocked") : item.status}
										{item.needsFeedback ? " · " + t("Needs feedback") : ""}
									</span>
									<strong>{t("Unlocks {n}", { n: String(item.count) })}</strong>
								</button>
							))}
						</Group>
					)}
					{!!data.questions.length && (
						<Group
							title={t("Needs feedback")}
							count={data.questions.length}
							action={
								<Link className={link} to="/tasks?needsFeedback=true">
									{t("View tasks")} →
								</Link>
							}
						>
							{data.questions.map((q) => (
								<button key={q.id} type="button" className={button} onClick={() => onOpen(q.id)}>
									<span className="shrink-0 rounded bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
										Q{q.index}
									</span>
									<span className="min-w-0 flex-1">
										<span className="block truncate font-medium">{q.body}</span>
										<span className={muted + " block truncate"}>
											{q.id} · {q.title}
										</span>
									</span>
									{q.more > 0 && <span className={muted}>+{q.more}</span>}
								</button>
							))}
						</Group>
					)}
					<div className="grid items-start gap-5 xl:grid-cols-2">
						<Group title={t("In progress")} count={data.inProgress.length}>
							{taskRows(data.inProgress)}
						</Group>
						<Group title={t("Up next")} count={data.upNext.length} limit={3}>
							{taskRows(data.upNext)}
						</Group>
						<Group title={t("Blocked tasks")} count={data.blocked.length}>
							{taskRows(data.blocked)}
						</Group>
						<Group
							title={t("Proposed decisions")}
							count={data.proposed.length}
							action={
								<Link className={link} to="/decisions?status=proposed">
									{t("Decisions")} →
								</Link>
							}
						>
							{data.proposed.map((doc) => (
								<Link
									key={doc.id}
									className={button}
									to={`/documentation/${encodeURIComponent(doc.id.replace(/^doc-/i, ""))}`}
								>
									<span className={muted + " font-mono"}>{doc.id}</span>
									<span className="truncate">{doc.title}</span>
								</Link>
							))}
						</Group>
						<Group title={t("Recently completed")} count={data.recentlyCompleted.length}>
							{taskRows(data.recentlyCompleted, false, true)}
						</Group>
						<details className={panel + " p-5"}>
							<summary className="cursor-pointer font-semibold">
								{t("Drafts")} <span className={muted}>{data.drafts.length}</span>
							</summary>
							{taskRows(data.drafts, true, true)}
							<Link to="/drafts" className={link + " mt-3 block"}>
								{t("Drafts")} →
							</Link>
						</details>
					</div>
				</>
			)}
		</div>
	);
}
