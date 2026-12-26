import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
import { changeDecision, decisionHistory } from "../core/decisions.ts";
import { loadTaskDetail } from "../core/task-detail.ts";
import { BacklogServer } from "../server/index.ts";
import { getTestCliPath } from "./test-cli.ts";
import { createUniqueTestDir, initializeFilesystemTestProject, safeCleanup } from "./test-utils.ts";

describe("decision documents and legacy storage", () => {
	let directory: string;
	let core: Core;
	let server: BacklogServer | undefined;

	beforeEach(async () => {
		directory = createUniqueTestDir("decision-removal");
		core = new Core(directory);
		await initializeFilesystemTestProject(core, "Documents only");
	});

	afterEach(async () => {
		await server?.stop();
		server = undefined;
		core.disposeSearchService();
		core.disposeContentStore();
		await safeCleanup(directory);
	});

	it("does not create decision storage or load, search, diagnose, or rewrite legacy files", async () => {
		expect(await readdir(core.filesystem.backlogDir)).not.toContain("decisions");
		const legacyFiles = ["decisions/decision-1.md", "archive/decisions/decision-2.md"];
		const legacy = "---\nid: [unclosed\n---\nHistorical choice\n";
		for (const path of legacyFiles) {
			const absolute = join(core.filesystem.backlogDir, path);
			await mkdir(join(absolute, ".."), { recursive: true });
			await Bun.write(absolute, legacy);
		}
		await core.createDocumentFromInput({ title: "Current guide", content: "Current choice" });
		const search = await core.getSearchService();
		expect(search.search({ query: "Historical" })).toEqual([]);
		expect(search.search({ query: "Current guide" }).map((item) => item.type)).toEqual(["document"]);
		expect(await core.diagnoseContentIdentity()).toEqual({
			documents: { duplicates: [], missingIds: [], unreadable: [] },
		});
		for (const path of legacyFiles) expect(await Bun.file(join(core.filesystem.backlogDir, path)).text()).toBe(legacy);
	});

	it("exposes document-backed decision commands without a new storage directory", async () => {
		const cli = getTestCliPath();
		const help = await $`bun ${cli} --help`.cwd(directory).quiet().text();
		expect(help).toMatch(/^\s+decision\b/m);
		const result = await $`bun ${cli} decision list`.cwd(directory).quiet().text();
		expect(result).toContain("No decisions found");
		const invalid = await $`bun ${cli} decision list --json --plain`.cwd(directory).quiet().nothrow();
		expect(invalid.exitCode).not.toBe(0);
		expect(invalid.stderr.toString()).toContain("--json cannot be combined with --plain");
		expect(await readdir(core.filesystem.backlogDir)).not.toContain("decisions");
	});

	it("creates once for a local answer, preserving the source and linking in both directions even after archive", async () => {
		const { task } = await core.createTaskFromInput({ title: "Dates" });
		const asked = await core.updateTaskFromInput(task.id, { askQuestion: { body: "Which zone?\n\nWhy?" } });
		await expect(core.promoteTaskAnswer(task.id, 1)).rejects.toThrow("needs an answer");
		const answered = await core.updateTaskFromInput(task.id, {
			answerQuestion: { index: 1, body: "UTC\n\nEverywhere." },
		});
		const before = await core.loadTaskById(task.id, { includeCrossBranch: false });
		await expect(core.promoteTaskAnswer(task.id, 1, { expectedRevision: asked.revision ?? "stale" })).rejects.toThrow(
			"changed",
		);
		const doc = await core.promoteTaskAnswer(task.id, 1, { expectedRevision: before?.revision });
		expect(doc).toMatchObject({
			title: "Which zone?",
			type: "decision",
			decisionStatus: "proposed",
			sourceQuestion: { taskId: task.id, index: 1 },
		});
		expect(doc.rawContent).toContain("UTC\n\nEverywhere.");
		expect((await core.promoteTaskAnswer(task.id, 1, { title: "No duplicate" })).id).toBe(doc.id);
		expect(await core.filesystem.listDocuments()).toHaveLength(1);
		expect((await core.loadTaskById(task.id, { includeCrossBranch: false }))?.revision).toBe(before?.revision);
		expect((await loadTaskDetail(core, answered)).questions?.[0]?.decisionId).toBe(doc.id);
		expect((await decisionHistory(core, doc.id)).tasks).toMatchObject([
			{ id: task.id, question: 1, relation: "origin" },
		]);
		await core.archiveDocument(doc.id);
		expect((await core.promoteTaskAnswer(task.id, 1)).archived).toBe(true);
		await expect(changeDecision(core, doc.id, "accept")).rejects.toThrow("archived");
		expect(await core.filesystem.listDocuments()).toHaveLength(0);
	});

	it("does not attach an old answer to a new question after task ID reuse", async () => {
		const askAndAnswer = async (title: string) => {
			const { task } = await core.createTaskFromInput({ title });
			await core.updateTaskFromInput(task.id, { askQuestion: { body: "Which zone?" } });
			return core.updateTaskFromInput(task.id, { answerQuestion: { index: 1, body: title } });
		};
		const first = await askAndAnswer("UTC");
		const original = await core.promoteTaskAnswer(first.id, 1);
		await core.archiveTask(first.id);
		await core.deleteTask(first.id);
		const second = await askAndAnswer("Local time");
		expect(second.id).toBe(first.id);
		expect((await loadTaskDetail(core, second)).questions?.[0]?.decisionId).toBeUndefined();
		expect((await decisionHistory(core, original.id)).tasks).toEqual([]);
		expect((await core.promoteTaskAnswer(second.id, 1)).id).not.toBe(original.id);
	});

	it("reserves bare document references after deletion without jumping to unrelated numbers", async () => {
		const old = await core.createDocumentFromInput({ title: "Old choice", type: "decision" });
		const { task } = await core.createTaskFromInput({
			title: "Uses old choice",
			references: ["DOC-001", "doc-99", "2"],
		});
		await core.archiveTask(task.id);
		await core.archiveDocument(old.id);
		await core.deleteDocument(old.id);
		const next = await core.createDocumentFromInput({ title: "Unrelated" });
		expect(next.id).toBe("doc-2");
		await core.createTaskFromInput({ title: "Draft", status: "Draft", references: ["doc-3"] });
		await core.archiveDraft("DRAFT-1");
		expect((await core.createDocumentFromInput({ title: "Another" })).id).toBe("doc-4");
	});

	it("traces merged and archived history, checks revisions and distinguishes missing replacements", async () => {
		const create = (title: string) => core.createDocumentFromInput({ title, type: "decision", content: title });
		const a = await create("First");
		const b = await create("Second");
		const c = await create("Third");
		const d = await create("Alternate");
		const guide = await core.createDocumentFromInput({ title: "Guide", type: "guide" });
		await expect(changeDecision(core, guide.id, "accept")).rejects.toThrow("Decision not found");
		await expect(changeDecision(core, a.id, "supersede", " ")).rejects.toThrow("required");
		await changeDecision(core, a.id, "supersede", b.id);
		await changeDecision(core, b.id, "supersede", c.id);
		await changeDecision(core, d.id, "supersede", c.id);
		await expect(changeDecision(core, c.id, "supersede", a.id)).rejects.toThrow("cycle");
		await changeDecision(core, c.id, "accept");
		await expect(changeDecision(core, c.id, "reject", undefined, c.revision)).rejects.toThrow("changed");
		await core.archiveDocument(b.id);
		const result = await decisionHistory(core, "DOC-001");
		expect(result.current).toBe(c.id);
		expect(result.history.map((item) => item.id).sort()).toEqual([a.id, b.id, c.id, d.id]);
		expect(result.history.find((item) => item.id === b.id)?.archived).toBe(true);
		expect((await core.getDocument(c.id))?.rawContent).toBe("Third");
		await core.archiveDocument(c.id);
		await core.deleteDocument(c.id);
		expect((await decisionHistory(core, a.id)).missing).toBe(c.id);
	});

	it("runs the decision review CLI and follows a question back to the task", async () => {
		const cli = getTestCliPath();
		const run = async (...args: string[]) => (await $`bun ${cli} ${args}`.cwd(directory).quiet()).text();
		const { task } = await core.createTaskFromInput({ title: "Date export" });
		await core.updateTaskFromInput(task.id, { askQuestion: { body: "What timezone?" } });
		await core.updateTaskFromInput(task.id, { answerQuestion: { index: 1, body: "UTC" } });
		const created = JSON.parse(await run("task", "promote-answer", task.id, "1", "--title", "Timezone", "--json"));
		expect(created.id).toBe("doc-1");
		expect(await run("task", "view", task.id, "--plain")).toContain("Decision: doc-1");
		expect(await run("decision", "view", "1")).toContain("Source: TASK-1 Q1");
		expect(await run("decision", "reject", "1")).toContain("[rejected]");
		await run("decision", "create", "Use UTC");
		await run("decision", "accept", "2");
		await run("decision", "supersede", "1", "--by", "2");
		const list = JSON.parse(await run("decision", "list", "--status", "accepted", "--search", "utc", "--json"));
		expect(list.decisions.map((item: { id: string }) => item.id)).toEqual(["doc-2"]);
		const linked = await core.createTaskFromInput({ title: "Follow-up", references: ["DOC-002"] });
		const history = await run("decision", "history", "2");
		expect(history).toContain("doc-1 - Timezone [superseded] → doc-2");
		expect(history).toContain(linked.task.id);
	});

	it("rejects removed HTTP surfaces while an archived replacement document stays readable", async () => {
		const document = await core.createDocumentFromInput({
			title: "Architecture choice",
			path: "decisions",
			content: "Original record: decision-1\nOriginal status: accepted\n\n## Context\nPreserved history",
		});
		await core.archiveDocument(document.id);
		server = new BacklogServer(directory);
		await server.start(0, false);
		const base = `http://127.0.0.1:${server.getPort()}`;
		expect((await fetch(`${base}/decisions`)).status).toBe(200);
		for (const path of [
			"/decisions/1",
			"/api/decisions",
			"/api/decisions/decision-1",
			"/api/decision/1",
			"/api/archive/decisions",
		]) {
			expect((await fetch(`${base}${path}`)).status).toBe(404);
		}
		for (const path of ["/api/decisions", "/api/decisions/decision-1/archive"]) {
			expect(
				(await fetch(`${base}${path}`, { method: "POST", body: JSON.stringify({ title: "Removed" }) })).status,
			).toBe(404);
		}
		expect((await fetch(`${base}/api/search?type=decision`)).status).toBe(400);
		const response = await fetch(`${base}/api/docs/${document.id}`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ archived: true, rawContent: document.rawContent });
	});
});
