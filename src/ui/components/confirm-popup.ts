import type { ScreenInterface } from "neo-neo-bblessed";
import { scrollablebox } from "neo-neo-bblessed";
import { createPopupChrome } from "./filter-popup.ts";

export async function openConfirmPopup(options: {
	screen: ScreenInterface;
	title: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
}): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		let settled = false;
		const { popup, close } = createPopupChrome({
			screen: options.screen,
			title: options.title,
			helpText: " {cyan-fg}[Enter/y]{/} Yes | {cyan-fg}[Esc/n]{/} No",
			width: options.message.length > 70 ? 64 : 40,
			height: options.message.length > 70 ? 13 : 10,
		});

		const content = scrollablebox({
			scrollable: true,
			keys: true,
			mouse: true,
			alwaysScroll: true,
			parent: popup,
			top: 0,
			left: 1,
			right: 1,
			bottom: 2,
			align: "center",
			content: options.message,
			tags: true,
		});

		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			content.destroy();
			close();
			options.screen.render();
			resolve(value);
		};

		const scrollable = content as unknown as { scroll: (offset: number) => void };
		popup.key(["up"], () => {
			scrollable.scroll(-1);
			options.screen.render();
		});
		popup.key(["down"], () => {
			scrollable.scroll(1);
			options.screen.render();
		});
		popup.key(["escape", "n", "N"], () => {
			finish(false);
			return false;
		});

		popup.key(["enter", "y", "Y"], () => {
			finish(true);
			return false;
		});

		setImmediate(() => {
			popup.focus();
			options.screen.render();
		});
	});
}
