import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';
import { withBacklog } from './worker-backlog.mts';
import { stressRandom } from './stress-random.mts';

const home = 'README.md';
const note = 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md';
const project = 'projects/dotfiles.md';
const talk = 'talks/2018-09-27-resilience-why-how-what.md';
const files = [
	home,
	note,
	project,
	talk,
	'notes/NOTES.md',
	'projects/PROJECTS.md',
	'talks/TALKS.md',
];

export async function testNavigationStress(browser: Browser, base: string) {
	const context = await browser.newContext({
		viewport: { width: 1480, height: 900 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	});
	try {
		const page = await context.newPage();
		await page.addInitScript(captureWorker);
		const lua = nativeAssertions(page);
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(base + '/' + home);
		await page.locator('body.editing .nvim-grid textarea').waitFor();
		const open = (file: string) => lua("require('blog_workspace').open(...)", file);
		const verify = async (file: string, step: string, hash = '') => {
			await expect
				.poll(
					async () => {
						const state = await page.evaluate(() => ({
							address: location.pathname + location.hash,
							active: document.body.dataset.activeFile,
							reader: document.body.dataset.file,
							canonical: new URL(
								document.querySelector<HTMLLinkElement>('link[rel=canonical]').href,
							).pathname,
						}));
						const buffer = await lua<string>("return vim.fn.expand('%:p')");
						return { ...state, native: buffer.endsWith('/' + file) };
					},
					{ message: step },
				)
				.toEqual({
					address: '/' + file + hash,
					active: file,
					reader: file,
					canonical: '/' + file + '/',
					native: true,
				});
		};
		await verify(home, 'initial document');

		await open(note);
		await verify(note, 'open the note');
		await open(project);
		await verify(project, 'open the project');

		// Hold real RPC input while the browser processes Back and Forward. A busy
		// worker may still be opening the note when Forward asks for the project.
		const originalDepth = await page.evaluate(() => history.length);
		const held = await withBacklog(page, async () => {
			await page.goBack();
			await page.waitForURL(base + '/' + note);
			await page.goForward();
			await page.waitForURL(base + '/' + project);
		});
		assert.ok(held > 0, 'worker input was held during history traversal');
		// This request is ordered after the entire buffered burst.
		await lua('return true');
		await verify(project, 'Back then Forward while worker input is queued');
		assert.equal(
			await page.evaluate(() => history.length),
			originalDepth,
			'history traversal added an entry',
		);

		await open(note);
		await verify(note, 'heading navigation');
		const headings = ['conclusion', 'shallow-clones', 'sparse-checkouts'];
		for (const slug of headings) {
			const link = page.locator('.nvim-link[title="#' + slug + '"]').first();
			await link.click();
			await verify(note, 'first click ' + slug, '#' + slug);
			const depth = await page.evaluate(() => history.length);
			await link.click();
			await link.click();
			assert.equal(await page.evaluate(() => history.length), depth, 'repeated click ' + slug);
			await expect
				.poll(() => lua<string>('return vim.api.nvim_get_current_line()'))
				.toMatch(new RegExp('^## ' + slug.replaceAll('-', ' ') + '$', 'i'));
		}

		// Track an independent browser-history model. Back followed by a new
		// file must discard the abandoned forward branch, including its hash.
		const locations = [home, note, project, note, ...headings.map((slug) => note + '#' + slug)];
		let position = locations.length - 1;
		const seed = 0xb10c;
		const random = stressRandom(seed);
		const widths = [390, 768, 1099, 1280, 1480, 1680];
		const dragTargets = [0, 1, 0.35, 0.5, 0.72];
		let drags = 0;
		for (let step = 0; step < 36; step++) {
			let action = '';
			const choice = random(4);
			if (choice === 0 && position > 0) {
				await page.goBack();
				position--;
				action = 'back';
			} else if (choice === 1 && position + 1 < locations.length) {
				await page.goForward();
				position++;
				action = 'forward';
			} else {
				const candidates = files.filter((file) => file !== locations[position].split('#')[0]);
				const file = candidates[random(candidates.length)];
				await open(file);
				locations.splice(++position, Infinity, file);
				action = 'open';
			}
			if (step % 2 === 0)
				await page.setViewportSize({ width: widths[random(widths.length)], height: 810 });
			const [file, slug] = locations[position].split('#');
			const label = 'seed ' + seed + ', step ' + step + ' ' + action + ' ' + locations[position];
			await verify(file, label, slug ? '#' + slug : '');
			const viewport = page.viewportSize();
			if (step % 2 === 0 && viewport.width >= 1280) {
				// Wait for the grid to paint the new dimensions before grabbing a handle.
				await page.waitForFunction(() => {
					const row = document.querySelector('.nvim-grid > [aria-hidden] > div:last-child');
					if (!row) return false;
					const range = document.createRange();
					range.selectNodeContents(row);
					return Math.abs(range.getBoundingClientRect().right - innerWidth) < 1.5;
				});
				// Visiting a narrow viewport closes the explorer. Reopen it for the drag.
				await lua(
					"if not require('nvim-tree.api').tree.is_visible() then require('blog_workspace').toggle_tree() end",
				);
				const divider = page.locator('.nvim-divider').nth(2);
				const box = await divider.boundingBox();
				const target = dragTargets[drags++ % dragTargets.length];
				const y = box.y + box.height / 2;
				await page.mouse.move(box.x + box.width / 2, y);
				await page.mouse.down();
				await page.mouse.move(target * (viewport.width - 1), y, { steps: 8 });
				await page.mouse.up();
				const fraction = Math.max(0.2, Math.min(0.4, target));
				await expect
					.poll(
						async () => {
							const after = await divider.boundingBox();
							return Math.abs(after.x + after.width / 2 - viewport.width * fraction);
						},
						{ message: label + ' divider ' + target },
					)
					.toBeLessThan(2 * box.width);
			}
			// The rule under the title starts in the same column as normal prose,
			// even on index pages or after a resize changes outline visibility.
			await expect
				.poll(
					() =>
						lua<boolean>(
							`
				local file = ...
				for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
					local buf = vim.api.nvim_win_get_buf(win)
					local doc = vim.b[buf].blog_header_owner
					if doc and vim.api.nvim_buf_get_name(vim.api.nvim_win_get_buf(doc)):sub(-#file) == file then
						local info = vim.fn.getwininfo(doc)[1]
						for _, line in ipairs(vim.api.nvim_buf_get_lines(buf,0,-1,false)) do
							local indent = line:match('^(%s*)─')
							if indent then
								return vim.fn.getwininfo(win)[1].wincol + #indent == info.wincol + info.textoff
							end
						end
					end
				end
				return false
			`,
							file,
						),
					{ message: label + ' title alignment' },
				)
				.toBe(true);
		}
		await page.reload();
		const [file, slug] = locations[position].split('#');
		await page.locator('body.editing .nvim-grid textarea').waitFor();
		await verify(file, 'reload final address', slug ? '#' + slug : '');
		assert.deepEqual(errors, []);
	} finally {
		await context.close();
	}
}
