import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "bun:test";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { JSDOM } from "jsdom";
import type { Task } from "../types/index.ts";
import MermaidMarkdown from "../web/components/MermaidMarkdown";
import { RelatedTask } from "../web/components/ReferencedBy";
import { TaskIdIndexProvider } from "../web/contexts/TaskIdIndexContext";
import { explicitlyReferencesDocument, taskMentionsDocument, buildRecordLinkIndex } from "../markdown/record-links";
const task: Task = {
	id: "BACK-1",
	title: "Referencing task",
	status: "To Do",
	createdDate: "2026-10-29",
	assignee: [],
	labels: [],
	dependencies: [],
	description: "doc-01 and #doc-1; doc-2",
};
const docs = [
	{ id: "doc-001", title: "Guide <safe>" },
	{ id: "doc-2", title: "Architecture" },
];
function render(source: string) {
	return new JSDOM(
		renderToString(
			<TaskIdIndexProvider tasks={[task]} docs={docs}>
				<MermaidMarkdown source={source} />
			</TaskIdIndexProvider>,
		),
	).window.document;
}
describe("record links", () => {
	it("links independent decisions without confusing equal document numbers", () => {
		const source = "decision-1 and #decision-02";
		expect(Array.from(render(source).querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual([
			"/decisions/decision-1",
			"/decisions/decision-2",
		]);
		expect(taskMentionsDocument({ ...task, description: source }, "decision-2")).toBe(true);
		for (const key of ["doc-1", "doc-2"])
			expect(taskMentionsDocument({ ...task, description: source }, key)).toBe(false);
	});
	it("links numeric IDs, optional hashes and case variants with titles or ID fallback", () => {
		const links = Array.from(render("doc-01, #DOC-1; doc-2 and #doc-99").querySelectorAll("a"));
		expect(links.map((a) => a.getAttribute("href"))).toEqual([
			"/documentation/doc-1",
			"/documentation/doc-1",
			"/documentation/doc-2",
			"/documentation/doc-99",
		]);
		expect(links.map((a) => a.textContent)).toEqual([
			"doc-01 — Guide <safe>",
			"#DOC-1 — Guide <safe>",
			"doc-2 — Architecture",
			"#doc-99",
		]);
	});
	it("does not rewrite code, existing links, paths or longer identifiers", () => {
		const source =
			"`doc-1`\n\n```md\ndoc-2\n```\n\n[doc-1](/elsewhere) xdoc-1 dir/doc-1 doc-1.md doc-1/sub doc-1a #doc-2suffix";
		expect(Array.from(render(source).querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(["/elsewhere"]);
		for (const key of ["doc-1", "doc-2"])
			expect(taskMentionsDocument({ ...task, description: source }, key)).toBe(false);
	});
	it("links decisions from compact task rows even without any task text", () => {
		const row = { ...task, description: undefined, rowSummary: { acceptance: null, decisionReferences: ["DOC-01","DECISION-2"] } };
		expect(explicitlyReferencesDocument(row, "doc-1")).toBe(true);
		expect(explicitlyReferencesDocument(row,"decision-2")).toBe(true);
	});

	it("does not guess titles for ambiguous canonical IDs", () => {
		expect(buildRecordLinkIndex([...docs, { id: "DOC-1", title: "Duplicate" }]).has("doc-1")).toBe(false);
	});
	it("deduplicates references, covers all rendered fields, and recomputes without mutation", () => {
		const input = [
			{
				...task,
				implementationPlan: "doc-3",
				implementationNotes: "doc-4",
				finalSummary: "doc-5",
				comments: [{ index: 1, createdDate: "2026-10-29", body: "doc-6" }],
			},
		];
		const before = JSON.stringify(input);
		for (let n = 1; n <= 6; n++) expect(taskMentionsDocument(input[0]!, `doc-${n}`)).toBe(true);
		expect(JSON.stringify(input)).toBe(before);
		expect(taskMentionsDocument({ ...task, description: "Removed" }, "doc-1")).toBe(false);
	});
	it("only parses fields containing the requested ID, including answers", () => {
		for (const count of [10, 1000]) {
			let parsed = 0;
			let matched = 0;
			for (let i = 0; i < 1000; i++) {
				const candidate = {
					...task,
					description: "DOC-10",
					questions: [
						{
							index: 1,
							createdDate: task.createdDate,
							body: "Which?",
							answer: { createdDate: task.createdDate, body: i < count ? "#Doc-0001" : "doc-2" },
						},
					],
				};
				if (
					taskMentionsDocument(candidate, "doc-1", (text) => {
						parsed++;
						return fromMarkdown(text);
					})
				)
					matched++;
			}
			expect(parsed).toBe(count);
			expect(matched).toBe(count);
		}
	});
	it("links related tasks with the source question", () => {
		const html = renderToString(
			<MemoryRouter>
				<RelatedTask task={{ ...task, relation: "origin", question: 1, archived: false }} />
			</MemoryRouter>,
		);
		expect(html).toContain('href="/tasks/BACK-1"');
		expect(html).toContain("Source question Q1");
	});
});
