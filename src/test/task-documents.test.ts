import { afterEach, beforeEach, expect, it } from "bun:test";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
import { documentBacklinks } from "../core/document-backlinks.ts";
import { displayAttachments, loadTaskDetail } from "../core/task-detail.ts";
import { BacklogServer } from "../server/index.ts";
import { taskRow } from "../server/task-rows.ts";
import { documentResolver } from "../utils/task-documents.ts";
import { getTestCliPath } from "./test-cli.ts";
import { createUniqueTestDir, initializeFilesystemTestProject, legacyTaskWithDocs, safeCleanup } from "./test-utils.ts";

let dir: string;
let core: Core;
let server: BacklogServer | undefined;
const run = async (...args: string[]) => await $`bun ${getTestCliPath()} ${args}`.cwd(dir).quiet().nothrow();
beforeEach(async () => {
	dir = createUniqueTestDir("task-document-links");
	core = new Core(dir);
	await initializeFilesystemTestProject(core, "Attachments", ".backlog");
});
afterEach(async () => {
	await server?.stop();
	server = undefined;
	core.disposeContentStore();
	core.disposeSearchService();
	await safeCleanup(dir);
});

it("deduplicates doc IDs, internal paths and old decision refs, keeps unrelated files and URLs", async () => {
	const doc = await core.createDocumentFromInput({ title: "API Guide", type: "decision", path: "guides" });
	const path = `.backlog/docs/${doc.path}`;
	const url = `https://example.org/${path}#auth`;
	const { task } = await core.createTaskFromInput({
		title: "Consumer",
		documentation: ["#DOC-01", `./${path}`, path.replaceAll("/", "\\"), "./docs\\api.md", url],
		references: ["DOC-001", url, "https://example.org/issue/1"],
	});
	expect(task.documentation).toEqual(["doc-1", "docs/api.md", url]);
	expect(task.references).toEqual(["https://example.org/issue/1"]);
	expect(taskRow(task).rowSummary?.decisionReferences).toEqual(["doc-1"]);
	expect((await documentBacklinks(core, doc)).map((item) => item.id)).toEqual([task.id]);
	await core.updateDocumentFromInput({ id: doc.id, title: "Moved", path: "new" });
	const detail = await loadTaskDetail(core, task);
	expect(displayAttachments(detail).documentation[0]).toContain("doc-1 — Moved");
	expect((await core.archiveDocument(doc.id))?.listedAsDocumentationBy).toEqual([]);
	expect((await loadTaskDetail(core, task)).documentLinks?.[0]?.document?.archived).toBe(true);
	expect((await core.deleteDocument(doc.id))?.listedAsDocumentationBy).toEqual([task.id]);
	expect((await loadTaskDetail(core, task)).documentLinks?.[0]?.missing).toBe(true);
	expect((await core.createDocumentFromInput({ title: "Different" })).id).toBe("doc-2");
	const updated = await core.updateTaskFromInput(task.id, { removeDocumentation: ["#Doc-01"] });
	expect(updated.documentation).toEqual(["docs/api.md", url]);
});

it("reviews one legacy task without writing, rejects stale revisions and keeps unrelated edits intact", async () => {
	const doc = await core.createDocumentFromInput({ title: "API Guide", path: "guides" });
	const path = `.backlog/docs/${doc.path}`;
	const { task } = await legacyTaskWithDocs(core, {
		title: "Legacy",
		documentation: [`./${path}`, "#doc-01", "x.md"],
		references: ["doc-1", "src/code.ts"],
	});
	const read = async () => await core.filesystem.loadTask(task.id);
	const before = await read();
	const review = () => run("task", "normalize-docs", task.id, "--preview", "--json");
	const apply = (revision: string) => run("task", "normalize-docs", task.id, "--expected-impact", revision, "--json");
	const first = JSON.parse((await review()).text());
	expect(first.after).toEqual({ decisions: [], documentation: ["doc-1", "x.md"], references: ["src/code.ts"] });
	expect((await read())?.revision).toBe(before?.revision);
	await core.updateTaskFromInput(task.id, { description: "Keep this body" });
	expect((await read())?.documentation).toEqual(before?.documentation);
	expect((await apply(first.revision)).exitCode).not.toBe(0);
	expect((await read())?.references).toEqual(before?.references);
	const preview = JSON.parse((await review()).text());
	const write = await apply(preview.revision);
	expect(write.exitCode).toBe(0);
	expect(await read()).toMatchObject({ ...preview.after, description: "Keep this body" });
	expect(JSON.parse((await review()).text()).changed).toBe(false);
});

it("does not discard legacy documents when clearing issue references and removes them by ID", async () => {
	const { task } = await legacyTaskWithDocs(core, {
		title: "Separate fields",
		documentation: ["./docs/guide.md"],
		references: ["#DOC-01", "https://example.org/issue"],
	});
	const cleared = await core.updateTaskFromInput(task.id, { references: [] });
	expect(cleared.references).toEqual(["#DOC-01"]);
	expect(cleared.documentation).toEqual(["./docs/guide.md"]);
	const detached = await core.updateTaskFromInput(task.id, { removeDocumentation: ["doc-1"] });
	expect(detached.references).toEqual([]);
	expect(detached.documentation).toEqual(["./docs/guide.md"]);
});

it("keeps fragments, source-code paths and ambiguous identities without guessing a target", async () => {
	const doc = await core.createDocumentFromInput({ title: "C sharp", path: "guides" });
	const path = `.backlog/docs/${doc.path}`;
	const resolve = documentResolver([doc], ".backlog");
	expect(resolve(`${path}#top`)).toMatchObject({ key: "doc-1", fragment: "#top" });
	expect(resolve(`./.backlog/archive/docs/${doc.path}`).key).toBe("doc-1");
	expect(resolve(`src/${doc.path}`).key).toBeUndefined();
	const duplicates = documentResolver([doc, { ...doc, id: "DOC-01", path: "other.md" }], ".backlog");
	expect(duplicates(path)).toMatchObject({ ambiguous: true });
	expect(duplicates("doc-1")).toMatchObject({ ambiguous: true });
	expect(duplicates("doc-1").document).toBeUndefined();
	const { task } = await legacyTaskWithDocs(core, {
		title: "Draft",
		status: "Draft",
		documentation: [`${path}#top`, "notes.md"],
		references: ["#DOC-01"],
	});
	const preview = JSON.parse((await run("task", "normalize-docs", task.id, "--json")).text());
	expect(preview.after.documentation).toEqual(["doc-1#top", "notes.md", "doc-1"]);
	expect((await run("task", "normalize-docs", task.id, "--expected-impact", preview.revision)).exitCode).toBe(0);
	expect((await core.filesystem.loadDraft(task.id))?.documentation).toEqual(preview.after.documentation);
});

it("handles HTTP create, edit and read with archived status, direct links and revision protection", async () => {
	const doc = await core.createDocumentFromInput({ title: "Use UTC", type: "decision", decisionStatus: "accepted" });
	server = new BacklogServer(dir);
	await server.start(0, false);
	const base = `http://127.0.0.1:${server.getPort()}`;
	const send = async (method: string, path: string, body: object) =>
		fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
	const response = await send("POST", "/api/tasks", {
		title: "Consumer",
		documentation: ["#DOC-01", "doc-1"],
		references: ["doc-1"],
	});
	expect(response.status).toBe(201);
	const created = await response.json();
	expect(created.documentation).toEqual(["doc-1"]);
	expect(created.references ?? []).toEqual([]);
	const path = `/api/tasks/${created.id}`;
	const get = async () => await (await fetch(base + path)).json();
	const detail = await get();
	expect(detail.documentLinks[0]).toMatchObject({
		key: "doc-1",
		document: { title: "Use UTC", decisionStatus: "accepted" },
	});
	expect((await fetch(`${base}/documentation/doc-1`)).status).toBe(200);
	await core.archiveDocument(doc.id);
	expect((await get()).documentLinks[0].document.archived).toBe(true);
	expect((await send("PUT", path, { documentation: [null] })).status).toBe(400);
	expect((await send("PUT", path, { documentation: [], expectedRevision: detail.revision })).status).toBe(200);
	expect((await send("PUT", path, { documentation: ["doc-1"], expectedRevision: detail.revision })).status).toBe(409);
	expect((await get()).documentation ?? []).toEqual([]);
});
