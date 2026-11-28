import type { Page } from 'playwright';

export async function gridPoint(
	page: Page,
	text: string,
	status = false,
): Promise<[number, number]> {
	const location = await page.waitForFunction(
		({ text, status }) => {
			const grid = document.querySelector<HTMLElement>('.nvim-grid');
			const rows = [...grid.querySelectorAll(':scope > div[aria-hidden=true] > div')];
			// A resize can produce intermediate grids before Neovim reflows its statusline.
			const height = grid.querySelector(':scope > span').getBoundingClientRect().height;
			if (status && rows.length !== Math.floor(grid.clientHeight / height)) return;
			for (const row of status ? rows.slice(-2).reverse() : rows) {
				const start = row.textContent.indexOf(text);
				if (start < 0) continue;
				// Neovim can split a label into differently highlighted text nodes.
				let column = start + Math.floor(text.length / 2);
				const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
				for (let current; (current = walker.nextNode());) {
					const node = current as Text;
					if (column < node.length) {
						const range = document.createRange();
						range.setStart(node, column);
						range.setEnd(node, column + 1);
						const cell = range.getBoundingClientRect();
						const x = cell.x + cell.width / 2;
						const y = cell.y + cell.height / 2;
						if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return;
						return [x, y];
					}
					column -= node.length;
				}
			}
		},
		{ text, status },
		{ timeout: 5000 },
	);
	const [x, y] = await location.jsonValue();
	return [x, y];
}
