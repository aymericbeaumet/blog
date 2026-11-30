import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

export async function testScrollbar(browser: Browser, base: string) {
	const context = await browser.newContext({
		viewport: { width: 1600, height: 980 },
		reducedMotion: 'reduce',
		hasTouch: true,
	});
	try {
		const page = await context.newPage();
		await page.addInitScript(captureWorker);
		await page.addInitScript(() => {
			const samples = Array.from({ length: 400 }, (_, i) => 'Scroll sample ' + (i + 1));
			samples[1] = '─'.repeat(80);
			samples[2] = '界e\u0301'.repeat(20);
			localStorage.setItem('aymeric.nvim.file.v1/scroll-check.md', samples.join('\n') + '\n');
			localStorage.setItem('aymeric.nvim.file.v1/short-check.md', 'One line.\n');
		});
		await page.goto(base + '/?mode=neovim#file=scroll-check.md');
		const input = page.locator('body.editing .nvim-grid textarea');
		await input.waitFor();
		const bar = page.getByRole('scrollbar', { name: 'Document scroll position' });
		await expect(bar).toBeVisible();
		const lua = nativeAssertions(page);
		const top = () => lua<number>("return vim.fn.line('w0')");
		const nativeThumb = () =>
			lua<{
				row: number;
				height: number;
				trackRow: number;
				trackHeight: number;
				width: number;
				columns: number;
				atRightEdge: boolean;
				focusable: boolean;
			} | null>(`
				for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
					local config = vim.api.nvim_win_get_config(win)
					if vim.b[vim.api.nvim_win_get_buf(win)].blog_scrollbar and config.relative ~= '' and not config.hide then
						local pos = vim.api.nvim_win_get_position(win)
						local doc = vim.fn.getwininfo(vim.api.nvim_get_current_win())[1]
						return {row=pos[1], height=config.height, trackRow=doc.winrow-1, trackHeight=doc.height,
							width=config.width, columns=vim.o.columns, atRightEdge=pos[2]==vim.o.columns-1, focusable=config.focusable}
					end
				end
				return vim.NIL
			`);
		await expect.poll(nativeThumb).toMatchObject({ width: 1, atRightEdge: true, focusable: false });
		const expectAlignedThumb = () =>
			expect
				.poll(async () => {
					const thumb = await nativeThumb();
					return page.locator('.nvim-grid').evaluate((grid, { row, height, columns }) => {
						const bounds = grid.getBoundingClientRect();
						const probe = grid.querySelector(':scope > span');
						const cell = probe.getBoundingClientRect().width / probe.textContent.length;
						const left = bounds.left + (columns - 1) * cell;
						const lines = grid.querySelectorAll(':scope > [aria-hidden] > div');
						const errors = Array.from({ length: height }, (_, i) => {
							const span = lines[row + i].lastElementChild.getBoundingClientRect();
							return Math.max(Math.abs(span.left - left), Math.abs(span.right - bounds.right));
						});
						return Math.max(...errors);
					}, thumb);
				})
				.toBeLessThan(0.5);
		await expectAlignedThumb();
		await page.setViewportSize({ width: 1280, height: 740 });
		await expectAlignedThumb();
		const thumb = await nativeThumb();
		assert.equal(thumb.row, thumb.trackRow);
		assert.ok(thumb.height > 0 && thumb.height < thumb.trackHeight);
		const track = await bar.boundingBox();
		const x = track.x + track.width / 2;
		assert.ok(Math.abs(track.x + track.width - 1280) <= 1);
		assert.ok(track.y + track.height < 740, 'The status line stays outside the scrollbar.');
		await page.mouse.move(x, track.y + (track.height * thumb.height) / (2 * thumb.trackHeight));
		await page.mouse.down();
		await page.mouse.move(x - 48, track.y + track.height * 0.75, { steps: 9 });
		await page.mouse.up();
		await expect.poll(top).toBeGreaterThan(230);
		await expect(input).toBeFocused();
		await page.mouse.click(x, track.y + track.height * 0.2);
		await expect.poll(top).toBeLessThan(110);
		const beforeWheel = await top();
		await page.mouse.wheel(0, 150);
		await expect.poll(top).toBeGreaterThan(beforeWheel);
		await bar.focus();
		await bar.press('Home');
		await expect.poll(top).toBe(1);
		await bar.press('ArrowDown');
		await expect.poll(top).toBeGreaterThan(1);
		await bar.press('PageDown');
		await expect.poll(top).toBeGreaterThan(15);
		await bar.press('End');
		await expect.poll(top).toBeGreaterThan(340);
		await expect(bar).toHaveAttribute('aria-valuenow', '100');
		await expect
			.poll(async () => {
				const thumb = await nativeThumb();
				return thumb && thumb.row + thumb.height === thumb.trackRow + thumb.trackHeight;
			})
			.toBe(true);
		await bar.press('Escape');
		await expect(input).toBeFocused();
		await page.keyboard.type('gg');
		await expect(bar).toHaveAttribute('aria-valuenow', '0');
		await expect.poll(async () => (await nativeThumb())?.row).toBe(thumb.trackRow);
		await input.press('Control+k');
		await expect(bar).toHaveCount(0);
		await expect.poll(nativeThumb).toBeNull();
		await page.keyboard.press('Escape');
		await expect(bar).toBeVisible();
		await page.setViewportSize({ width: 390, height: 640 });
		await expect
			.poll(async () => {
				const rect = await bar.boundingBox();
				const [start, height, rows] = await lua<number[]>(`
				local w=vim.fn.getwininfo(vim.api.nvim_get_current_win())[1]
				return {w.winrow-1,w.height,vim.o.lines}
			`);
				return (
					rect &&
					Math.abs(rect.x + rect.width - 390) < 1 &&
					Math.abs(rect.y - (640 * start) / rows) < 1 &&
					Math.abs(rect.height - (640 * height) / rows) < 1
				);
			})
			.toBe(true);
		const phone = await bar.boundingBox();
		await page.touchscreen.tap(phone.x + phone.width / 2, phone.y + phone.height * 0.35);
		await expect.poll(top).toBeLessThan(180);
		await expect(input).toBeFocused();
		await lua("require('blog_workspace').open('short-check.md')");
		await expect(bar).toHaveCount(0);
		await expect.poll(nativeThumb).toBeNull();
		await lua("vim.api.nvim_buf_set_lines(0, 0, -1, false, {string.rep('wrapped prose ', 800)})");
		await expect(bar).toBeVisible();
		const wrapped = await bar.boundingBox();
		await page.mouse.click(wrapped.x + wrapped.width / 2, wrapped.y + wrapped.height / 2);
		await expect
			.poll(() =>
				lua(
					"return vim.fn.line('w0') == 1 and vim.fn.winsaveview().skipcol > 0 and BlogDocumentInfo():match('│%s*(%d+)%%')",
				),
			)
			.toMatch(/^(49|50|51)$/);
		const note = 'notes/2022-08-19-developers-please-nurture-your-coding-experience.md';
		await page.setViewportSize({ width: 1440, height: 860 });
		await page.goto(base + '/' + note + '?mode=neovim');
		await expect(input).toBeFocused();
		await expect(bar).toBeVisible();
		const rows = page.locator('.nvim-grid [aria-hidden] > div');
		const openingGap = await rows.evaluateAll((lines) => {
			const rule = lines.findIndex((line) => line.textContent.includes('─'.repeat(8)));
			const paragraph = lines.findIndex((line) => line.textContent.includes('I see writing code'));
			return paragraph - rule - 1;
		});
		assert.equal(openingGap, 1);
		const ending = page
			.locator('.nvim-grid span')
			.filter({ hasText: 'Give it time, and you will be rewarded.' });
		const bottomGap = () =>
			rows.evaluateAll((lines) => {
				const final = lines.findIndex((line) =>
					line.textContent.includes('Give it time, and you will be rewarded.'),
				);
				return lines.length - final - 2;
			});
		await bar.focus();
		await bar.press('End');
		await expect(bar).toHaveAttribute('aria-valuenow', '100');
		await bar.press('Escape');
		await expect(ending).toBeVisible();
		await expect.poll(bottomGap).toBe(openingGap);
		const bottom = await ending.boundingBox();
		await page.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2);
		await page.mouse.wheel(0, 2500);
		await page.keyboard.press('Control+e');
		await page.keyboard.press('PageDown');
		await expect.poll(async () => (await ending.boundingBox())?.y).toBe(bottom.y);
		await page.mouse.wheel(0, -140);
		await expect
			.poll(async () => Number(await bar.getAttribute('aria-valuenow')))
			.toBeLessThan(100);
		// The last full screen starts partway through a wrapped paragraph at this size.
		await page.setViewportSize({ width: 1747, height: 1080 });
		const fade = page.locator('.nvim-scroll-fade');
		for (const slug of ['pursue-your-journey', 'concrete-examples', 'final-words', 'final-words']) {
			await page
				.locator('.nvim-link[title="#' + slug + '"]')
				.first()
				.click();
			await expect(page).toHaveURL((url) => url.hash === '#' + slug);
			const title = slug.replaceAll('-', ' ');
			const heading = rows.filter({ hasText: new RegExp('## ' + title, 'i') });
			await expect(fade).toBeVisible();
			await expect
				.poll(async () => {
					const [line, gradient] = await Promise.all([heading.boundingBox(), fade.boundingBox()]);
					return !!line && !!gradient && line.y >= gradient.y + gradient.height - 1;
				})
				.toBe(true);
			if (slug === 'final-words') await expect(bar).toHaveAttribute('aria-valuenow', '100');
		}
		await expect.poll(bottomGap).toBe(openingGap);
		console.log('Scrollbar drag, track clicks, keyboard, wheel, resize and touch passed.');
	} finally {
		await context.close();
	}
}
