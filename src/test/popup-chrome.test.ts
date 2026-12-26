import { describe, expect, it } from "bun:test";
import { openConfirmPopup } from "../ui/components/confirm-popup.ts";
import { createTaskPopup } from "../ui/task-viewer-with-search.ts";
import { createScreen } from "../ui/tui.ts";

type TestWidget = {
	options?: { label?: string };
	width?: number;
	height?: number;
	aleft?: number;
	atop?: number;
	emit?: (event: string, ...args: unknown[]) => void;
};

function pressKey(widget: TestWidget | undefined, name: string, ch = ""): void {
	const key = { name, full: name, shift: false };
	widget?.emit?.("keypress", ch, key);
	widget?.emit?.(`key ${name}`, ch, key);
}

describe("popup chrome", () => {
	for (const key of ["q", "C-c", "escape"])
		it(`dismisses a focused task with ${key} after a title click`, async () => {
			const screen = createScreen({ smartCSR: false });
			const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
			try {
				if (!process.stdout.isTTY) Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
				const task = await createTaskPopup(screen, {
					id: "TASK-1",
					title: "Click me",
					createdDate: "2026-01-01",
					status: "To Do",
					labels: [],
					dependencies: [],
					assignee: [],
				});
				if (!task) throw new Error("missing popup");
				await new Promise<void>((resolve) => setImmediate(resolve));
				(task.popup as TestWidget).emit?.("click", { x: 1, y: 1 });
				expect(screen.focused === task.contentArea).toBe(true);
				pressKey(task.contentArea as TestWidget, key);
				expect((screen as unknown as { children: unknown[] }).children.includes(task.popup)).toBe(false);
			} finally {
				screen.destroy();
				if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
				else Reflect.deleteProperty(process.stdout, "isTTY");
			}
		});
	it("keeps a popup larger than the terminal inside the screen", async () => {
		const screen = createScreen({ smartCSR: false });
		Object.defineProperty(screen, "width", { configurable: true, value: 30, writable: true });
		Object.defineProperty(screen, "height", { configurable: true, value: 8, writable: true });
		try {
			// The confirm popup asks for a fixed 40x10, which does not fit a 30x8 terminal. Without
			// clamping, blessed centers it at a negative offset and its help row falls off-screen.
			const answer = openConfirmPopup({
				screen,
				title: "Archive task",
				message: "Archive TASK-1?",
			});
			await new Promise<void>((resolve) => setImmediate(resolve));
			await new Promise<void>((resolve) => setImmediate(resolve));

			const popup = (screen as unknown as { children: TestWidget[] }).children.find(
				(child) => child.options?.label === " Archive task ",
			);
			expect(popup).toBeDefined();
			expect(popup?.height).toBeLessThanOrEqual(8);
			expect(popup?.width).toBeLessThanOrEqual(30);
			expect(popup?.atop).toBeGreaterThanOrEqual(0);
			expect(popup?.aleft).toBeGreaterThanOrEqual(0);

			pressKey((screen as unknown as { focused?: TestWidget }).focused, "escape", "\x1b");
			expect(await answer).toBe(false);
		} finally {
			screen.destroy();
		}
	});
});
