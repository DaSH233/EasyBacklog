import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
import { McpServer } from "../mcp/server.ts";
import { registerDocumentTools } from "../mcp/tools/documents/index.ts";
import { BacklogServer } from "../server/index.ts";
import { getTestCliPath } from "./test-cli.ts";
import { createUniqueTestDir, initializeFilesystemTestProject, safeCleanup } from "./test-utils.ts";

const cli = getTestCliPath();
const busy = "is being modified by another process";

describe("document mutation locks", () => {
	let directory: string;
	let core: Core;

	beforeEach(async () => {
		directory = createUniqueTestDir("content-record-locks");
		core = new Core(directory);
		await initializeFilesystemTestProject(core, "Content locks");
		await core.createDocumentFromInput({ title: "Guide", content: "Original" });
	});

	afterEach(async () => {
		core.disposeContentStore();
		await safeCleanup(directory);
	});

	it("refuses CLI, HTTP and lifecycle changes while an equivalent ID is locked", async () => {
		await core.filesystem.withDocumentLock("DOC-001", async () => {
			for (const change of [
				() => core.updateDocumentFromInput({ id: "doc-1", title: "Renamed" }),
				() => core.archiveDocument("1"),
				() => core.restoreDocument("doc-01"),
				() => core.deleteDocument("doc-1"),
			])
				await expect(change()).rejects.toThrow(busy);
			const result = await $`bun ${cli} doc update doc-1 --title New`.cwd(directory).quiet().nothrow();
			expect(result.exitCode).not.toBe(0);
			expect(result.stderr.toString()).toContain(busy);
			const server = new BacklogServer(directory);
			try {
				await server.start(0, false);
				const url = `http://127.0.0.1:${server.getPort()}/api/docs/doc-1`;
				const edit = await fetch(url, { method: "PUT", body: JSON.stringify({ content: "Updated" }) });
				expect(edit.status).toBe(409);
				expect(await edit.json()).toMatchObject({ code: "DOCUMENT_BUSY" });
				expect((await fetch(`${url}/archive`, { method: "POST" })).status).toBe(409);
			} finally {
				await server.stop();
			}
			await core.createDocumentFromInput({ title: "Other" });
			await core.updateDocumentFromInput({ id: "doc-2", content: "Updated" });
		});
		expect((await core.getDocument("doc-1"))?.title).toBe("Guide");
		await core.updateDocumentFromInput({ id: "doc-1", title: "Renamed" });
		expect((await core.getDocument("doc-1"))?.title).toBe("Renamed");
	});

	it("returns a document_update MCP error for an occupied record", async () => {
		await mkdir(join(core.filesystem.backlogDir, ".locks", "document-doc-1"), { recursive: true });
		const mcp = new McpServer(directory, "Tests");
		try {
			const config = await mcp.filesystem.loadConfig();
			if (!config) throw new Error("Fixture config missing");
			registerDocumentTools(mcp, config);
			const result = await mcp.testInterface.callTool({
				params: {
					name: "document_update",
					arguments: { id: "doc-1", content: "Changed" },
				},
			});
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content)).toContain(busy);
			expect((await core.getDocument("doc-1"))?.rawContent).toBe("Original");
		} finally {
			await mcp.stop();
		}
	});

	it("keeps distinct document IDs with punctuation independent", async () => {
		for (const id of ["doc-team+a", "doc-team-a"]) {
			await Bun.write(join(core.filesystem.docsDir, `${id}.md`), `---\nid: ${id}\ntitle: Team\n---\n`);
		}
		const edited = await core.filesystem.withDocumentLock("doc-team-a", () =>
			core.updateDocumentFromInput({ id: "doc-team+a", tags: ["saved"] }),
		);
		expect(edited.tags).toEqual(["saved"]);
	});

	it("returns the missing-record result for an ID longer than a filename", async () => {
		expect(await core.archiveDocument("9".repeat(256))).toBeNull();
	});

	it("keeps a newer document body when a metadata-only edit reaches the lock later", async () => {
		const originalLock = core.filesystem.withDocumentLock.bind(core.filesystem);
		core.filesystem.withDocumentLock = async (id, operation) => {
			await new Core(directory).updateDocumentFromInput({ id: "doc-1", content: "Saved before the lock" });
			return originalLock(id, operation);
		};
		await core.updateDocumentFromInput({ id: "doc-1", title: "Renamed" });
		expect(await core.getDocument("doc-1")).toMatchObject({ title: "Renamed", rawContent: "Saved before the lock" });
	});
});
