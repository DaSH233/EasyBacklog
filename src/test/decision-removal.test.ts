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

describe("independent decisions and legacy storage", () => {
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

	it("leaves malformed legacy files intact and keeps them out of search", async () => {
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

	it("reads an empty decision library without creating storage", async () => {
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
		expect(await core.filesystem.listDecisions()).toHaveLength(1);
		expect((await core.loadTaskById(task.id, { includeCrossBranch: false }))?.revision).toBe(before?.revision);
		expect((await loadTaskDetail(core, answered)).questions?.[0]?.decisionId).toBe(doc.id);
		expect((await decisionHistory(core, doc.id)).tasks).toMatchObject([
			{ id: task.id, question: 1, relation: "origin" },
		]);
		await core.moveDecision(doc.id, true);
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
		expect(created.id).toBe("decision-1");
		expect(await run("task", "view", task.id, "--plain")).toContain("Decision: decision-1");
		expect(await run("decision", "view", "1")).toContain("Source: TASK-1 Q1");
		expect(await run("decision", "reject", "1")).toContain("[rejected]");
		await run("decision", "create", "Use UTC");
		await run("decision", "accept", "1");
		await run("decision", "accept", "2");
		await run("decision", "supersede", "1", "--by", "2");
		const list = JSON.parse(await run("decision", "list", "--status", "accepted", "--search", "utc", "--json"));
		expect(list.decisions.map((item: { id: string }) => item.id)).toEqual(["decision-2"]);
		const linked = await core.createTaskFromInput({ title: "Follow-up", decisions: ["DECISION-002"] });
		const history = await run("decision", "history", "2");
		expect(history).toContain("decision-1 - Timezone [superseded] → decision-2");
		expect(history).toContain(linked.task.id);
	});

	it("previews and migrates active and archived decisions while preserving history and links", async () => {
		const native = await core.createDecisionFromInput({ title: "Native", decision: "Separate" });
		const first = await core.createDocumentFromInput({
			title: "旧记录",
			type: "decision",
			content: "## 背景\n\n背景说明\n\n## 最终决策\n\n正文\n\n## 补充\n\n其他内容\n\n```md\n## 背景\n```",
		});
		const second = await core.createDocumentFromInput({
			title: "新记录",
			type: "decision",
			decisionStatus: "accepted",
			content: "## Decision\n\nUTC",
		});
		await changeDecision(core, first.id, "supersede", second.id);
		await core.archiveDocument(first.id);
		const { task } = await core.createTaskFromInput({
			title: "Linked",
			documentation: ["doc-1", "doc-2", "guide.md"],
			references: ["https://example.org"],
		});
		const draft = (await core.createTaskFromInput({ title: "Draft", status: "Draft", documentation: ["doc-2"] })).task;
		const preview = await core.migrateDecisions();
		expect(preview.mapping.map((row) => row.to)).toEqual(["decision-2", "decision-3"]);
		expect((await core.getDocument(first.id))?.archived).toBe(true);
		await core.updateTaskFromInput(task.id, { description: "Keep my edits" });
		await expect(core.migrateDecisions(preview.revision)).rejects.toThrow("Preview again");
		await core.migrateDecisions((await core.migrateDecisions()).revision);
		expect(await core.filesystem.listDocuments()).toHaveLength(0);
		expect((await core.migrateDecisions()).mapping).toEqual([]);
		expect((await core.allDecisions()).find((row) => row.legacyId === "doc-1")?.rawContent).toContain(
			"其他内容\n\n```md\n## 背景\n```",
		);
		expect((await core.allDecisions()).find((row) => row.legacyId === "doc-1")).toMatchObject({
			archived: true,
			id: "decision-2",
			decision: "正文",
			context: "背景说明",
			supersededBy: "decision-3",
		});
		const saved = await core.filesystem.loadTask(task.id);
		expect(saved).toMatchObject({
			description: "Keep my edits",
			documentation: ["guide.md"],
			references: ["https://example.org"],
			decisions: ["decision-2", "decision-3"],
		});
		expect((await core.filesystem.loadDraft(draft.id))?.decisions).toEqual(["decision-3"]);
		expect((await decisionHistory(core, "doc-1")).current).toBe("decision-3");
		expect((await decisionHistory(core, native.id)).id).toBe("decision-1");
		expect((await core.migrateDecisions()).mapping).toEqual([]);
		const ordinary = await core.createDocumentFromInput({ title: "New doc" });
		expect(ordinary.id).toBe("doc-3");
		expect(await core.getDocumentViewText("doc-1")).toContain("id: decision-2");
		expect(await core.getDocumentViewText("2")).toContain("id: decision-3");
		expect(await core.getDocument("doc-1")).toBeNull();
		expect((await core.readDocumentLink("doc-3"))?.id).toBe("doc-3");
		server = new BacklogServer(directory);
		await server.start(0, false);
		const url = `http://127.0.0.1:${server.getPort()}`;
		for (const path of ["/api/docs/1", "/api/docs/doc-1", "/api/decisions/doc-1"]) {
			const record = await (await fetch(url + path)).json();
			expect(record).toMatchObject({ id: "decision-2", archived: true });
			expect(record.rawContent).toContain("其他内容");
		}
	});
	it("preserves hand-written sections and refuses duplicate replacement cycles, stale writes and archive collisions", async () => {
		const first = await core.createDecisionFromInput({
			title: "First",
			content: "## Context\n\nOld\n\n## Custom\n\nKeep me",
		});
		const second = await core.createDecisionFromInput({ title: "Second", decision: "New" });
		const edited = await core.editDecision("1", {
			context: "Updated",
			decision: "## Nested\n\nBody",
			alternatives: "Option B",
			expectedRevision: first.revision,
		});
		expect(edited.context).toBe("Updated");
		expect(edited.rawContent).toContain("Keep me");
		expect(edited.decision).toContain("## Nested");
		await expect(core.editDecision("1", { title: "Conflict", expectedRevision: first.revision })).rejects.toThrow(
			"changed",
		);
		await changeDecision(core, "1", "supersede", second.id);
		await expect(changeDecision(core, "2", "supersede", "1")).rejects.toThrow("cycle");
		await expect(core.deleteDecision("2")).rejects.toThrow("Archive");
		const { task } = await core.createTaskFromInput({
			title: "Consumer",
			decisions: ["DECISION-002", "decision-2"],
			documentation: ["manual.md"],
			references: ["2"],
		});
		expect(task.decisions).toEqual(["decision-2"]);
		await core.moveDecision("2", true);
		await expect(core.editDecision("2", { context: "fail" })).rejects.toThrow("read-only");
		await core.moveDecision("2", false);
		await core.moveDecision("2", true);
		await core.deleteDecision("2");
		expect((await core.filesystem.loadTask(task.id))?.decisions ?? []).toHaveLength(0);
		expect((await core.filesystem.loadTask(task.id))?.documentation).toEqual(["manual.md"]);
		expect((await core.filesystem.loadTask(task.id))?.references).toEqual(["2"]);
		expect((await core.filesystem.listDecisions())[0]?.supersededBy).toBeUndefined();
	});
	it("supports independent CLI task attachments, sections, aliases, edit and search", async () => {
		const cli = getTestCliPath();
		const run = async (...args: string[]) => (await $`bun ${cli} ${args}`.cwd(directory).quiet()).text();
		await run(
			"decision",
			"create",
			"Use UTC",
			"--context",
			"Why",
			"--decision",
			"Universal",
			"--alternatives",
			"Local",
			"--consequences",
			"Consistent",
		);
		await run("decision", "edit", "decision-1", "--context", "Because");
		expect(JSON.parse(await run("decision", "view", "1", "--json"))).toMatchObject({
			id: "decision-1",
			context: "Because",
			decision: "Universal",
			status: "proposed",
		});
		await run("task", "create", "Feature", "--decision", "decision-1");
		expect(await run("task", "view", "1", "--plain")).toContain("Decisions: decision-1");
		await run("task", "edit", "1", "--remove-decision", "DECISION-01");
		expect((await core.filesystem.loadTask("TASK-1"))?.decisions ?? []).toEqual([]);
		await run("task", "edit", "1", "--add-decision", "decision-1");
		expect((await core.filesystem.loadTask("TASK-1"))?.decisions).toEqual(["decision-1"]);
		expect(await run("search", "Universal", "--type", "decision", "--plain")).toContain("decision-1");
		await run("decision", "supersede", "1", "New proposal", "--decision", "Updated");
		expect((await decisionHistory(core, "1")).history).toHaveLength(2);
		expect((await decisionHistory(core, "1")).current).toBe("decision-2");
	});
	it("provides independent HTTP decision surfaces and keeps archived ordinary documents readable", async () => {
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
		const created = await fetch(`${base}/api/decisions`, {
			method: "POST",
			body: JSON.stringify({ title: "Native", context: "Why", decision: "Yes" }),
		});
		expect(created.status).toBe(201);
		const decision = await created.json();
		expect(decision).toMatchObject({ id: "decision-1", decision: "Yes", context: "Why", status: "proposed" });
		for (const path of [
			"/decisions/1",
			"/decisions/decision-1/title",
			"/api/decision-statuses",
			"/api/decisions",
			"/api/decisions/decision-1",
			"/api/decision/1",
			"/api/archive/decisions",
		]) {
			expect((await fetch(base + path)).status).toBe(200);
		}
		const save = (revision: string) =>
			fetch(`${base}/api/decisions/1`, {
				method: "PUT",
				body: JSON.stringify({ expectedRevision: revision, decision: "No" }),
			});
		expect((await save(decision.revision)).status).toBe(200);
		expect((await save(decision.revision)).status).toBe(409);
		expect(await (await fetch(`${base}/api/search?type=decision`)).json()).toMatchObject([
			{ type: "decision", decision: { decision: "No" } },
		]);
		const post = (action: string, data?: unknown) =>
			fetch(`${base}/api/decisions/${action}`, { method: "POST", body: JSON.stringify(data) });
		expect((await post("1/accept")).status).toBe(200);
		expect(await (await post("1/supersede", { title: "Second", decision: "Next" })).json()).toMatchObject({
			superseded: { id: "decision-1", supersededBy: "decision-2" },
			successor: { id: "decision-2", status: "accepted" },
			createdSuccessor: true,
		});
		expect((await post("1/supersede", { title: "Refused" })).status).toBe(400);
		expect(await (await fetch(`${base}/api/decisions?archived=false`)).json()).toHaveLength(2);
		expect((await fetch(`${base}/api/decisions/1/archive`, { method: "POST", body: "{}" })).status).toBe(200);
		expect(await (await fetch(`${base}/api/decisions/1`)).json()).toMatchObject({ archived: true });
		expect((await post("1/delete")).status).toBe(200);
		expect((await post("2/supersede", { existingId: "2" })).status).toBe(400);
		const last = await core.createDecisionFromInput({ title: "Last" });
		expect(await (await post("2/supersede", { existingId: last.id })).json()).toMatchObject({
			createdSuccessor: false,
			successor: { id: last.id, status: "proposed" },
		});
		const response = await fetch(`${base}/api/docs/${document.id}`);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ archived: true, rawContent: document.rawContent });
	});
});
