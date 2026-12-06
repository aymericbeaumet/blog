import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

const note = 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md';
const productivity = 'notes/2022-08-19-developers-please-nurture-your-coding-experience.md';
const browserify = 'notes/2014-10-12-properly-shim-angularjs-applications-using-browserify.md';
const talk = 'talks/2018-11-20-automatic-persisted-queries-why-does-it-matter.md';

async function browseTagIndex(browser: Browser, base: string) {
	for (const editor of [false, true]) {
		const context = await browser.newContext({
			javaScriptEnabled: editor,
			viewport: { width: 1480, height: 940 },
			reducedMotion: 'reduce',
		});
		try {
			const page = await context.newPage();
			if (editor) await page.addInitScript(captureWorker);
			const mode = editor ? 'neovim' : 'apache';
			const at = (path: string) =>
				expect(page).toHaveURL(
					(url) =>
						url.pathname.replace(/\/$/, '') === path && url.searchParams.get('mode') === mode,
				);
			await page.goto(base + '/tags/?mode=' + mode);
			const select = (name: string, gridSelector: string) =>
				editor ? page.locator(gridSelector).first() : page.getByRole('link', { name, exact: true });
			await select('TAGS.md', '.nvim-tree-entry[title="~aymeric/tags/TAGS.md"]').click();
			await at('/tags/TAGS.md');
			await select('git', '.nvim-link[title="/tags/git/"]').click();
			await at('/tags/git');
			await select(
				'Faster git clones with sparse checkouts',
				'.nvim-link[title="../' + note + '"]',
			).click();
			await at('/' + note);
			await select('#performance', '.nvim-tag[title="/tags/performance/"]').click();
			await at('/tags/performance');
			await page.goBack();
			await at('/' + note);
			await page.goBack();
			await at('/tags/git');
			if (editor) {
				const native = nativeAssertions(page);
				await page.goto(base + '/tags/angularjs/?mode=neovim');
				const selectedTopic = (slug: string) =>
					expect
						.poll(() =>
							native<[string, string, boolean]>(
								`local tree = require('nvim-tree.api').tree
					local win = tree.winid()
					if not win then return {} end
					local node = vim.api.nvim_win_call(win, tree.get_node_under_cursor)
					return {node and node.name or '', vim.b.workspace_page or '', vim.bo.modifiable}`,
							),
						)
						.toEqual([slug + '.md', 'tags/' + slug + '.md', false]);
				await page.locator('body.editing .nvim-grid').waitFor();
				await selectedTopic('angularjs');
				await page.locator('.nvim-tree-entry[title="~aymeric/tags/browserify.md"]').first().click();
				await at('/tags/browserify');
				await selectedTopic('browserify');
				await page.goBack();
				await at('/tags/angularjs');
				await selectedTopic('angularjs');
				await native("vim.cmd('edit ~/tags/git.md')");
				await at('/tags/git');
				await selectedTopic('git');
				assert.equal(await native('return vim.fn.getline(1)'), '# Posts tagged git');
			}
		} finally {
			await context.close();
		}
	}
}

export async function testTags(browser: Browser, base: string) {
	await browseTagIndex(browser, base);
	for (const mobile of [false, true]) {
		const url = (path = '') => base + '/' + path + (mobile ? '?mode=neovim' : '');
		const context = await browser.newContext({
			viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
			hasTouch: mobile,
			reducedMotion: 'reduce',
		});
		try {
			const page = await context.newPage();
			await page.addInitScript(captureWorker);
			const native = nativeAssertions(page);
			await page.addInitScript(() => {
				localStorage.setItem(
					'aymeric.nvim.file.v1/lab.md',
					[
						'---',
						'title: Experiment',
						'tags: ["performance, tuning", performance, browserify]',
						'---',
						'',
						'## Calibration',
						'',
						'A lab fixture.',
						'',
						'```go',
						'func run() {}',
						'```',
					].join('\n'),
				);
				localStorage.setItem(
					'aymeric.nvim.file.v1/other.md',
					'---\ntitle: Other\ntags: [performance-tuning]\n---\n',
				);
			});
			await page.goto(url());
			await page.waitForFunction(() => document.activeElement?.matches('.nvim-grid textarea'));
			await page.keyboard.press(mobile ? 'Meta+k' : 'Control+k');
			await page.keyboard.type('gors');
			await page.keyboard.press('Enter');
			await page.waitForURL(url('projects/gors.md'), { timeout: 8000 });
			assert.deepEqual(
				await native(
					"local b=vim.fn.bufnr(vim.env.HOME..'/README.md'); return {vim.bo[b].modified,vim.api.nvim_buf_get_lines(b,0,1,false)[1]}",
				),
				[false, '# Aymeric Beaumet'],
			);

			await page.goto(url(note));
			await page.locator('body.editing .nvim-grid textarea').waitFor();
			const grid = page.locator('.nvim-grid');
			const tag = (label: string) =>
				grid
					.locator('.nvim-tag')
					.filter({ hasText: new RegExp('^\\s*' + label + '\\s*$') })
					.first();
			const visible = tag('#performance');
			await expect(visible).toBeVisible();
			if (mobile) await visible.tap();
			else await visible.click();
			await page.waitForURL(url('tags/performance/'));
			await expect(grid).toContainText('Posts tagged performance');
			await grid.locator(`.nvim-link[title="../${talk}"]`).first().click();
			await page.waitForURL(url(talk));
			await native("require('blog_workspace').open(...)", note);
			await expect(grid).toContainText('Faster git clones');

			// Unpublished local tags fall back to Telescope tag search.
			await native("require('blog_workspace').open('lab.md')");
			const localTag = tag('#performance, tuning');
			await expect(localTag).toBeVisible();
			if (mobile) await localTag.tap();
			else await localTag.click();
			await expect.poll(() => native('return vim.bo.filetype')).toBe('TelescopePrompt');
			await page.keyboard.press('Escape');
			await native("require('blog_workspace').open(...)", note);
			await expect(grid).toContainText('Faster git clones');

			const findTag = async (label: string) => {
				await native("require('blog_workspace').find_tag(...)", label.replace(/^#/, ''));
				await expect.poll(() => native('return vim.bo.filetype')).toBe('TelescopePrompt');
			};
			const info = () =>
				native<{
					prompt: string;
					paths: string[];
					display: string[];
					left: number;
					right: number;
					resultCol: number;
					previewCol: number;
					preview: string[];
				}>(`
				local p=require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
				local display, paths={},{}
				for e in p.manager:iter() do table.insert(paths,e.value);table.insert(display,e.display) end
				local buf=vim.api.nvim_win_get_buf(p.preview_win)
				return {prompt=p:_get_prompt(),paths=paths,display=display,left=vim.api.nvim_win_get_width(p.results_win),right=vim.api.nvim_win_get_width(p.preview_win),
					resultCol=vim.fn.getwininfo(p.results_win)[1].wincol, previewCol=vim.fn.getwininfo(p.preview_win)[1].wincol,
					preview=vim.api.nvim_buf_get_lines(buf,0,-1,false)}
			`);
			const paths = async () => (await info()).paths.sort();
			const previewMatches = async () => {
				const bounds = await native<number[]>(`
					local p=require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf())
					local i=vim.fn.getwininfo(p.preview_win)[1]
					return {i.wincol-1,i.winrow-1,i.width,i.height,vim.o.columns,vim.o.lines}
				`);
				return grid.locator('[aria-hidden] > div > span').evaluateAll(
					(spans, [col, row, width, height, columns, lines]) =>
						spans
							.filter((span) => {
								const rect = span.getBoundingClientRect();
								const x = (rect.x * columns) / innerWidth + 0.5,
									y = (rect.y * lines) / innerHeight + 0.5;
								return (
									x >= col &&
									x < col + width &&
									y >= row &&
									y < row + height &&
									getComputedStyle(span).backgroundColor === 'rgb(85, 51, 83)'
								);
							})
							.map((span) => span.textContent)
							.join(''),
					bounds,
				);
			};
			if (!mobile) {
				await native("require('blog_workspace').open(...)", productivity);
				const title = grid
					.locator('[aria-hidden] > div > span')
					.filter({ hasText: 'Developers, please nurture your coding experience' })
					.first();
				await expect(title).toBeVisible();
				const articleTitleBounds = await title.boundingBox();
				await findTag('#productivity');
				await expect.poll(previewMatches).toBe('#productivity');
				assert.deepEqual(await title.boundingBox(), articleTitleBounds);
				await page.keyboard.press('Control+n');
				await expect
					.poll(async () => (await info()).preview.join('\n'))
					.toContain('Pimp: a shell-agnostic');
				await expect.poll(previewMatches).toBe('#productivity');
				await page.keyboard.press('Escape');
				await expect(grid).not.toContainText('Find a file');
				assert.deepEqual(await title.boundingBox(), articleTitleBounds);
			}
			await native("require('blog_workspace').open(...)", browserify);
			await findTag('#browserify');
			await expect.poll(async () => (await info()).prompt).toBe('#browserify');
			await expect.poll(paths).toEqual(['lab.md', browserify]);
			const clicked = (await info()).paths;
			await page.keyboard.press('Escape');
			await page.keyboard.press(mobile ? 'Control+k' : 'Meta+k');
			await page.keyboard.type('#browserify');
			await expect.poll(() => native('return vim.bo.filetype')).toBe('TelescopePrompt');
			await expect.poll(async () => (await info()).paths).toEqual(clicked);
			await expect.poll(previewMatches).toBe('#browserify');
			for (const _ of 'browserify') await page.keyboard.press('Backspace');
			await page.keyboard.type('performance');
			await expect.poll(paths).toEqual(['lab.md', note, talk]);
			for (const _ of 'performance') await page.keyboard.press('Backspace');
			await page.keyboard.type('"performance, tuning"');
			await expect.poll(paths).toEqual(['lab.md']);
			if (!mobile) await expect.poll(previewMatches).toBe('#performance, tuning');
			for (const _ of '#"performance, tuning"') await page.keyboard.press('Backspace');
			await page.keyboard.type('gors');
			await expect.poll(async () => (await info()).paths[0]).toBe('projects/gors.md');
			await page.keyboard.press('Escape');
			await native("require('blog_workspace').open(...)", note);
			await findTag('#performance');
			await expect.poll(paths).toEqual(['lab.md', note, talk]);
			const results = await info();
			assert.deepEqual(
				results.display.sort(),
				['lab.md', note.split('/').pop(), talk.split('/').pop()].sort(),
			);
			assert.ok(
				Math.abs(results.left - results.right) <= 1 && results.resultCol < results.previewCol,
			);
			await expect.poll(async () => (await info()).preview.join('\n')).toContain('tags:');
			// Sample the cells that Neovim actually painted in each window.
			const cellStyles = async (preview: boolean) => {
				const coords = await native<number[][]>(
					`
					local win=vim.api.nvim_get_current_win()
					if ... then
						local picker=require('telescope.actions.state').get_current_picker(vim.api.nvim_win_get_buf(win))
						if not picker or not picker.preview_win or not vim.api.nvim_win_is_valid(picker.preview_win) then return {} end
						win=picker.preview_win
					end
					return vim.api.nvim_win_call(win,function()
						local cells={}
						for _,term in ipairs({'Calibration','func run','lab fixture'}) do
							local pos=vim.fn.searchpos(term,'nw')
							local cell=vim.fn.screenpos(win,pos[1],pos[2])
							table.insert(cells,{cell.row,cell.col,vim.o.lines,vim.o.columns})
						end
						return cells
					end)`,
					preview,
				);
				return page.evaluate(
					(positions) =>
						positions.map(([row, col, rows, cols]) => {
							if (!row || !col) return [];
							const cell = document.elementFromPoint(
								((col - 0.5) * innerWidth) / cols,
								((row - 0.5) * innerHeight) / rows,
							);
							const css = getComputedStyle(cell);
							let background = css.backgroundColor;
							for (
								let parent = cell.parentElement;
								parent && background === 'rgba(0, 0, 0, 0)';
								parent = parent.parentElement
							) {
								background = getComputedStyle(parent).backgroundColor;
							}
							return [css.color, background, css.fontWeight];
						}),
					coords,
				);
			};
			let documentStyles: string[][];
			if (!mobile) {
				await page.keyboard.type(' lab');
				await expect.poll(async () => (await info()).preview.join('\n')).toContain('func run()');
				await expect
					.poll(async () => (await cellStyles(true))[2]?.slice(0, 2))
					.toEqual(['rgb(255, 209, 255)', 'rgb(85, 51, 83)']);
				const rendered = await cellStyles(true);
				assert.notDeepEqual(
					rendered[0],
					rendered[1],
					'Headings and Go keywords retain distinct syntax.',
				);

				const highlighted = grid
					.locator('div:has(> [data-entry])')
					.filter({ hasText: '› lab.md' })
					.locator(':scope > [data-entry]');
				const cells = await highlighted.evaluateAll((spans) =>
					spans.flatMap((span) =>
						[...span.textContent].map((char) => ({ char, color: getComputedStyle(span).color })),
					),
				);
				const start = cells.findIndex((cell) => cell.char === 'l');
				assert.equal(
					cells
						.slice(start, start + 6)
						.map((cell) => cell.char)
						.join(''),
					'lab.md',
				);
				assert.ok(cells.slice(start, start + 3).every((cell) => cell.color === rendered[2][0]));
				assert.notEqual(cells[start + 3].color, rendered[2][0]);
				await page.keyboard.press('Enter');
				await expect.poll(() => native('return vim.api.nvim_buf_get_name(0)')).toMatch(/lab\.md$/);
				await expect
					.poll(async () => (await cellStyles(false)).slice(0, 2))
					.toEqual(rendered.slice(0, 2));
				documentStyles = rendered.slice(0, 2);
				await native("require('blog_workspace').open(...)", note);
				await expect(grid).toContainText('Faster git clones with sparse checkouts');
				await findTag('#performance');
			}

			await page.keyboard.type(' automatic');
			await expect
				.poll(async () => (await info()).preview.join('\n'))
				.toContain('Automatic Persisted Queries');
			await page.keyboard.press('Enter');
			await page.waitForURL(url(talk));
			await native("require('blog_workspace').open(...)", note);
			await page.waitForURL(url(note));
			await page.keyboard.type(':FindTag performance');
			await page.keyboard.press('Enter');
			await expect.poll(() => native('return vim.bo.filetype')).toBe('TelescopePrompt');
			await expect.poll(async () => (await info()).prompt).toBe('#performance');
			await page.keyboard.press('Escape');
			await native("vim.cmd('normal! Gzt')");
			await findTag('#performance');
			const tagPrompt = await native<number>('return vim.api.nvim_get_current_buf()');
			await page.keyboard.press('Escape');
			await page.keyboard.press('Control+k');
			await expect
				.poll(() =>
					native(
						`
				local buf=vim.api.nvim_get_current_buf()
				if buf == ... or vim.bo.filetype ~= 'TelescopePrompt' then return false end
				local p=require('telescope.actions.state').get_current_picker(buf)
				return p and p.manager and p:_get_prompt() == ''
			`,
						tagPrompt,
					),
				)
				.toBe(true);
			if (!mobile) {
				await page.keyboard.type('lab');
				await expect.poll(async () => (await cellStyles(true)).slice(0, 2)).toEqual(documentStyles);
				await expect.poll(async () => (await cellStyles(true))[2][0]).toBe('rgb(255, 209, 255)');
				for (let n = 0; n < 3; n++) await page.keyboard.press('Backspace');
			}
			await page.keyboard.type('gors');
			await expect.poll(async () => (await info()).preview.join('\n')).toContain('Go compiler');
			// One click or tap opens a result.
			const point = await gridPoint(page, '› gors.md');
			if (mobile) await page.touchscreen.tap(...point);
			else await page.mouse.click(...point);
			await page.waitForURL(url('projects/gors.md'));
		} finally {
			await context.close();
		}
	}
	console.log(
		'Tag filtering, local file previews and side-by-side Telescope results passed on desktop and phone.',
	);
}
