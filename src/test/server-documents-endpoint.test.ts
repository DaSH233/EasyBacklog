import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { FileSystem } from "../file-system/operations.ts";
import { serializeDocument } from "../markdown/serializer.ts";
import { BacklogServer } from "../server/index.ts";
import type { Document } from "../types/index.ts";
import { createUniqueTestDir, retry, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;
let server: BacklogServer | null = null;
let serverPort = 0;

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
	const response = await fetch(`http://127.0.0.1:${serverPort}${path}`, init);
	if (!response.ok) {
		throw new Error(`${response.status}: ${await response.text()}`);
	}
	return response.json();
}

describe("BacklogServer document endpoints", () => {
	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("server-documents");
		const filesystem = new FileSystem(TEST_DIR);
		await filesystem.ensureBacklogStructure();
		await filesystem.saveConfig({
			projectName: "Server Documents",
			statuses: ["To Do", "In Progress", "Done"],
			labels: [],
			milestones: [],
			dateFormat: "YYYY-MM-DD",
			remoteOperations: false,
		});

		server = new BacklogServer(TEST_DIR);
		await server.start(0, false);
		const port = server.getPort();
		expect(port).not.toBeNull();
		serverPort = port ?? 0;

		await retry(async () => {
			await fetchJson<Document[]>("/api/docs");
		});
	});

	afterEach(async () => {
		if (server) {
			await server.stop();
			server = null;
		}
		await safeCleanup(TEST_DIR);
	});

	it("looks up body mentions missing from search rows and refreshes both views after edits", async () => {
		const post = (path: string, body: object, method = "POST") =>
			fetchJson<{ id: string }>(path, { method, body: JSON.stringify(body) });
		const doc = await post("/api/docs", { title: "Choice", type: "decision", content: "Decision" });
		const a = await post("/api/tasks", { title: "Mention", description: "Read #DOC-001 and doc-1." });
		const b = await post("/api/tasks", { title: "Direct", description: "doc-1", references: [doc.id] });
		await post("/api/tasks", { title: "False", description: "`doc-1` [doc-1](x) docs/doc-1.md doc-10" });
		const rows =
			await fetchJson<{ task: { id: string; description?: string; rawContent?: string } }[]>("/api/search?type=task");
		const row = rows.find((r) => r.task?.id === a.id)?.task;
		expect(row).toBeDefined();
		expect(row?.description).toBeUndefined();
		expect(row?.rawContent).toBeUndefined();
		const links = () => fetchJson<unknown[]>("/api/docs/doc-001/backlinks");
		expect(await links()).toMatchObject([
			{ id: a.id, relation: "mention" },
			{ id: b.id, relation: "explicit" },
		]);
		const history = await fetchJson<{ tasks: unknown[] }>("/api/decisions/doc-1/history");
		expect(history.tasks).toEqual(await links());
		await post(`/api/tasks/${a.id}`, { description: "removed" }, "PUT");
		expect(await links()).toMatchObject([{ id: b.id, relation: "explicit" }]);
	});

	it("reports failed list and detail reads separately from missing documents", async () => {
		const base = `http://127.0.0.1:${serverPort}/api/docs`;
		expect((await fetch(`${base}/doc-999`)).status).toBe(404);
		const instance = server as unknown as {
			core: { getDocument: () => Promise<never> };
			getContentStoreInstance: () => Promise<never>;
		};
		const fail = async () => {
			throw new Error("Cannot read the document folder");
		};
		instance.core.getDocument = fail;
		instance.getContentStoreInstance = fail;
		for (const path of ["", "/doc-999"]) {
			const response = await fetch(base + path);
			expect(response.status).toBe(500);
			expect(await response.json()).toEqual({ error: "Cannot read the document folder" });
		}
	});

	it("creates, lists, views, and moves documents with path metadata", async () => {
		const created = await fetchJson<Document & { success: boolean }>("/api/docs", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Setup Guide",
				content: "# Setup",
				type: "guide",
				path: "guides / setup",
				tags: ["setup"],
			}),
		});

		expect(created.success).toBe(true);
		expect(created.id).toBe("doc-1");
		expect(created.path).toBe("guides/setup/doc-1 - Setup-Guide.md");
		expect(created.tags).toEqual(["setup"]);

		const list = await fetchJson<Document[]>("/api/docs");
		expect(list[0]?.path).toBe("guides/setup/doc-1 - Setup-Guide.md");

		const viewed = await fetchJson<Document>("/api/docs/doc-1");
		expect(viewed.rawContent).toBe("# Setup");
		expect(viewed.path).toBe("guides/setup/doc-1 - Setup-Guide.md");

		const updated = await fetchJson<Document & { success: boolean }>("/api/docs/doc-1", {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Install Guide",
				content: "# Install",
				path: "runbooks",
			}),
		});

		expect(updated.success).toBe(true);
		expect(updated.title).toBe("Install Guide");
		expect(updated.path).toBe("runbooks/doc-1 - Install-Guide.md");
	});

	it("rejects stale and malformed revisions without overwriting decision status or content", async () => {
		const created = await fetchJson<Document>("/api/docs", {
			method: "POST",
			body: JSON.stringify({ title: "Storage", type: "decision", content: "Original" }),
		});
		const path = "/api/docs/doc-1";
		const original = await fetchJson<Document>(path);
		expect(original.revision).toBeTruthy();
		expect(created.revision).toBe(original.revision);
		await retry(async () => expect((await fetchJson<Document[]>("/api/docs"))[0]?.revision).toBe(original.revision));
		const accepted = await fetchJson<Document>(path, {
			method: "PUT",
			body: JSON.stringify({ decisionStatus: "accepted", expectedRevision: original.revision }),
		});
		expect(accepted.revision).not.toBe(original.revision);
		expect(accepted.rawContent).toBe("Original");
		const update = (expectedRevision: unknown) =>
			fetch(`http://127.0.0.1:${serverPort}${path}`, {
				method: "PUT",
				body: JSON.stringify({ content: "Stale", expectedRevision }),
			});
		expect((await update(null)).status).toBe(400);
		const conflict = await update(original.revision);
		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toMatchObject({ code: "DOCUMENT_CHANGED" });
		expect(await fetchJson<Document>(path)).toMatchObject({
			decisionStatus: "accepted",
			rawContent: "Original",
			revision: accepted.revision,
		});
	});

	it("uses the specification template only when content is omitted at creation", async () => {
		const create = (content?: string) =>
			fetchJson<Document>("/api/docs", {
				method: "POST",
				body: JSON.stringify({ title: "Protocol", type: "specification", content }),
			});
		const spec = await create();
		expect(spec.rawContent).toContain("## Acceptance criteria");
		expect((await fetchJson<Document>(`/api/docs/${spec.id}`)).rawContent).toBe(spec.rawContent);
		expect((await create("")).rawContent).toBe("");
	});

	it("promotes answered questions and reviews decisions with revision checks", async () => {
		const post = <T>(path: string, body: object) => fetchJson<T>(path, { method: "POST", body: JSON.stringify(body) });
		const item = await post<{ id: string }>("/api/tasks", { title: "Date export" });
		const edit = (body: object) => fetchJson(`/api/tasks/${item.id}`, { method: "PUT", body: JSON.stringify(body) });
		await edit({ askQuestion: { body: "Zone?" } });
		const path = `/api/tasks/${item.id}/promote-answer`;
		await expect(post(path, { number: 1 })).rejects.toThrow("400");
		await edit({ answerQuestion: { index: 1, body: "UTC" } });
		await expect(post(path, { number: 1, expectedRevision: "stale" })).rejects.toThrow("409");
		const decision = await post<Document>(path, { number: 1, title: "Use UTC" });
		expect(decision.decisionStatus).toBe("proposed");
		const base = `/api/decisions/${decision.id}`;
		expect((await post<Document>(`${base}/accept`, { expectedRevision: decision.revision })).decisionStatus).toBe(
			"accepted",
		);
		await expect(post(`${base}/reject`, { expectedRevision: decision.revision })).rejects.toThrow("409");
		expect(await fetchJson(`${base}/history`)).toMatchObject({
			current: decision.id,
			tasks: [{ id: item.id, question: 1 }],
		});
		expect(await fetchJson(`/api/task/${item.id}`)).toMatchObject({ questions: [{ decisionId: decision.id }] });
		expect((await post<Document>(path, { number: 1 })).id).toBe(decision.id);
	});

	it("resolves replacement decisions, prevents cycles, and supports unlinking without replacing content", async () => {
		const create = (title: string) =>
			fetchJson<Document>("/api/docs", {
				method: "POST",
				body: JSON.stringify({ title, type: "decision", content: "Preserve me" }),
			});
		const a = await create("Old");
		const b = await create("New");
		const update = (doc: Document, supersededBy: string) =>
			fetchJson<Document>(`/api/docs/${doc.id}`, {
				method: "PUT",
				body: JSON.stringify({ supersededBy, expectedRevision: doc.revision }),
			});
		const linked = await update(a, b.id.toUpperCase());
		expect(linked).toMatchObject({ supersededBy: b.id, decisionStatus: "superseded", rawContent: "Preserve me" });
		expect((await fetchJson<Document[]>("/api/docs")).find((doc) => doc.id === a.id)?.supersededBy).toBe(b.id);
		await expect(update(b, a.id)).rejects.toThrow("400");
		await expect(update(a, "")).rejects.toThrow("409");
		expect((await update(linked, "")).supersededBy).toBeUndefined();
	});

	it("keeps a decision's body and metadata through status changes and type conversion", async () => {
		const body = "## 背景\n\n保留原文";
		const created = await fetchJson<Document>("/api/docs", {
			method: "POST",
			body: JSON.stringify({ title: "Storage", type: "decision", content: body, tags: ["db"] }),
		});
		expect(created).toMatchObject({ type: "decision", decisionStatus: "proposed", rawContent: body });
		const path = `/api/docs/${created.id}`;
		const update = (changes: object) => fetchJson<Document>(path, { method: "PUT", body: JSON.stringify(changes) });
		await update({ decisionStatus: "superseded" });
		expect(await update({ title: "Storage v1", content: body })).toMatchObject({
			decisionStatus: "superseded",
			rawContent: body,
			tags: ["db"],
		});
		expect((await fetchJson<Document[]>("/api/docs"))[0]?.decisionStatus).toBe("superseded");
		await expect(update({ decisionStatus: "draft" })).rejects.toThrow("400");
		await update({ type: "guide", content: body });
		expect((await fetchJson<Document>(path)).decisionStatus).toBeUndefined();
		expect(await Bun.file(join(TEST_DIR, "backlog/docs/doc-1 - Storage-v1.md")).text()).not.toContain(
			"decision_status:",
		);
		await expect(update({ decisionStatus: "accepted" })).rejects.toThrow("400");
		expect(await update({ type: "decision", content: body })).toMatchObject({
			decisionStatus: "proposed",
			rawContent: body,
		});
	});

	it("rejects unsafe document paths", async () => {
		const response = await fetch(`http://127.0.0.1:${serverPort}/api/docs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Unsafe",
				content: "Content",
				path: "../outside",
			}),
		});

		expect(response.status).toBe(400);
		expect(await response.text()).toContain("Document path cannot include traversal segments.");
	});

	it("rejects invalid document metadata", async () => {
		const invalidCreateTypeShape = await fetch(`http://127.0.0.1:${serverPort}/api/docs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Invalid Type",
				content: "Content",
				type: { name: "guide" },
			}),
		});
		expect(invalidCreateTypeShape.status).toBe(400);
		expect(await invalidCreateTypeShape.text()).toContain("Document type must be a string.");

		const invalidCreateType = await fetch(`http://127.0.0.1:${serverPort}/api/docs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Unsupported Type",
				content: "Content",
				type: "unexpected",
			}),
		});
		expect(invalidCreateType.status).toBe(400);
		expect(await invalidCreateType.text()).toContain("Document type must be one of");

		const invalidCreateTags = await fetch(`http://127.0.0.1:${serverPort}/api/docs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Invalid Tags",
				content: "Content",
				type: "guide",
				tags: [{ label: "setup" }],
			}),
		});
		expect(invalidCreateTags.status).toBe(400);
		expect(await invalidCreateTags.text()).toContain("Document tags must be an array of strings.");

		const created = await fetchJson<Document & { success: boolean }>("/api/docs", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Valid Metadata",
				content: "Content",
				type: "guide",
				tags: ["setup"],
			}),
		});

		const invalidUpdateType = await fetch(`http://127.0.0.1:${serverPort}/api/docs/${created.id}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				content: "Updated",
				type: "unexpected",
			}),
		});
		expect(invalidUpdateType.status).toBe(400);
		expect(await invalidUpdateType.text()).toContain("Document type must be one of");

		const invalidUpdateTags = await fetch(`http://127.0.0.1:${serverPort}/api/docs/${created.id}`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				content: "Updated",
				tags: [{ label: "setup" }],
			}),
		});
		expect(invalidUpdateTags.status).toBe(400);
		expect(await invalidUpdateTags.text()).toContain("Document tags must be an array of strings.");
	});

	it("preserves 500 status for unexpected document create and update failures", async () => {
		if (!server) {
			throw new Error("Expected server to be started");
		}
		const core = (
			server as unknown as {
				core: {
					createDocumentFromInput: (...args: unknown[]) => Promise<Document>;
					updateDocumentFromInput: (...args: unknown[]) => Promise<Document>;
				};
			}
		).core;

		core.createDocumentFromInput = async () => {
			throw new Error("disk full");
		};
		const createResponse = await fetch(`http://127.0.0.1:${serverPort}/api/docs`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				title: "Create Failure",
				content: "Content",
				type: "guide",
			}),
		});
		expect(createResponse.status).toBe(500);
		expect(await createResponse.text()).toContain("Failed to create document");

		core.updateDocumentFromInput = async () => {
			throw new Error("rename failed");
		};
		const updateResponse = await fetch(`http://127.0.0.1:${serverPort}/api/docs/doc-1`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				content: "Updated",
				type: "guide",
			}),
		});
		expect(updateResponse.status).toBe(500);
		expect(await updateResponse.text()).toContain("Failed to update document");
	});
});

// The second file's raw frontmatter ID is a parameter: `doc-01` differs from `doc-1` as a raw
// map key, while an identical `doc-1` also collides inside the ContentStore's by-ID maps.
async function startServerWithColliding(secondDocumentId: string): Promise<void> {
	TEST_DIR = createUniqueTestDir("server-content-identity");
	const filesystem = new FileSystem(TEST_DIR);
	await filesystem.ensureBacklogStructure();
	await filesystem.saveConfig({
		projectName: "Server Content Identity",
		statuses: ["To Do", "In Progress", "Done"],
		labels: [],
		milestones: [],
		dateFormat: "YYYY-MM-DD",
		remoteOperations: false,
	});

	const document = (id: string, title: string): string =>
		serializeDocument({ id, title, type: "other", createdDate: "2026-01-01 00:00", rawContent: title });
	await Bun.write(join(filesystem.docsDir, "doc-1 - Alpha.md"), document("doc-1", "Alpha"));
	await Bun.write(join(filesystem.docsDir, "nested", "doc-01 - Beta.md"), document(secondDocumentId, "Beta"));

	server = new BacklogServer(TEST_DIR);
	await server.start(0, false);
	const port = server.getPort();
	expect(port).not.toBeNull();
	serverPort = port ?? 0;

	await retry(async () => {
		await fetchJson<Document[]>("/api/docs");
	});
}

async function stopServer(): Promise<void> {
	if (server) {
		await server.stop();
		server = null;
	}
	await safeCleanup(TEST_DIR);
}

describe("BacklogServer ambiguous content identity", () => {
	beforeEach(async () => {
		await startServerWithColliding("doc-01");
	});

	afterEach(stopServer);

	it("answers 409 instead of picking a winner", async () => {
		const documentResponse = await fetch(`http://127.0.0.1:${serverPort}/api/docs/doc-1`);
		expect(documentResponse.status).toBe(409);
		expect((await fetch(`http://127.0.0.1:${serverPort}/api/docs/doc-1/backlinks`)).status).toBe(409);
		const documentBody = await documentResponse.text();
		expect(documentBody).toContain("Document ID doc-1 is ambiguous");
		expect(documentBody).toContain("nested/doc-01 - Beta.md");
	});

	it("answers 409 on writes and leaves every candidate file untouched", async () => {
		const filesystem = new FileSystem(TEST_DIR);
		const documentPath = join(filesystem.docsDir, "doc-1 - Alpha.md");
		const documentBefore = await Bun.file(documentPath).text();

		const documentResponse = await fetch(`http://127.0.0.1:${serverPort}/api/docs/doc-1`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "Changed", content: "Changed body" }),
		});
		expect(documentResponse.status).toBe(409);
		expect(await documentResponse.text()).toContain("Document ID doc-1 is ambiguous");

		expect(await Bun.file(documentPath).text()).toBe(documentBefore);
	});
});

describe("BacklogServer identical raw content IDs", () => {
	beforeEach(async () => {
		await startServerWithColliding("doc-1");
	});

	afterEach(stopServer);

	it("still answers 409 when both files carry the exact same frontmatter ID", async () => {
		const documentResponse = await fetch(`http://127.0.0.1:${serverPort}/api/docs/doc-1`);
		expect(documentResponse.status).toBe(409);
		const documentBody = await documentResponse.text();
		expect(documentBody).toContain("Document ID doc-1 is ambiguous; 2 files match:");
		expect(documentBody).toContain("doc-1 - Alpha.md");
		expect(documentBody).toContain("nested/doc-01 - Beta.md");
	});
});
