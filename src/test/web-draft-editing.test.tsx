import { afterEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { Task } from "../types/index.ts";
import CleanupModal from "../web/components/CleanupModal.tsx";
import DraftsList from "../web/components/DraftsList.tsx";
import { TaskDetailsModal } from "../web/components/TaskDetailsModal.tsx";
import { TaskIdIndexProvider } from "../web/contexts/TaskIdIndexContext.tsx";
import { ThemeProvider } from "../web/contexts/ThemeContext.tsx";

let activeRoot: Root | null = null;
const originalFetch = globalThis.fetch;

function draft(id: string, title: string): Task {
	return {
		id,
		title,
		status: "Draft",
		assignee: [],
		labels: [],
		dependencies: [],
		createdDate: "2026-08-15 10:00",
	};
}

function setupDom(): HTMLElement {
	const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost" });
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	globalThis.window = dom.window as unknown as Window & typeof globalThis;
	globalThis.document = dom.window.document as unknown as typeof globalThis.document;
	globalThis.navigator = dom.window.navigator as unknown as Navigator;
	globalThis.localStorage = dom.window.localStorage;
	globalThis.Element = dom.window.Element;
	globalThis.HTMLElement = dom.window.HTMLElement;
	globalThis.HTMLInputElement = dom.window.HTMLInputElement;
	globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
	globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => dom.window.setTimeout(callback, 0);
	globalThis.cancelAnimationFrame = (handle: number) => dom.window.clearTimeout(handle);
	window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never;
	const htmlElementPrototype = dom.window.HTMLElement.prototype as unknown as {
		attachEvent?: () => void;
		detachEvent?: () => void;
	};
	htmlElementPrototype.attachEvent = () => {};
	htmlElementPrototype.detachEvent = () => {};
	return dom.window.document.getElementById("root") as unknown as HTMLElement;
}

function serveJson(body: () => unknown): void {
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(body()), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		})) as unknown as typeof globalThis.fetch;
}

/** Serves /api/drafts from a mutable list so a reload can observe a saved edit. */
function serveDrafts(current: () => Task[]): void {
	serveJson(current);
}

function serveStatuses(): void {
	serveJson(() => ["To Do", "In Progress", "Done"]);
}

async function renderDrafts(onEditTask: (task: Task) => void): Promise<HTMLElement> {
	const container = setupDom();
	activeRoot = createRoot(container);
	await act(async () => {
		activeRoot?.render(
			<ThemeProvider>
				<DraftsList onEditTask={onEditTask} onNewDraft={() => {}} />
			</ThemeProvider>,
		);
		await Promise.resolve();
	});
	return container;
}

afterEach(() => {
	if (activeRoot) {
		act(() => activeRoot?.unmount());
		activeRoot = null;
	}
	globalThis.fetch = originalFetch;
});

it("ignores a delayed cleanup preview after the modal is reopened with another age", async () => {
	const host = setupDom();
	activeRoot = createRoot(host);
	const pending: Array<(response: Response) => void> = [];
	globalThis.fetch = (() => new Promise<Response>((resolve) => pending.push(resolve))) as unknown as typeof fetch;
	const render = async (open: boolean) =>
		act(async () => {
			activeRoot?.render(
				<ThemeProvider>
					<CleanupModal isOpen={open} onClose={() => {}} onSuccess={() => {}} />
				</ThemeProvider>,
			);
		});
	const choose = async (label: string) =>
		act(async () => {
			const button = Array.from(document.querySelectorAll("button")).find((el) => el.textContent?.trim() === label);
			if (!button) throw Error("Missing age option");
			button.click();
		});
	await render(true);
	await choose("1 day");
	await render(false);
	await render(true);
	await choose("1 week");
	expect(pending).toHaveLength(2);
	const preview = (title: string) => Response.json({ count: 1, tasks: [draft("TASK-1", title)] });
	await act(async () => {
		pending[1]?.(preview("Current preview"));
	});
	await act(async () => {
		pending[0]?.(preview("Superseded preview"));
	});
	expect(document.body.textContent).toContain("Current preview");
	expect(document.body.textContent).not.toContain("Superseded preview");
});

describe("Web drafts list", () => {
	it("shows calendar due dates only on drafts that have one", async () => {
		serveDrafts(() => [{ ...draft("DRAFT-1", "Dated"), dueDate: "2026-08-10" }, draft("DRAFT-2", "Undated")]);
		const container = await renderDrafts(() => {});
		expect(container.textContent).toContain("Due: 2026-08-10");
		expect(container.textContent?.match(/Due:/g)).toHaveLength(1);
		const dated = Array.from(container.querySelectorAll("span")).find((node) => node.textContent === "Due: 2026-08-10");
		expect(dated?.textContent).not.toContain("UTC");
	});

	it("opens the clicked draft for editing", async () => {
		serveDrafts(() => [draft("DRAFT-1", "First draft"), draft("DRAFT-2", "Second draft")]);
		const edited: Task[] = [];
		const container = await renderDrafts((task) => edited.push(task));

		const headings = Array.from(container.querySelectorAll("h3"));
		const target = headings.find((heading) => heading.textContent === "Second draft");
		expect(target).toBeTruthy();

		await act(async () => {
			target?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
			await Promise.resolve();
		});

		expect(edited.map((task) => task.id)).toEqual(["DRAFT-2"]);
	});

	// App.refreshData fires this event after every save, so a draft edit shows up without a reload.
	it("reloads the drafts when a drafts-updated event fires", async () => {
		let drafts = [draft("DRAFT-1", "First draft")];
		serveDrafts(() => drafts);
		const container = await renderDrafts(() => {});
		expect(container.textContent).toContain("First draft");

		drafts = [draft("DRAFT-1", "Reviewed scope")];
		await act(async () => {
			window.dispatchEvent(new window.Event("drafts-updated"));
			await Promise.resolve();
		});

		expect(container.textContent).toContain("Reviewed scope");
		expect(container.textContent).not.toContain("First draft");
	});
});

describe("Web task popup status field", () => {
	async function renderModal(task: Task): Promise<HTMLElement> {
		const container = setupDom();
		activeRoot = createRoot(container);
		await act(async () => {
			activeRoot?.render(
				<MemoryRouter initialEntries={["/"]}>
					<ThemeProvider>
						<TaskIdIndexProvider tasks={[task]}>
							<TaskDetailsModal task={task} isOpen={true} onClose={() => {}} />
						</TaskIdIndexProvider>
					</ThemeProvider>
				</MemoryRouter>,
			);
			await Promise.resolve();
		});
		return container;
	}

	function statusField(container: HTMLElement): { options: string[]; selected?: string; disabled?: boolean } {
		const select = container.querySelector("select") as HTMLSelectElement | null;
		expect(select).toBeTruthy();
		return {
			options: Array.from(select?.options ?? []).map((option) => option.value),
			selected: select?.value,
			disabled: select?.disabled,
		};
	}

	it("shows the status a draft actually has instead of the first configured status", async () => {
		serveStatuses();
		const container = await renderModal(draft("DRAFT-1", "Draft under review"));

		const { options, selected, disabled } = statusField(container);
		expect(options).toEqual(["Draft", "To Do", "In Progress", "Done"]);
		expect(selected).toBe("Draft");
		// Promotion stays on the Drafts page action, which is the only place that reports the new ID.
		expect(disabled).toBe(true);
	});

	it("offers only the configured statuses for a task", async () => {
		serveStatuses();
		const container = await renderModal({
			id: "TASK-1",
			title: "Ordinary task",
			status: "To Do",
			assignee: [],
			labels: [],
			dependencies: [],
			createdDate: "2026-08-15 10:00",
		});

		const { options, selected, disabled } = statusField(container);
		expect(options).toEqual(["To Do", "In Progress", "Done"]);
		expect(selected).toBe("To Do");
		expect(disabled).toBe(false);
	});
});
