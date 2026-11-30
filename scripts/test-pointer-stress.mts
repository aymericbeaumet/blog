import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { captureWorker, nativeAssertions } from './test-markdown.mts';
import { withBacklog } from './worker-backlog.mts';

export async function testPointerStress(browser: Browser, base: string) {
	const context = await browser.newContext({
		viewport: { width: 1390, height: 900 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	});
	try {
		const page = await context.newPage();
		await page.addInitScript(captureWorker);
		await page.goto(base);
		await page.waitForFunction(() =>
			document.activeElement?.matches('body.editing #nvim-host textarea'),
		);
		const lua = nativeAssertions(page);
		const grid = page.locator('.nvim-grid');
		for (const label of ['Beside', 'gors.md', 'squeeze.md']) {
			const point = await gridPoint(page, label);
			const filename = label === 'Beside' ? 'README.md' : label;
			const [download] = await Promise.all([
				page.waitForEvent('download', { timeout: 5000 }),
				withBacklog(page, async () => {
					await page.mouse.click(...point, { button: 'right' });
					if (label === 'gors.md') await page.mouse.click(...point, { button: 'right' });
					await page.keyboard.type('download');
					await page.keyboard.press('Enter');
				}),
			]);
			assert.equal(download.suggestedFilename(), filename);
			assert.deepEqual(
				await lua(`local changed = {}
				for _, b in ipairs(vim.fn.getbufinfo({bufmodified=1})) do
					if vim.bo[b.bufnr].buftype == '' then changed[#changed+1] = b.name end
				end
				return changed`),
				[],
			);
		}
		const files = ['gors', 'learn', 'pimp', 'squeeze'];
		async function openFinder() {
			await page.keyboard.press('Control+k');
			await expect(grid).toContainText('click to open');
			await expect
				.poll(() =>
					lua(`if vim.bo.filetype ~= 'TelescopePrompt' then return end
					local p = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
					return p and p.manager and p:_get_prompt() == '' and p.manager:num_results() > 0`),
				)
				.toBe(true);
			return Promise.all(
				files.map(async (file) => {
					const entry = grid
						.locator('[data-entry]')
						.filter({ hasText: file + '.md' })
						.first();
					await entry.waitFor();
					const box = await entry.boundingBox();
					assert.ok(box);
					return [box.x + box.width / 2, box.y + box.height / 2] as const;
				}),
			);
		}
		await openFinder();
		const target = await lua<string>(`
			local p = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
			local entries = {}
			for entry in p.manager:iter() do table.insert(entries, entry.value) end
			vim.g.preview_syntax_loads = 0
			vim.api.nvim_create_autocmd('SourcePost', {pattern='*/vim-markdown/syntax/markdown.vim',
				callback=function() vim.g.preview_syntax_loads = vim.g.preview_syntax_loads + 1 end})
			return entries[4]
		`);
		await withBacklog(page, async () => {
			for (const key of ['n', 'n', 'n', 'n', 'p']) await page.keyboard.press('Control+' + key);
		});
		const previewSelection = () =>
			lua(`
			local p = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
			if not p or not p.preview_win or not p:get_selection() then return end
			local buf = vim.api.nvim_win_get_buf(p.preview_win)
			local path = p:get_selection().value
			local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
			return {path, vim.b[buf].workspace_preview, vim.deep_equal(lines, vim.fn.readfile(vim.env.HOME .. '/' .. path))}
		`);
		await expect.poll(previewSelection).toEqual([target, target, true]);
		assert.equal(
			await lua('return vim.g.preview_syntax_loads'),
			0,
			'Moving through Markdown results reuses their syntax',
		);
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(base + '/' + target);
		await openFinder();
		const adjacent = () =>
			lua<[string, number]>(`
			local p = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
			if not p or not p.manager then return end
			local previous
			for e in p.manager:iter() do
				if previous and previous.value:match('%.md$') and e.value:match('^assets/') then
					return {previous.value, previous.index}
				end
				previous = e
			end
		`);
		let result: [string, number];
		await expect.poll(async () => (result = await adjacent())).toBeTruthy();
		const [markdown, entry] = result;
		await grid.locator(`[data-entry="${entry}"]`).first().hover();
		await expect.poll(previewSelection).toEqual([markdown, markdown, true]);
		// The attachment opens a fresh preview buffer. A queued swap must not
		// replace the Markdown preview after the selection has already returned.
		await withBacklog(page, async () => {
			await page.keyboard.press('Control+n');
			await page.keyboard.press('Control+p');
		});
		await lua('return true');
		await expect.poll(previewSelection).toEqual([markdown, markdown, true]);
		await page.keyboard.press('Escape');
		for (const [turn, name] of files.entries()) {
			const points = await openFinder();
			await withBacklog(page, async () => {
				for (let step = 1; step <= files.length; step++) {
					await page.mouse.move(...points[(turn + step) % files.length]);
					if (step === 2) await page.keyboard.press('ArrowUp');
				}
				if (turn === 1) await page.keyboard.press('ArrowDown');
				await page.keyboard.press('Enter');
			});
			const expected = turn === 1 ? files[turn + 1] : name;
			await expect(page).toHaveURL(base + '/projects/' + expected + '.md');
			await expect.poll(() => lua('return vim.bo.filetype')).toBe('markdown');
		}
		// A visitor can dismiss a search and start another before either
		// prompt has painted. Each query belongs to the picker that opened it.
		for (const name of files) {
			await withBacklog(page, async () => {
				await page.keyboard.press('Control+k');
				await page.keyboard.type('README');
				await page.keyboard.press('Escape');
				await page.keyboard.press('Control+k');
				await page.keyboard.type(name);
				await page.keyboard.press('Enter');
			});
			await expect(page).toHaveURL(base + '/projects/' + name + '.md');
			await expect.poll(() => lua('return vim.bo.filetype')).toBe('markdown');
		}
		for (const [turn, name] of files.entries()) {
			const points = await openFinder();
			const before = page.url();
			const missing = 'zzz';
			// The old result is still painted when clicked. By the time native
			// input catches up, that result no longer matches the search.
			await withBacklog(page, async () => {
				await page.keyboard.type(missing);
				await page.mouse.click(...points[turn]);
				await page.keyboard.press('Enter');
			});
			await expect
				.poll(() =>
					lua(`if vim.bo.filetype ~= 'TelescopePrompt' then return end
				local p = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
				return {p:_get_prompt(), p.manager:num_results()}`),
				)
				.toEqual([missing, 0]);
			assert.equal(page.url(), before);
			for (const _ of missing) await page.keyboard.press('Backspace');
			await page.keyboard.type(name + 'x');
			await page.keyboard.press('Backspace');
			await page.keyboard.press('Enter');
			await expect(page).toHaveURL(base + '/projects/' + name + '.md');
			await expect.poll(() => lua('return vim.bo.filetype')).toBe('markdown');
		}
		// The document has no action menu in Insert mode. A secondary press
		// followed by more typing must leave that text in the current buffer.
		const body = await gridPoint(page, 'Squeeze');
		await page.keyboard.press('i');
		await expect.poll(() => lua('return vim.api.nvim_get_mode().mode')).toBe('i');
		await withBacklog(page, async () => {
			await page.mouse.click(...body, { button: 'right' });
			await page.keyboard.type('still editing');
		});
		await expect
			.poll(() => lua('return vim.api.nvim_get_current_line()'))
			.toContain('still editing');
		console.log(
			'Context-menu downloads, finder hover and keyboard ordering, and stale-result recovery passed under worker backlogs.',
		);
	} finally {
		await context.close();
	}
}
