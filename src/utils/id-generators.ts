import { basename } from "node:path";
import { DEFAULT_DIRECTORIES } from "../constants/index.ts";
import type { Core } from "../index.ts";
import { decisionReferenceKey } from "./decision-id.ts";
import { documentReferenceKey } from "./document-id.ts";
import { extractIdFromFilename, generateNextId } from "./prefix-config.ts";

/**
 * The IDs that local record files occupy: the ID stored in each record's frontmatter and the ID
 * each file claims through its name. A file whose frontmatter could not be read
 * (`unreadableFiles`) still reserves the number in its name.
 */
function occupiedLocalIds(
	records: Array<{ id: string; path?: string }>,
	unreadableFiles: string[],
	prefix: string,
): string[] {
	const filePaths = [...records.map((record) => record.path ?? ""), ...unreadableFiles];
	const idsFromFileNames = filePaths
		.map((filePath) => extractIdFromFilename(basename(filePath), prefix))
		.filter((id): id is string => id !== null);
	return [...records.map((record) => record.id), ...idsFromFileNames];
}

/**
 * The folders a document file can be in, relative to the backlog directory. An archived document
 * keeps its ID, so both folders are read wherever document IDs are counted.
 */
const DOCUMENT_FOLDERS = [DEFAULT_DIRECTORIES.DOCS, DEFAULT_DIRECTORIES.ARCHIVE_DOCS] as const;

/**
 * Generate the next available document ID by checking all branches and local documents, in the
 * docs folder and in the archive.
 * @param core Core instance for filesystem and git operations
 * @returns Promise<string> Next available document ID (e.g., "doc-001")
 */
async function generateRecordId(core: Core, prefix: "doc" | "decision"): Promise<string> {
	const native = prefix === "decision";
	const config = await core.filesystem.loadConfig();
	// Load local documents
	const unreadableFiles: string[] = [];
	const docs = native
		? [
				...(await core.filesystem.listDecisions(false, unreadableFiles)),
				...(await core.filesystem.listDecisions(true, unreadableFiles)),
			]
		: [
				...(await core.filesystem.listDocuments(unreadableFiles)),
				...(await core.filesystem.listArchivedDocuments(unreadableFiles)),
			];
	const allIds: string[] = [];

	// Skip remote operations if disabled
	if (config?.remoteOperations === false) {
		if (process.env.DEBUG) {
			console.log("Remote operations disabled - generating ID from local documents only");
		}
	} else {
		// A failed fetch must not skip the branch scan below, which still sees the local branches.
		try {
			await core.gitOps.fetch();
		} catch (error) {
			if (process.env.DEBUG) {
				console.error("Could not fetch remote document IDs:", error);
			}
		}
	}

	try {
		const backlogDir = core.filesystem.backlogDirName;
		const branches = await core.gitOps.listAllBranches();

		// Load files from all branches in parallel
		const branchFilePromises = branches.map(async (branch) => {
			const files: string[] = [];
			for (const folder of native ? ["decisions", "archive/decisions"] : DOCUMENT_FOLDERS) {
				files.push(...(await core.gitOps.listFilesInTree(branch, `${backlogDir}/${folder}`)));
			}
			return files
				.map((file) => {
					const relative = file.startsWith(`${backlogDir}/`) ? file.slice(backlogDir.length + 1) : file;
					if (relative.split("/").some((part) => part.startsWith("."))) return null;
					const match = basename(file).match(native ? /decision-(\d+)/i : /doc-(\d+)/i);
					return match ? `${prefix}-${match[1]}` : null;
				})
				.filter((id): id is string => id !== null);
		});

		const branchResults = await Promise.all(branchFilePromises);
		for (const branchIds of branchResults) {
			allIds.push(...branchIds);
		}
	} catch (error) {
		// Not a Git repository, or Git failed: the local files below still count.
		if (process.env.DEBUG) {
			console.error("Could not read document IDs from branches:", error);
		}
	}

	allIds.push(...occupiedLocalIds(docs, unreadableFiles, prefix));
	// An archived or active decision may outlive its replacement. Never redirect
	// its historical link to a newly created document reusing the same number.
	for (const doc of docs) {
		const replacement =
			doc.supersededBy && (native ? decisionReferenceKey(doc.supersededBy) : documentReferenceKey(doc.supersededBy));
		if (replacement) allIds.push(replacement);
	}

	// An explicit doc-N reference can survive permanent deletion. Skip only
	// numbers still referenced, so a distant reference cannot jump the sequence.
	const referenced = new Set<string>();
	if (!native)
		for (const archived of [false, true]) {
			for (const record of await core.filesystem.listDecisions(archived)) {
				const key = record.legacyId && documentReferenceKey(record.legacyId);
				if (key) referenced.add(key);
			}
		}
	const groups = await Promise.all([
		core.filesystem.listTasks({ summary: true }),
		core.filesystem.listArchivedTasks({ summary: true }),
		core.filesystem.listHealthyDrafts(),
		core.filesystem.listHealthyDrafts({ archived: true }),
	]);
	for (const records of groups) {
		for (const record of records) {
			for (const ref of [...(record.references ?? []), ...(record.documentation ?? []), ...(record.decisions ?? [])]) {
				const key = native ? decisionReferenceKey(ref) : documentReferenceKey(ref);
				if (key) referenced.add(key);
			}
		}
	}
	let next = generateNextId(allIds, prefix, config?.zeroPaddedIds);
	while (referenced.has(next.toLowerCase().replace(/-0+(?=\d)/, "-")))
		next = generateNextId([next], prefix, config?.zeroPaddedIds);
	return next.toLowerCase();
}
export const generateNextDocId = (core: Core) => generateRecordId(core, "doc");
export const generateNextDecisionId = (core: Core) => generateRecordId(core, "decision");
