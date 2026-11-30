import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';
import { stressRandom } from './stress-random.mts';

// screenstring is Neovim's own cell buffer. It gives us an oracle independent
// of how the web grid applies incremental scrolls and joins highlight spans.
const nativeRows = `
	vim.cmd('redraw')
	local rows = {}
	for row = 1, vim.api.nvim_win_get_height(0) do
		local cells = {}
		for col = 1, vim.o.columns do cells[col] = vim.fn.screenstring(row, col) end
		rows[row] = table.concat(cells)
	end
	return rows
`;

export async function testGridStress(browser: Browser, base: string) {
	const seed = 0x6a1d;
	const replacements = ['Ω', '', 'wide 界', 'e\u0301', '\t🙂', 'abcd'.repeat(42)];
	const motions = ['zt', 'zb', 'zz'];
	for (const width of [390, 1060]) {
		const random = stressRandom(seed);
		const context = await browser.newContext({
			viewport: { width, height: 640 },
			reducedMotion: 'reduce',
		});
		try {
			const page = await context.newPage();
			await page.addInitScript(captureWorker);
			await page.goto(base + '/README.md/?mode=neovim');
			await page.locator('body.editing .nvim-grid textarea').waitFor();
			const lua = nativeAssertions(page);
			const lines = Array.from(
				{ length: 96 },
				(_, i) => i + ' ' + 'a界e\u0301🙂 Ω\t'.repeat(i % 7),
			);
			await lua(
				`
				vim.cmd('only!')
				vim.cmd('enew!')
				vim.bo.buftype = 'nofile'
				vim.wo.wrap = false
				vim.wo.smoothscroll = false
				vim.wo.list = false
				vim.api.nvim_buf_set_lines(0, 0, -1, false, ...)
			`,
				lines,
			);
			for (let step = 0; step < 42; step++) {
				const row = random(lines.length);
				const action = step % 7;
				const command = motions[random(motions.length)];
				const replacement = replacements[random(replacements.length)];
				const expected = await lua<string[]>(
					`
					local row, action, command, replacement = ...
					if action == 0 then
						vim.api.nvim_buf_set_lines(0, row, row + 1, false, {replacement})
					elseif action == 1 then
						vim.wo.wrap = not vim.wo.wrap
					elseif action == 2 then
						vim.cmd('normal! 3' .. string.char(5))
					elseif action == 3 then
						vim.cmd('normal! 2' .. string.char(25))
					elseif action == 4 then
						vim.api.nvim_set_current_line(replacement)
					elseif action == 5 then
						vim.cmd('normal! $')
					else
						vim.api.nvim_win_set_cursor(0, {row + 1, 0})
						vim.cmd('normal! ' .. command)
					end
					` + nativeRows,
					row,
					action,
					command,
					replacement,
				);
				await expect
					.poll(
						async () => {
							const actual = await page
								.locator('.nvim-grid > [aria-hidden] > div')
								.allTextContents();
							const mismatch = expected.findIndex((line, i) => actual[i] !== line);
							return mismatch === -1
								? null
								: { row: mismatch + 1, native: expected[mismatch], browser: actual[mismatch] };
						},
						{
							message:
								'Grid seed ' + seed + ', width ' + width + ', step ' + step + ', action ' + action,
							timeout: 3000,
						},
					)
					.toBeNull();
			}
		} finally {
			await context.close();
		}
	}
	console.log(
		'Grid stress passed for 84 native screen comparisons across phone and desktop widths.',
	);
}
