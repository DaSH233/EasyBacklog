import NewerVersionNotice from "./NewerVersionNotice";
import { useUnsavedChangesWarning } from "../hooks/useUnsavedChangesWarning";
import ReferencedBy from "./ReferencedBy";
import { readContentViewMode, rememberContentViewMode } from "../utils/content-view-mode";
import { useTranslation } from "../contexts/LanguageContext";
import {useState, useEffect, memo, useRef, useLayoutEffect} from 'react';
import {Link, useBlocker, useParams, useNavigate, useSearchParams} from 'react-router-dom';
import {apiClient, hasConflictCode, isAmbiguousIdConflict} from '../lib/api';
import MDEditor from './LocalizedMarkdownEditor';
import MermaidMarkdown from './MermaidMarkdown';
import { DECISION_STATUSES, DOCUMENT_TYPE_VALUES, type DecisionStatus, type Document, type DocumentType } from '../../types';
import { documentTemplate } from '../../utils/document-template';
import { documentTypeLabels } from '../lib/docs-tree';
import { DecisionStatusBadge, decisionStatusLabels } from './DecisionStatusBadge';
import AmbiguousIdNotice from './AmbiguousIdNotice';
import ErrorBoundary from '../components/ErrorBoundary';
import {SuccessToast} from './SuccessToast';
import { useTheme } from '../contexts/ThemeContext';
import { sanitizeUrlTitle } from '../utils/urlHelpers';
import StoredDate from './StoredDate';
import { documentIdKey } from '../../utils/document-id';
import { ArchiveButton, ArchivedLabel, ArchiveRefusal, useRecordArchive } from './RecordArchive';

// Custom MDEditor wrapper for proper height handling
const MarkdownEditor = memo(function MarkdownEditor({
	value,
	onChange,
	isEditing
}: {
    value: string;
    onChange?: (val: string | undefined) => void;
    isEditing: boolean;
    isReadonly?: boolean;
}) {
    const { theme } = useTheme();
    const { t } = useTranslation();
    if (!isEditing) {
        // Preview mode - just show the rendered markdown without editor UI
        return (
            <div
                className="prose prose-sm !max-w-none w-full p-6 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden"
                data-color-mode={theme}>
                <MermaidMarkdown source={value} />
            </div>
        );
    }

    // Edit mode - show full editor that fills the available space
    return (
        <div className="h-full w-full flex flex-col">
            <div className="flex-1 border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-white dark:bg-gray-800">
                <MDEditor
                    value={value}
                    onChange={onChange}
                    preview="edit"
                    height="clamp(320px, 65dvh, 900px)"
                    hideToolbar={false}
                    data-color-mode={theme}
                    textareaProps={{
                        placeholder: t('Write your documentation here...'),
                        style: {
                            fontSize: '14px',
                            resize: 'none'
                        }
                    }}
                />
            </div>
        </div>
    );
});

const getDocumentDirectory = (path?: string): string => {
    if (!path) return '';
    return path.split(/[\\/]+/).slice(0, -1).join('/');
};

interface DocumentationDetailProps {
    docs: Document[];
    onRefreshData: () => Promise<void>;
    dateFormat?: string;
}

export default function DocumentationDetail({docs, onRefreshData, dateFormat}: DocumentationDetailProps) {
    const { t } = useTranslation();
    const {id, title} = useParams<{ id: string; title: string }>();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const [document, setDocument] = useState<Document | null>(null);
    // Only an untouched template follows type and language changes. An explicit empty body is valid.
    const [body, setContent] = useState<string | undefined>();
    const [docTitle, setDocTitle] = useState<string>('');
    const [docPath, setDocPath] = useState<string>('');
    const [selectedType, setSelectedType] = useState<DocumentType>();
    const [selectedReplacement, setSelectedReplacement] = useState<string>();
    const [selectedStatus, setSelectedStatus] = useState<DecisionStatus>();
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [editRequested, setEditRequested] = useState(false);
    const [error, setError] = useState<Error | null>(null);
    const [saveError, setSaveError] = useState<Error | null>(null);
    const isNewDocument = id === 'new';
    const [stale, setStale] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const session = useRef(0);
    useLayoutEffect(() => () => { session.current += 1; }, [id]);
    const [savedDocument, setSavedDocument] = useState<Pick<Document, "id" | "title">>();
    useEffect(() => {
        if (!savedDocument) return;
        const timer = window.setTimeout(() => setSavedDocument(undefined), 4000);
        return () => window.clearTimeout(timer);
    }, [savedDocument]);
    // An archived document is read-only: it shows the Archived label and neither Edit nor Archive.
    const routeIdentity = id && id !== 'new' ? documentIdKey(id) : null;
    const currentDocument = document && routeIdentity && documentIdKey(document.id) === routeIdentity ? document : null;
    const originalContent = currentDocument?.rawContent ?? '';
    const originalDocTitle = currentDocument?.title ?? '';
    const originalDocPath = getDocumentDirectory(currentDocument?.path);
    const isArchived = currentDocument?.archived === true;
    const newDecision = isNewDocument && searchParams.get("type") === "decision";
    const docType = selectedType ?? currentDocument?.type ?? (newDecision ? 'decision' : 'other');
    const content = body ?? documentTemplate(docType, t);
    const decisionStatus = docType === 'decision' ? selectedStatus ?? currentDocument?.decisionStatus ?? 'proposed' : undefined;
    const replacement = decisionStatus === 'superseded' ? selectedReplacement ?? currentDocument?.supersededBy ?? '' : '';
    const replacementChanged = replacement !== (currentDocument?.supersededBy ?? '');
    const decisions = docs.filter(d => d.type === 'decision' && documentIdKey(d.id) && !d.archived && documentIdKey(d.id) !== routeIdentity);
    const target = replacement && decisions.find(d => documentIdKey(d.id) === documentIdKey(replacement));
    const replaced = decisionStatus && routeIdentity ? decisions.filter(d => d.supersededBy && documentIdKey(d.supersededBy) === routeIdentity) : [];
    const statusChanged = decisionStatus !== currentDocument?.decisionStatus;
    const hasChanges = isNewDocument ? Boolean(docTitle.trim()) :
        content !== originalContent || docTitle !== originalDocTitle || docPath !== originalDocPath ||
        docType !== (currentDocument?.type ?? 'other') || statusChanged || replacementChanged;
    const changeType = (type: DocumentType) => {
        setSelectedType(type);
        if (!content.trim()) setContent(undefined);
    };
    // The editor opens on request (the Edit button, `?edit=true` in the URL, the new page), but never
    // for an archived document: the request can come before or after the record has loaded.
    const isEditing = editRequested && !isArchived && (isNewDocument || !!currentDocument);
    const dirty = isEditing && (isNewDocument
        ? !!(docTitle || docPath || body !== undefined || docType !== (newDecision ? 'decision' : 'other') || selectedStatus || replacement)
        : hasChanges);
    const busy = isSaving || refreshing;
    const canSave = hasChanges && !busy && !stale;
    const mayLeave = () => !dirty || window.confirm(t("Discard unsaved changes?"));
    const leavingAfterSave = useRef(false);
    useUnsavedChangesWarning(dirty);
    useBlocker(({currentLocation, nextLocation}) =>
        !leavingAfterSave.current && currentLocation.pathname !== nextLocation.pathname && !mayLeave()
    );
    const {archive, isArchiving, archiveError, dismissArchiveError} = useRecordArchive(
        'document',
        currentDocument && !isLoading && !isNewDocument ? {id: currentDocument.id, title: currentDocument.title} : null,
        routeIdentity,
        onRefreshData,
    );

    const applyDocument = (record: Document) => {
        setDocument(record);
        setContent(record.rawContent ?? '');
        setDocTitle(record.title);
        setDocPath(getDocumentDirectory(record.path));
        setSelectedType(undefined);
        setSelectedStatus(undefined);
        setSelectedReplacement(undefined);
        setStale(false);
        setSaveError(null);
        setError(null);
    };

    const listed = routeIdentity ? docs.find(d => documentIdKey(d.id) === routeIdentity) : undefined;
    useEffect(() => {
        if (!currentDocument) {
            setIsSaving(false);
            setRefreshing(false);
            setStale(false);
            setSelectedType(undefined);
            setSelectedStatus(undefined);
            setSelectedReplacement(undefined);
            setSaveError(null);
            setError(null);
            setDocument(null);
            setDocTitle('');
            setDocPath('');
            leavingAfterSave.current = false;
        }
        if (newDecision) {
            navigate("/decisions/new", { replace: true });
            return;
        }
        if (isNewDocument) {
            setEditRequested(true);
            setIsLoading(false);
            setContent(undefined);
            return;
        }
        if (!routeIdentity) return;
        // A sidebar refresh must never replace the editor's revision or its working copy.
        if (isEditing && currentDocument) {
            if (!busy && listed?.revision && currentDocument.revision && listed.revision !== currentDocument.revision) {
                setStale(true);
            }
            return;
        }
        if (!currentDocument) setEditRequested(readContentViewMode("document", routeIdentity) === "edit");
        let cancelled = false;
        setIsLoading(true);
        void apiClient.fetchDoc(routeIdentity).then(record => {
            if (cancelled) return;
            if (record.type === "decision" && !(searchParams.get("legacy") === "edit" && /^doc-/i.test(record.id))) {
                navigate("/decisions/" + encodeURIComponent(record.id) + window.location.search + window.location.hash, { replace: true });
                return;
            }
            applyDocument(record);
        }).catch(err => {
            if (cancelled) return;
            setError(err instanceof Error ? err : new Error("Failed to load document"));
        }).finally(() => {
            if (!cancelled) setIsLoading(false);
        });
        return () => { cancelled = true; };
    }, [id, routeIdentity, listed?.revision, listed?.path, !!listed]);

    // Check for edit query parameter to start in edit mode
    useEffect(() => {
        if (searchParams.get('edit') === 'true') {
            leavingAfterSave.current = false;
            setEditRequested(rememberContentViewMode("document", routeIdentity ?? undefined, "edit") === "edit");
            // Remove the edit parameter from URL
            setSearchParams(params => {
                params.delete('edit');
                return params;
            }, {replace: true});
        }
    }, [searchParams, setSearchParams]);

    const refreshDocument = async (preview = false) => {
        if (!routeIdentity || busy) return;
        const request = session.current;
        setRefreshing(true);
        try {
            const latest = await apiClient.fetchDoc(routeIdentity);
            if (session.current !== request) return;
            applyDocument(latest);
            if (preview) {
                rememberContentViewMode("document", routeIdentity, "preview");
                setEditRequested(false);
            }
        } catch (err) {
            if (session.current === request) setSaveError(err instanceof Error ? err : new Error("Failed to load document"));
        } finally {
            if (session.current === request) setRefreshing(false);
        }
    };

    const handleSave = async () => {
        if (!canSave || !id || (!isNewDocument && !currentDocument)) return;
        if (!docTitle.trim()) {
            setSaveError(new Error('Document title is required'));
            return;
        }
        if (currentDocument && originalContent.trim() && !content.trim() && !window.confirm(t("Clear the document body?"))) return;
        const request = session.current;
        setIsSaving(true);
        setSaveError(null);
        try {
            const normalizedTitle = docTitle.trim();
            const normalizedPath = docPath.trim();
            const saved = !currentDocument
                ? await apiClient.createDoc({ title: normalizedTitle, content, path: normalizedPath, type: docType, decisionStatus, supersededBy: replacement || undefined })
                : await apiClient.updateDoc({
                    id: currentDocument.id,
                    expectedRevision: currentDocument.revision,
                    content: (statusChanged || replacementChanged) && decisionStatus && content === originalContent ? undefined : content,
                    title: normalizedTitle !== originalDocTitle ? normalizedTitle : undefined,
                    path: normalizedPath !== originalDocPath ? normalizedPath : undefined,
                    type: docType !== currentDocument?.type ? docType : undefined,
                    decisionStatus: statusChanged ? decisionStatus : undefined,
                    supersededBy: decisionStatus === "superseded" && replacementChanged ? replacement : undefined,
                });
            if (session.current !== request) return;
            applyDocument(saved);
            leavingAfterSave.current = true;
            setEditRequested(false);
            rememberContentViewMode("document", saved.id, "preview");
            setSavedDocument({ id: saved.id, title: saved.title });
            const documentId = saved.id.replace('doc-', '');
            navigate(saved.type === "decision" ? `/decisions/${saved.id}` : `/documentation/${documentId}/${sanitizeUrlTitle(saved.title)}`);
            void onRefreshData().catch(err => console.error("Failed to refresh the document list", err));
        } catch (err) {
            if (session.current !== request) return;
            if (hasConflictCode(err, "DOCUMENT_CHANGED")) setStale(true);
            else setSaveError(err instanceof Error ? err : new Error('Failed to save document'));
        } finally {
            if (session.current === request) setIsSaving(false);
        }
    };

    const handleEdit = () => {
        leavingAfterSave.current = false;
        rememberContentViewMode("document", routeIdentity ?? undefined, "edit");
        setEditRequested(true);
    };

    const handleCancelEdit = () => {
        if (isNewDocument) {
            navigate(newDecision ? '/decisions' : '/documentation');
        } else if (currentDocument && mayLeave()) {
            if (stale) return void refreshDocument(true);
            applyDocument(currentDocument);
            rememberContentViewMode("document", routeIdentity ?? undefined, "preview");
            setEditRequested(false);
        }
    };

    if (!id || (id !== 'new' && !routeIdentity)) {
        return (
            <div className="flex-1 flex items-center justify-center p-8">
                <div className="text-center">
                    <svg className="mx-auto h-12 w-12 text-gray-400" fill="none" stroke="currentColor"
                         viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
                    </svg>
                    <h3 className="mt-2 text-sm font-medium text-gray-900">{t("No document selected")}</h3>
                    <p className="mt-1 text-sm text-gray-500">{t("Select a document from the sidebar to view its content.")}</p>
                </div>
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="flex-1 flex items-center justify-center">
                <div className="text-gray-500">{t("Loading...")}</div>
            </div>
        );
    }

    if (isAmbiguousIdConflict(error)) {
        return <AmbiguousIdNotice message={t(error.message)} />;
    }

    if (error) return <div role="alert" className="p-8">{t(error.message)}</div>;

    return (
        <ErrorBoundary>
            <div inert={busy} className="min-w-0 min-h-full bg-white dark:bg-gray-900 flex flex-col transition-colors duration-200">
                {/* Header Section - Confluence/Linear Style */}
                <div className="bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 transition-colors duration-200">
                    <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-8 py-6">
                        {/* The header and its metadata row wrap, so on a narrow window the buttons stay on the page. */}
                        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 mb-6">
                            <div className="flex-1 min-w-0">
                                {isEditing ? (
                                    <div className="space-y-3 mb-2">
                                        <input
                                            type="text"
                                            value={docTitle}
                                            onChange={(e) => setDocTitle(e.target.value)}
                                            className="text-3xl font-bold text-gray-900 dark:text-gray-100 w-full bg-transparent border border-gray-300 dark:border-gray-600 rounded px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 focus:border-transparent transition-colors duration-200"
                                            placeholder={t("Document title")}
                                        />
                                        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                                            <select aria-label={t("Document type")} value={docType}
                                                onChange={(event) => changeType(event.target.value as DocumentType)}
                                                className="rounded border border-gray-300 bg-white px-2 py-1.5 dark:border-gray-600 dark:bg-gray-800">
                                                {DOCUMENT_TYPE_VALUES.filter(type => type !== "decision" || currentDocument?.type === "decision").map(type => <option key={type} value={type}>{t(documentTypeLabels[type])}</option>)}
                                            </select>
                                            {decisionStatus && (
                                                <select aria-label={t("Decision status")} value={decisionStatus}
                                                    onChange={(event) => setSelectedStatus(event.target.value as DecisionStatus)}
                                                    className="rounded border border-gray-300 bg-white px-2 py-1.5 dark:border-gray-600 dark:bg-gray-800">
                                                    {DECISION_STATUSES.map(status => <option key={status} value={status}>{t(decisionStatusLabels[status])}</option>)}
                                                </select>
                                            )}
                                            {decisionStatus === "superseded" && (
                                                <label className="flex min-w-0 items-center gap-2">
                                                    {t("Superseded by")}
                                                    <select aria-label={t("Superseded by")} value={replacement}
                                                        onChange={event => setSelectedReplacement(event.target.value)}
                                                        className="min-w-0 max-w-xs rounded border border-gray-300 bg-white px-2 py-1.5 dark:border-gray-600 dark:bg-gray-800">
                                                        <option value="">{t("No replacement selected")}</option>
                                                        {replacement && !target && <option value={replacement}>{replacement}</option>}
                                                        {decisions.map(d => <option key={d.id} value={d.id}>{d.id} · {d.title}</option>)}
                                                    </select>
                                                </label>
                                            )}
                                            <input
                                                type="text"
                                                aria-label={t("Document folder")}
                                                value={docPath}
                                                onChange={(e) => setDocPath(e.target.value)}
                                                className="min-w-0 flex-1 basis-40 max-w-md bg-transparent border border-gray-300 dark:border-gray-600 rounded px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                                placeholder={t("Document folder")}
                                            />
                                        </div>
                                    </div>
                                ) : (
                                    <h1 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-2 transition-colors duration-200">
                                        {docTitle || document?.title || (title ? decodeURIComponent(title) : t("Document {0}", { "0": id }))}
                                    </h1>
                                )}
                                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-500 dark:text-gray-400 transition-colors duration-200">
                                    {isArchived && <ArchivedLabel />}
                                    <div className="flex items-center space-x-2">
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                  d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a.997.997 0 01-1.414 0l-7-7A1.997 1.997 0 013 12V7a4 4 0 014-4z"/>
                                        </svg>
                                        <span>ID: {document?.id || `doc-${id}`}</span>
                                    </div>
                                    <div className="flex items-center space-x-2">
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                  d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/>
                                        </svg>
                                        <span>{t(docType === 'decision' ? "Decision record" : "Documentation")}</span>
                                        {!isEditing && decisionStatus && <DecisionStatusBadge status={decisionStatus} />}
                                        {!isEditing && decisionStatus && currentDocument && (
                                            <Link className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                                                to={`/decisions?history=${encodeURIComponent(currentDocument.id)}`}>{t("Decision history")}</Link>
                                        )}
                                        {!isEditing && currentDocument?.sourceQuestion && (
                                            <span>{t("Source question")} · {currentDocument.sourceQuestion.taskId} Q{currentDocument.sourceQuestion.index}</span>
                                        )}
                                    </div>
                                    {!isEditing && replacement && (
                                        <span>{t("Superseded by")} <Link className="text-blue-600 hover:underline dark:text-blue-400" to={`/documentation/${encodeURIComponent(replacement.replace(/^doc-/i, ''))}`}>{replacement}{target && ` · ${target.title}`}</Link></span>
                                    )}
                                    {!isEditing && replaced.map(d => (
                                        <span key={d.id}>{t("Supersedes")} <Link className="text-blue-600 hover:underline dark:text-blue-400" to={`/documentation/${encodeURIComponent(d.id.replace(/^doc-/i, ''))}`}>{d.id} · {d.title}</Link></span>
                                    ))}
                                    {document?.path && (
                                        <div className="flex items-center space-x-2">
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                      d="M3 7h5l2 2h11v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/>
                                            </svg>
                                            <span>{document.path}</span>
                                        </div>
                                    )}
                                    {document?.createdDate && (
                                        <div className="flex items-center space-x-2">
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor"
                                                 viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                      d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/>
                                            </svg>
                                            <span>{t("Created:")}{" "}<StoredDate value={document.createdDate} dateFormat={dateFormat} /></span>
                                        </div>
                                    )}
                                </div>
                            </div>
                            <div className="flex items-center flex-wrap gap-3">
                                {isArchived ? null : !isEditing ? (
                                    <>
                                    <button
                                        onClick={handleEdit}
                                        className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-400 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors duration-200"
                                    >
                                        <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor"
                                             viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                  d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/>
                                        </svg>{t("Edit")}</button>
                                    {currentDocument && !isNewDocument && (
                                        <ArchiveButton onClick={archive} disabled={isArchiving} />
                                    )}
                                    </>
                                ) : (
                                    <div className="flex items-center space-x-2">
	                                        <button
	                                            onClick={handleCancelEdit}
	                                            className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-500 dark:focus:ring-gray-400 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors duration-200"
	                                        >{t("Cancel")}</button>
                                        <button
                                            onClick={handleSave}
                                            disabled={!canSave}
	                                            className={`inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium focus:outline-none focus:ring-2 focus:ring-offset-2 dark:focus:ring-offset-gray-900 transition-colors duration-200 ${
	                                                canSave
	                                                    ? 'bg-blue-600 dark:bg-blue-600 text-white hover:bg-blue-700 dark:hover:bg-blue-700 focus:ring-blue-500 dark:focus:ring-blue-400'
	                                                    : 'bg-gray-300 dark:bg-gray-700 text-gray-500 dark:text-gray-400'
	                                            }`}
	                                        >
                                            <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor"
                                                 viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                                      d="M5 13l4 4L19 7"/>
                                            </svg>
                                            {isSaving ? t("Saving...") : t("Save")}
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                    {stale && isEditing && (
                        <NewerVersionNotice kind="document" refreshing={refreshing} onRefresh={() => void refreshDocument()} />
                    )}
                    {archiveError && <ArchiveRefusal message={archiveError} onDismiss={dismissArchiveError} />}
                </div>

                {/* Content Section */}
                <div className="flex-1 bg-gray-50 dark:bg-gray-800 transition-colors duration-200 flex flex-col">
                    <div className="w-full max-w-[1440px] mx-auto flex-1 p-4 sm:p-8 flex flex-col min-h-0 min-w-0">
                        <MarkdownEditor
                            value={content}
                            onChange={(val) => setContent(val || '')}
                            isEditing={isEditing}
                        />
{currentDocument && !isEditing && routeIdentity && <ReferencedBy recordKey={routeIdentity} />}
                    </div>
                </div>

                {/* Save Error Alert */}
                {saveError && (
                    <div className="border-t border-red-200 bg-red-50 px-8 py-3">
                        <div className="flex items-center flex-wrap gap-3">
                            <svg className="w-5 h-5 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.464 0L4.35 16.5c-.77.833.192 2.5 1.732 2.5z"/>
                            </svg>
                            <span className="text-sm text-red-700">{t("Failed to save:")} {t(saveError.message)}</span>
                            <button
                                onClick={() => setSaveError(null)}
                                className="ml-auto text-red-700 hover:text-red-900"
                            >
                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                          d="M6 18L18 6M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {/* Save Success Toast */}
            {savedDocument && documentIdKey(savedDocument.id) === routeIdentity && (
                <SuccessToast
                    message={t("Document \"{0}\" saved successfully!", { "0": savedDocument.title })}
                    onDismiss={() => setSavedDocument(undefined)}
                    icon={
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                  d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>
                        </svg>
                    }
                />
            )}
        </ErrorBoundary>
    );
}
