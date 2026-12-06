import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { encode } from '@msgpack/msgpack';
import type { Browser, Page } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { testPinnedHeadings } from './test-headings.mts';
import { testProseWrapping } from './test-wrapping.mts';

export function captureWorker() {
	const NativeWorker = Worker;
	window.Worker = class extends NativeWorker {
		constructor(url: URL | string, options?: WorkerOptions) {
			super(url, options);
			if (String(url).includes('/worker.')) Reflect.set(window, 'markdownWorker', this);
		}
	};
}
export function nativeAssertions(page: Page) {
	let sequence = 50000;
	return async function lua<T>(code: string, ...args: unknown[]): Promise<T> {
		const id = ++sequence;
		const bytes = [...encode([0, id, 'nvim_exec_lua', [code, args]])];
		return page.evaluate(
			({ bytes, id }) =>
				new Promise<T>((resolve, reject) => {
					const worker: Worker = Reflect.get(window, 'markdownWorker');
					const onResponse = ({ data }: MessageEvent) => {
						if (data.type !== 'rpc-response' || data.msgid !== id) return;
						worker.removeEventListener('message', onResponse);
						clearTimeout(timer);
						if (data.error) reject(new Error(String(data.error)));
						else resolve(data.result);
					};
					const timer = setTimeout(() => {
						worker.removeEventListener('message', onResponse);
						reject(new Error('Neovim did not answer the Markdown assertion'));
					}, 5000);
					worker.addEventListener('message', onResponse);
					worker.postMessage({ type: 'stdin', chunk: Uint8Array.from(bytes) });
				}),
			{ bytes, id },
		);
	};
}
export async function expectArticleCentered(page: Page, paneOnly = false) {
	const rule = page
		.locator('.nvim-grid span')
		.filter({ hasText: /^─{20,}$/ })
		.first();
	await expect
		.poll(
			() =>
				rule.evaluate((el, paneOnly) => {
					const box = el.getBoundingClientRect();
					const divider = document.querySelector('.nvim-divider')?.getBoundingClientRect();
					const treeRight = divider && divider.height > divider.width ? divider.right : 0;
					const cell = box.width / el.textContent.length;
					if (!paneOnly) {
						const gutter = 4 * cell;
						const idealLeft = (innerWidth - box.width) / 2;
						// When the viewport is wide enough to clear the default explorer,
						// the rendered Markdown is centered on the full page.
						if (idealLeft >= treeRight + gutter) {
							return Math.abs(box.left - (innerWidth - box.right)) / cell;
						}
						// When the explorer reaches past page center, keep the column
						// flush against the explorer gutter without overlapping it.
						return Math.abs(box.left - (treeRight + gutter)) / cell;
					}
					const outline = [...document.querySelectorAll('.nvim-link[title^="#"]')]
						.map((link) => link.getBoundingClientRect().left)
						.filter((x) => x >= box.right);
					const right = Math.min(innerWidth, ...outline);
					return Math.abs(box.left - treeRight - (right - box.right)) / cell;
				}, paneOnly),
			{
				message: paneOnly
					? 'Both sides of the article have equal space in the remaining pane, within one grid cell.'
					: 'The article is centered on the full page, within one grid cell.',
			},
		)
		.toBeLessThanOrEqual(1.1);
}
async function testPaneCenter(browser: Browser, base: string) {
	const page = await browser.newPage({
		viewport: { width: 1980, height: 1050 },
		reducedMotion: 'reduce',
	});
	try {
		await page.goto(base + '/README.md?mode=neovim');
		await page.locator('body.editing .nvim-grid textarea').waitFor();

		for (const file of [
			'notes/NOTES.md',
			'notes/2014-10-12-properly-shim-angularjs-applications-using-browserify.md',
			'notes/2022-08-19-developers-please-nurture-your-coding-experience.md',
			'talks/2018-11-20-automatic-persisted-queries-why-does-it-matter.md',
			'README.md',
		]) {
			await page.locator(`.nvim-tree-entry[title="~aymeric/${file}"]`).first().click();
			await expect(page).toHaveURL((url) => url.pathname === '/' + file);
			await expectArticleCentered(page);
			if (file.startsWith('talks/')) {
				const link = page.locator('.nvim-link[title="#attachments"]').first();
				const gap = await link.evaluate((outline) => {
					const rule = [...document.querySelectorAll('.nvim-grid span')].find((span) =>
						/^─{20,}$/.test(span.textContent),
					);
					const box = rule.getBoundingClientRect();
					const cell = box.width / rule.textContent.length;
					return (outline.getBoundingClientRect().left - box.right) / cell;
				});
				assert.ok(gap >= 5.9 && gap <= 8.1, `The talk outline is ${gap} cells from the prose`);
			}
		}
		// Shrink directly from a wide desktop, then visit the same width
		// again from a stacked phone layout. Both routes must fit the pane.
		for (const width of [1024, 390, 1024, 1751, 846, 1987]) {
			await page.setViewportSize({ width, height: 768 });
			await expectArticleCentered(page);
		}
	} finally {
		await page.close();
	}
}
export async function testMarkdown(browser: Browser, base: string) {
	await testPaneCenter(browser, base);
	const context = await browser.newContext({
		viewport: { width: 1480, height: 900 },
		reducedMotion: 'reduce',
	});
	try {
		const page = await context.newPage();
		// Send assertions through the worker's public Neovim RPC transport. No test
		// hooks or globals are added to the shipped editor.
		await page.addInitScript(() => {
			localStorage.setItem(
				'aymeric.nvim.file.v1/link-check.md',
				[
					'An [earlier](https://example.org/a/particularly/long/url) link before this wrapped [NextFile](README.md).',
					'',
					'Follow an abbreviated [Shortcut] reference.',
					'',
					'[Shortcut]: README.md',
				].join('\n'),
			);
		});
		await page.addInitScript(captureWorker);
		const lua = nativeAssertions(page);
		await page.goto(base);
		await page.locator('body.editing .nvim-grid textarea').waitFor();
		const viewportFilled = () =>
			page.waitForFunction(
				() => {
					const grid = document.querySelector<HTMLElement>('.nvim-grid');
					const rows = grid.querySelectorAll(':scope > [aria-hidden] > div');
					const status = rows[rows.length - 1];
					if (!status?.textContent.includes('~aymeric/')) return false;
					const edge = status.lastElementChild?.getBoundingClientRect();
					if (!edge) return false;
					return (
						Math.abs(edge.right - innerWidth) < 1.5 &&
						status.contains(
							document.elementFromPoint(innerWidth - 1, edge.top + edge.height / 2),
						) &&
						Math.abs(status.getBoundingClientRect().bottom - innerHeight) < 1.5
					);
				},
				undefined,
				{ timeout: 5000 },
			);
		await viewportFilled();
		const home = await readFile(new URL('../~aymeric/README.md', import.meta.url), 'utf8');
		assert.equal(
			await lua("return table.concat(vim.api.nvim_buf_get_lines(0,0,-1,false),'\\n')..'\\n'"),
			home,
		);
		const width = () =>
			lua<number>(
				'return vim.api.nvim_win_get_width(0)-vim.fn.getwininfo(vim.api.nvim_get_current_win())[1].textoff',
			);

		await expectArticleCentered(page);
		const topLink = page.locator('.nvim-link[title="#top"]').first();
		await expect(topLink).toHaveText('↑ Top');
		const outlineLink = page.locator('.nvim-link[title="#get-in-touch"]').first();
		await expect(outlineLink).toHaveText('Get in touch');
		const outlineRow = () =>
			outlineLink.evaluate((el) => {
				const box = el.getBoundingClientRect();
				return Math.round(box.y / box.height);
			});
		const initialRow = await outlineRow();
		await page.setViewportSize({ width: 1620, height: 900 });
		await expectArticleCentered(page);
		await expect.poll(outlineRow).toBe(initialRow);
		const topNode = await topLink.elementHandle();
		try {
			await outlineLink.click();
			await page.waitForURL('**/README.md#get-in-touch');
			await expect.poll(() => lua("return vim.fn.getline('.')")).toBe('## Get in touch');
			await topLink.click();
			await page.waitForURL((url) => url.pathname === '/README.md' && !url.hash);
			assert.equal(
				await topLink.evaluate((el, before) => el === before, topNode),
				true,
				'The outline link keeps its DOM node when prose spans on the same row change.',
			);
		} finally {
			await topNode?.dispose();
		}
		await expect
			.poll(() => lua<number>('return vim.fn.winsaveview().topline'))
			.toBeLessThanOrEqual(3);
		await page.goBack();
		await page.waitForURL('**/README.md#get-in-touch');
		await page.goBack();
		await page.waitForURL('**/README.md');
		await page.setViewportSize({ width: 1480, height: 900 });
		await viewportFilled();
		await lua("vim.cmd('normal! ggzt')");
		const titleAligned = () =>
			expect
				.poll(async () => {
					const rows = await page.locator('.nvim-grid > [aria-hidden] > div').allTextContents();
					const column = (text: string) => rows.find((row) => row.includes(text))?.indexOf(text);
					const title = column('Aymeric Beaumet');
					return title !== undefined && title === column('I’m a French');
				})
				.toBe(true);
		await titleAligned();
		const treeLink = page
			.locator('.nvim-grid .nvim-tree-entry[title="~aymeric/projects/gors.md"]')
			.filter({ hasText: 'gors.md' });
		await treeLink.hover();
		assert.equal(await treeLink.evaluate((el) => getComputedStyle(el).cursor), 'pointer');
		assert.notEqual(await treeLink.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
		const divider = page.locator('.nvim-grid .nvim-divider');
		await expect
			.poll(
				() =>
					divider.evaluateAll((spans) => {
						const positions = spans.map((span) => span.getBoundingClientRect());
						return (
							positions.length > 10 &&
							positions.every(
								(position, i) =>
									Math.abs(position.x - positions[0].x) < 1 &&
									(!i || Math.abs(position.y - positions[i - 1].bottom) < 1),
							)
						);
					}),
				{ message: 'The native tree has one continuous divider.' },
			)
			.toBe(true);
		const handle = await divider.nth(2).boundingBox();
		const startX = handle.x + handle.width / 2;
		const dragY = handle.y + handle.height / 2;
		const startWidth = await lua<number>(
			"return vim.api.nvim_win_get_width(require('nvim-tree.api').tree.winid())",
		);
		await page.mouse.move(startX, dragY);
		await expect(divider.first()).toHaveCSS('--divider-color', '#afb4bf');
		await page.mouse.down();
		await expect(page.locator('.nvim-grid')).toHaveAttribute('data-resizing', 'column');
		await page.mouse.move(startX + handle.width * 18, dragY, { steps: 70 });
		await page.mouse.up();
		await expect(page.locator('.nvim-grid')).not.toHaveAttribute('data-resizing');
		await page.waitForFunction(
			({ startX, cell }) => {
				const box = document.querySelector('.nvim-divider').getBoundingClientRect();
				return Math.abs(box.x + box.width / 2 - startX - cell * 18) < cell;
			},
			{ startX, cell: handle.width },
			{ timeout: 1000 },
		);
		// After the user resizes the explorer, full-page centering gives way to
		// centering within the remaining pane.
		await expectArticleCentered(page, true);
		await titleAligned();
		const columns = await lua<number>('return vim.o.columns');
		const dragTo = async (x: number, expectedWidth: number) => {
			const box = await divider.nth(2).boundingBox();
			await page.mouse.move(box.x + box.width / 2, dragY);
			await page.mouse.down();
			await page.mouse.move(x, dragY);
			await page.mouse.up();
			await expect
				.poll(() =>
					lua<number>("return vim.api.nvim_win_get_width(require('nvim-tree.api').tree.winid())"),
				)
				.toBe(expectedWidth);
			await titleAligned();
			await expectArticleCentered(page, true);
		};
		await dragTo(0, Math.ceil((columns - 1) / 5));
		await expectArticleCentered(page, true);
		await dragTo(page.viewportSize().width - 1, Math.floor(((columns - 1) * 2) / 5));
		await dragTo(startX + handle.width * 18, startWidth + 18);
		for (const width of [1100, 1480]) {
			await page.setViewportSize({ width, height: 900 });
			await viewportFilled();
			const [tree, available] = await lua<number[]>(`
				return {vim.api.nvim_win_get_width(require('nvim-tree.api').tree.winid()), vim.o.columns - 1}
			`);
			assert.ok(Math.abs(tree - ((startWidth + 18) / (columns - 1)) * available) <= 1);
			await titleAligned();
			await expectArticleCentered(page, true);
		}
		await lua("require('blog_workspace').toggle_tree()");
		await viewportFilled();
		await expectArticleCentered(page);
		assert.equal(await divider.count(), 0);
		await lua(
			"require('blog_workspace').toggle_tree(); require('blog_workspace').open('README.md')",
		);
		assert.equal(
			await lua<number>("return vim.api.nvim_win_get_width(require('nvim-tree.api').tree.winid())"),
			startWidth + 18,
		);
		const lines = await lua<string[]>(
			`vim.cmd('redraw!');local rows={};local win=vim.api.nvim_get_current_win();local rect=vim.fn.getwininfo(win)[1];local first=rect.wincol+rect.textoff;local y=vim.fn.screenpos(win,3,1).row;for row=y,vim.fn.screenpos(win,4,1).row-1 do local text='';for col=first,first+79 do text=text..vim.fn.screenstring(row,col) end;table.insert(rows,vim.trim(text)) end;return rows`,
		);
		const paragraph = home.split('\n')[2].replace('[Beside]', 'Beside');
		assert.equal(lines.join(' '), paragraph);
		assert.ok(
			lines[0].length >= 74 && lines[0].length <= 80,
			'The first visible line fills the reading column.',
		);
		assert.equal(
			await lua("return vim.api.nvim_get_hl(0,{name='BlogHomePath'}).underline or false"),
			false,
		);
		const statusRow = page.locator('.nvim-grid > [aria-hidden] > div').last();
		assert.doesNotMatch(await statusRow.textContent(), /\b(?:Directory|Dir)\s*$/);
		await page.locator('.nvim-grid textarea').focus();
		const pathColumn = (await statusRow.textContent()).indexOf('~aymeric/');
		const row = await statusRow.textContent();
		const modeField = row.split('│')[0];
		const progressField = row.split('│').at(-1);
		assert.equal(modeField.trim(), 'NORMAL');
		const edgePadding = modeField.match(/^ +/)[0];
		assert.equal(progressField, ' ' + progressField.trim().padStart(4) + edgePadding);
		assert.match(row, new RegExp(home.trimEnd().split('\n').length + ' lines │ markdown'));
		const checkCenter = (field: string) => {
			const leftPadding = field.length - field.trimStart().length;
			const rightPadding = field.length - field.trimEnd().length;
			assert.ok(Math.abs(leftPadding - rightPadding) <= 1, JSON.stringify(field));
		};
		checkCenter(modeField);
		for (const [key, label] of [
			['v', 'VISUAL'],
			['V', 'V-LINE'],
			['Control+v', 'V-BLOCK'],
			['i', 'INSERT'],
			['R', 'REPLACE'],
		]) {
			await page.keyboard.press(key);
			await expect
				.poll(async () => (await statusRow.textContent()).trimStart())
				.toMatch(new RegExp('^' + label + ' '));
			checkCenter((await statusRow.textContent()).split('│')[0]);
			assert.equal((await statusRow.textContent()).indexOf('~aymeric/'), pathColumn);
			await page.keyboard.press('Escape');
			await expect
				.poll(async () => (await statusRow.textContent()).trimStart())
				.toMatch(/^NORMAL /);
		}
		assert.equal(await lua("return vim.fn.exists(':Apache')"), 2);
		const gridText = () => page.locator('.nvim-grid > [aria-hidden]').innerText();
		assert.equal(await lua("return package.loaded['mini.clue'] == nil"), true);
		const shortcuts = async () => {
			await page.locator('.nvim-grid textarea').focus();
			await expect
				.poll(() => lua("return vim.fn.maparg('<Space>', 'n', false, true).nowait or 0"))
				.toBe(1);
			await page.keyboard.press('Space');
			await expect.poll(gridText).toContain('Toggle the explorer');
		};
		await shortcuts();
		assert.match(await gridText(), /Open compatibility view/);
		assert.match(await gridText(), /Go back/);
		await page.keyboard.press('Escape');
		await expect.poll(gridText).not.toContain('Toggle the explorer');
		await shortcuts();
		await page.keyboard.press('e');
		await expect.poll(() => lua("return require('nvim-tree.api').tree.is_visible()")).toBe(false);
		await shortcuts();
		await page.keyboard.press('e');
		await expect.poll(() => lua("return require('nvim-tree.api').tree.is_visible()")).toBe(true);
		await shortcuts();
		await page.keyboard.press('f');
		await expect
			.poll(() => lua("return vim.bo.filetype .. ':' .. vim.fn.mode()"))
			.toBe('TelescopePrompt:i');
		await page.keyboard.press('Escape');
		await expect
			.poll(() => lua("return vim.bo.filetype ~= 'TelescopePrompt' and vim.fn.mode() == 'n'"))
			.toBe(true);
		await lua("require('blog_workspace').open('README.md')");
		await lua("vim.cmd('normal! G'); vim.cmd('redraw!')");
		await expect.poll(gridText).not.toMatch(/Link references \(|\[Beside\]:|\[Squeeze\]:/);
		await page.locator('.nvim-grid textarea').focus();
		await page.keyboard.press('i');
		await expect.poll(gridText).toContain('[Squeeze]:');
		await page.keyboard.press('Escape');
		await lua("vim.cmd('normal! gg'); vim.cmd('redraw!')");
		await expect.poll(gridText).not.toContain('[Squeeze]:');
		const beside = page
			.locator('.nvim-grid span')
			.filter({ hasText: /^Beside$/ })
			.first();
		assert.equal(
			await beside.evaluate((el) => getComputedStyle(el).textDecorationLine),
			'underline',
		);
		for (const [path, summary] of [
			['projects/die2nite-enhancer.md', 'Active between 2013 and 2014  #javascript  #browser'],
			[
				'talks/2018-09-27-resilience-why-how-what.md',
				'September 27, 2018  27 min watch  #resilience  #nodejs  #french',
			],
		]) {
			await lua("require('blog_workspace').open(...)", path);
			await expect.poll(gridText).toContain(summary);
			await expect(statusRow).toContainText(
				path.startsWith('talks/')
					? /\d+ words │ 1 min read │ 27 min watch/
					: /\d+ words │ 1 min read/,
			);
		}
		const slug = 'faster-git-clones-with-sparse-checkouts';
		const note = 'notes/2022-07-23-' + slug + '.md';
		const noteUrl = await page.evaluate(async (path) => {
			const records = await (await fetch(document.body.dataset.catalog)).json();
			return records.find((item: { path: string }) => item.path === path).url;
		}, note);
		await lua("require('blog_workspace').open(...)", note);
		await page.waitForURL(base + noteUrl);
		const statusBeforeProgress = async () => {
			const row = await statusRow.textContent();
			return row.slice(0, row.lastIndexOf('│') + 1);
		};
		await expect(statusRow).toContainText(/\d+ words │ 4 min read │ \d+ lines │ markdown │ +0%  $/);
		const topStatus = await statusBeforeProgress();
		const documentWindow = await lua<number>(
			"vim.cmd('normal! 50%zz'); return vim.api.nvim_get_current_win()",
		);
		await expect(statusRow).toContainText(/markdown │ +[1-9]\d?%  $/);
		assert.equal(await statusBeforeProgress(), topStatus);
		const reading = await lua<string>('return BlogDocumentInfo()');
		await lua("require('nvim-tree.api').tree.focus()");
		await expect(statusRow).toContainText(reading);
		assert.equal(await lua('return BlogDocumentInfo()'), reading);
		await lua("vim.api.nvim_set_current_win(...); vim.cmd('normal! G')", documentWindow);
		await expect(statusRow).toContainText(/markdown │ 100%  $/);
		assert.equal(await statusBeforeProgress(), topStatus);
		await lua("vim.cmd('normal! ggzt')");
		await expect
			.poll(() => lua<number>('return (vim.b.mkd_included_filetypes or {}).sh or 0'), {
				message: 'The fenced shell syntax loads after the first Markdown frame.',
			})
			.toBe(1);
		const rows = page.locator('.nvim-grid > [aria-hidden] > div');
		const articleTitle = 'Faster git clones with sparse checkouts';
		assert.deepEqual(await lua('return {vim.wo.foldenable, vim.wo.foldcolumn}'), [false, '0']);
		await expect(rows.filter({ hasText: '#performance' })).toContainText('July 23, 2022  #git');
		await expect.poll(gridText).toContain(articleTitle);
		const descenderSpace = await page
			.locator('.nvim-article-title')
			.first()
			.evaluate((title) => {
				const baseline = document.createElement('span');
				baseline.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
				title.append(baseline);
				const style = getComputedStyle(title);
				const ctx = document.createElement('canvas').getContext('2d');
				ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
				const descent = ctx.measureText(title.textContent.trim()).actualBoundingBoxDescent;
				const space = title.getBoundingClientRect().bottom - baseline.getBoundingClientRect().top;
				baseline.remove();
				return space - descent;
			});
		assert.ok(descenderSpace >= 0, 'The title’s descenders fit above the next grid row.');
		await expect.poll(gridText).not.toContain('tags: [git, performance]');
		await lua("vim.cmd('normal! gg')");
		// A wide right margin accommodates a six-cell gap before the outline.
		await lua("require('blog_workspace').resize_tree('column', 0)");
		const articleSection = page.locator('.nvim-link[title="#shallow-clones"]').first();
		await expect(articleSection).toBeVisible();
		// Reaching the bottom of a scrollable document highlights the last outline heading.
		await lua("vim.cmd('normal! G')");
		await expect(statusRow).toContainText(/markdown │ 100%  $/);
		await expect(page.locator('.nvim-link[title="#conclusion"]').first()).toHaveCSS(
			'font-weight',
			'700',
		);
		await lua("vim.cmd('normal! ggzt')");
		await expect(page.locator('.nvim-link[title="#top"]').first()).toHaveCSS('font-weight', '700');
		// Interactive targets across tags, outline, explorer, and Telescope keep pointer cursors.
		const pointerIssues = await page.evaluate(() => {
			const targets = [
				...document.querySelectorAll(
					'.nvim-grid .nvim-tag, .nvim-grid .nvim-link[title^="#"], .nvim-grid .nvim-tree-entry, .nvim-grid .nvim-action',
				),
			];
			const issues: string[] = [];
			for (const el of targets) {
				const r = el.getBoundingClientRect();
				if (r.width <= 0 || r.height <= 0) continue;
				for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2]) {
					const hit = document.elementFromPoint(x, r.top + r.height / 2);
					if (!hit || getComputedStyle(hit).cursor !== 'pointer') {
						issues.push(
							`${el.textContent?.trim()}:${hit?.className}:${hit && getComputedStyle(hit).cursor}`,
						);
						break;
					}
				}
			}
			return issues;
		});
		assert.deepEqual(
			pointerIssues,
			[],
			'Every tag, outline link, tree entry, and action has an unobstructed pointer cursor',
		);
		await page.keyboard.press('Control+k');
		await expect.poll(() => lua('return vim.bo.filetype')).toBe('TelescopePrompt');
		await page.locator('[data-entry]').first().waitFor();
		const pickerCursors = await page.evaluate(() => {
			const entries = [...document.querySelectorAll('.nvim-grid .nvim-picker-entry')];
			const trailing = entries.filter((el) => !el.textContent?.trim());
			const preview = [...document.querySelectorAll('.nvim-grid .nvim-picker-preview')];
			return {
				trailingCount: trailing.length,
				trailingPointers: trailing.every((el) => getComputedStyle(el).cursor === 'pointer'),
				previewCount: preview.length,
				previewPointers: preview.every((el) => getComputedStyle(el).cursor === 'pointer'),
			};
		});
		assert.ok(
			pickerCursors.trailingCount > 0 && pickerCursors.trailingPointers,
			'Telescope rows keep pointer cursor across trailing space',
		);
		assert.ok(
			pickerCursors.previewCount > 0 && pickerCursors.previewPointers,
			'Telescope preview pane shows pointer cursor',
		);
		await page.keyboard.press('Escape');
		await expect.poll(() => lua('return vim.bo.filetype')).toBe('markdown');
		const position = await articleSection.boundingBox();
		const endColumn = await lua<number>(`
			local win=vim.api.nvim_get_current_win()
			local info=vim.fn.getwininfo(win)[1]
			return info.wincol - 1 + info.width
		`);
		const cellWidth = await page
			.locator('.nvim-grid > span')
			.evaluate((probe) => probe.getBoundingClientRect().width / probe.textContent.length);
		assert.ok(position.x / cellWidth - endColumn >= 5.9);
		await page.keyboard.press('i');
		await expect.poll(gridText).toContain('tags: [git, performance]');
		const checkOutline = () =>
			expect
				.poll(async () => {
					const box = await articleSection.boundingBox();
					return box
						? Math.max(Math.abs(box.x - position.x), Math.abs(box.y - position.y))
						: Infinity;
				})
				.toBeLessThan(1);
		await checkOutline();
		await page.keyboard.press('Escape');
		await checkOutline();
		await expect.poll(gridText).not.toContain('tags: [git, performance]');

		// At the default width this viewport has a padding window on each side.
		const marginCenters = await lua<number[]>(`
			local doc=vim.fn.getwininfo(vim.api.nvim_get_current_win())[1]
			local tree=vim.fn.getwininfo(require('nvim-tree.api').tree.winid())[1]
			return {(tree.width+1+doc.wincol-1)/(2*vim.o.columns),
				(doc.wincol-1+doc.width+vim.o.columns)/(2*vim.o.columns)}
		`);
		// A secondary click on either margin or the article offers the document's
		// actions. Dismissing them must leave keys and wheels live.
		const clickPositions = [...marginCenters, (marginCenters[0] + marginCenters[1]) / 2];
		for (const [index, x] of clickPositions.entries()) {
			await page.mouse.click(x * page.viewportSize()!.width, 180, { button: 'right' });
			await expect.poll(gridText).toContain('Toggle the Explorer');
			await expect(articleSection).toHaveCount(0);
			await page.keyboard.press('Escape');
			await expect.poll(() => lua('return vim.bo.filetype')).toBe('markdown');
			await page.keyboard.type(
				':let g:after_context_click = get(g:, "after_context_click", 0) + 1',
			);
			await page.keyboard.press('Enter');
			await expect.poll(() => lua('return vim.g.after_context_click or 0')).toBe(index + 1);
			const view = () =>
				lua<[number, number]>('local v=vim.fn.winsaveview(); return {v.topline,v.skipcol}');
			const before = await view();
			await page.mouse.move(x * page.viewportSize()!.width, 180);
			await page.mouse.wheel(0, 140);
			await expect
				.poll(async () => {
					const [line, cell] = await view();
					return line > before[0] || (line === before[0] && cell > before[1]);
				})
				.toBe(true);
		}
		await testPinnedHeadings(page, lua);
		await testProseWrapping(page, lua);
		await lua("require('blog_workspace').open(...)", note);
		assert.equal(
			await lua(
				"return require('blog_workspace').jump_to_heading('sparse-checkouts') and vim.fn.getline('.')",
			),
			'## Sparse checkouts',
		);
		await lua(
			"vim.api.nvim_win_set_cursor(0,{vim.fn.search('^## Shallow clones$','nw'),0}); vim.cmd('normal! zt')",
		);
		await page.mouse.click(...(await gridPoint(page, '## Shallow clones')));
		assert.equal(await lua('return vim.fn.foldlevel(vim.fn.line("."))'), 0);
		const paragraphPoint = await gridPoint(page, 'The first approach');
		await page.mouse.move(...paragraphPoint);
		await page.mouse.down();
		await page.mouse.move(paragraphPoint[0] + 45, paragraphPoint[1], { steps: 4 });
		await page.mouse.up();
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('v');
		await page.keyboard.press('Escape');
		await page.setViewportSize({ width: 390, height: 844 });
		await viewportFilled();
		assert.ok((await width()) < 80);
		await expect(page.locator('.nvim-link[title="#shallow-clones"]')).toHaveCount(0);
		await expect(statusRow).toContainText(/\d+w │ 4m read │ +\d+% $/);
		const staleHeader = page.evaluate(() => {
			const grid = document.querySelector('.nvim-grid');
			return new Promise<boolean>((resolve) => {
				const observer = new MutationObserver(() => {
					if (!grid.querySelector('.nvim-link[title="notes/NOTES.md"]')) return;
					observer.disconnect();
					resolve(grid.textContent.includes('#performance'));
				});
				observer.observe(grid, { childList: true, characterData: true, subtree: true });
			});
		});
		await lua("require('blog_workspace').open('README.md')");
		assert.equal(await staleHeader, false, 'The new file opens below its own header.');
		const notesLink = page.locator('.nvim-link[title="notes/NOTES.md"]').first();
		await notesLink.click();
		await page.waitForURL('**/notes/NOTES.md');
		await lua("require('blog_workspace').open('README.md')");
		await page.waitForURL('**/README.md');
		await expect(statusRow).toContainText('README.md');

		// Reflow between press and release changes which window occupies this cell.
		await notesLink.hover();
		const { x, y, width: linkWidth, height: linkHeight } = await notesLink.boundingBox();
		const clickX = x + linkWidth / 2,
			clickY = y + linkHeight / 2;
		await page.mouse.move(clickX, clickY);
		assert.equal(await notesLink.evaluate((link) => link.matches(':hover')), true);
		await page.mouse.down();
		await page.setViewportSize({ width: 1480, height: 900 });
		await viewportFilled();
		await expect
			.poll(() =>
				page.evaluate(
					([x, y]) => document.elementFromPoint(x, y)?.closest('.nvim-link')?.getAttribute('title'),
					[clickX, clickY],
				),
			)
			.not.toBe('notes/NOTES.md');
		await page.mouse.up();
		await page.waitForURL('**/notes/NOTES.md');
		await page.setViewportSize({ width: 390, height: 844 });
		await viewportFilled();
		await lua("require('blog_workspace').open('link-check.md')");
		await expect(statusRow).not.toContainText(/\b(?:line|lines)\b/);
		await expect(statusRow).toContainText(/markdown\s*│\s*100%\s*$/);
		const nativeSpan = page.locator('.nvim-grid > [aria-hidden=true] span');
		const link = page
			.locator('.nvim-link[title="README.md"]')
			.filter({ hasText: 'NextFile' })
			.first();
		await link.hover();
		assert.equal(await link.evaluate((el) => getComputedStyle(el).cursor), 'pointer');
		assert.notEqual(await link.evaluate((el) => getComputedStyle(el).boxShadow), 'none');
		const reference = nativeSpan.filter({ hasText: /^\[?Shortcut\]?$/ }).first();
		await reference.hover();
		assert.equal(await reference.evaluate((el) => getComputedStyle(el).cursor), 'pointer');
		const prose = nativeSpan.filter({ hasText: /abbreviated/ }).first();
		await prose.hover();
		assert.notEqual(await prose.evaluate((el) => getComputedStyle(el).cursor), 'pointer');
		const label = await link.boundingBox();
		await page.mouse.move(label.x + 2, label.y + label.height / 2);
		await page.mouse.down();
		await page.mouse.move(label.x + label.width - 2, label.y + label.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('v');
		assert.match(page.url(), /#file=link-check\.md$/);
		await page.keyboard.press('Escape');
		await page.keyboard.press('i');
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('i');
		await page.mouse.click(...(await gridPoint(page, 'Next')));
		assert.equal(await lua('return vim.fn.mode()'), 'i');
		assert.match(page.url(), /#file=link-check\.md$/);
		await page.keyboard.press('Escape');
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('n');
		await page.mouse.click(...(await gridPoint(page, 'NextFile')));
		await page.waitForURL(base + '/README.md');
		await lua(`
			require('blog_workspace').open('link-check.md')
			vim.api.nvim_win_set_cursor(0,{3,25})
		`);
		await page.waitForURL('**/*#file=link-check.md');
		await page.locator('.nvim-grid textarea').focus();
		await page.keyboard.press('Enter');
		await page.waitForURL(base + '/README.md');
		await page.setViewportSize({ width: 1897, height: 961 });
		await viewportFilled();
		await expectArticleCentered(page);
		await shortcuts();
		await page.keyboard.press('b');
		await page.waitForURL('**/*#file=link-check.md');
		await lua("require('blog_workspace').open(...)", note);
		await page.waitForURL(base + noteUrl);
		await shortcuts();
		await page.keyboard.press('a');
		await page.waitForURL(base + noteUrl + '?mode=apache');
		console.log('Native Markdown source, metadata, linking, wrapping and Space navigation passed.');
	} finally {
		await context.close();
	}
}
