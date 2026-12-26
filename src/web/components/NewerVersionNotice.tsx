import { useTranslation } from "../contexts/LanguageContext";

type Props = {
  kind: "task" | "document";
  refreshing: boolean;
  onRefresh: () => void;
};

export default function NewerVersionNotice({ kind, refreshing, onRefresh }: Props) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-100">
      <span>{kind === "task" ? t("A newer version of this task is available.") : t("A newer version of this document is available.")}</span>
      <button type="button" onClick={onRefresh} disabled={refreshing}
        className="rounded-md border border-amber-400 px-3 py-2 font-medium hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50 dark:hover:bg-amber-900/50">
        {refreshing ? t("Refreshing…") : t("Refresh and discard edits")}
      </button>
    </div>
  );
}
