import assert from 'node:assert/strict';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

export async function testScroll(browser, base) {
	const context = await browser.newContext({
		viewport: { width: 560, height: 640 },
		hasTouch: true,
		reducedMotion: 'reduce',
	});
	try {
		const page = await context.newPage();
		await page.addInitScript(captureWorker);
		const lua = nativeAssertions(page);
		await page.goto(base + '/?mode=neovim');
		const input = page.locator('body.editing .nvim-grid textarea');
		await input.waitFor();
		await input.focus();
		const block = page.locator(
			'.nvim-grid span[style*="rgb(245, 185, 108)"][style*="color: rgb(24, 26, 27)"]',
		);
		assert.equal(await block.count(), 0, 'Opening a document leaves the text unobstructed.');
		if (browser.browserType().name() === 'chromium') {
			const divider = page.locator('.nvim-row-divider').first();
			const box = await divider.boundingBox();
			const touch = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
			const client = await context.newCDPSession(page);
			await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
			await client.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ ...touch, y: touch.y + box.height * 3 }],
			});
			await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await page.waitForFunction(
				(y) =>
					Math.abs(document.querySelector('.nvim-row-divider').getBoundingClientRect().y - y) < 1,
				box.y + 3 * box.height,
			);
			await client.detach();
		}
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		async function command(text) {
			await page.keyboard.press('Escape');
			await page.keyboard.insertText(':' + text);
			await page.keyboard.press('Enter');
		}
		await command("lua require('nvim-tree.api').tree.close()");
		await command('enew');
		await command(`call setline(1, map(range(1,300), 'printf("WHEEL-%03d", v:val)'))`);
		await command('vsplit');
		const firstRow = '.nvim-grid > [aria-hidden="true"] > div:first-child';
		const expectPanes = (left, right) =>
			page.waitForFunction(
				({ firstRow, left, right }) => {
					const line = document.querySelector(firstRow)?.textContent || '';
					const tops = [...line.matchAll(/WHEEL-(\d+)/g)].map((match) => Number(match[1]));
					return tops[0] === left && tops[1] === right;
				},
				{ firstRow, left, right },
				{ timeout: 6000 },
			);
		await expectPanes(1, 1);

		const bounds = await page.locator('.nvim-grid').boundingBox();
		const height = await page
			.locator('.nvim-grid > [aria-hidden] > div')
			.first()
			.evaluate((probe) => probe.getBoundingClientRect().height);
		const visibleLines = Math.round(bounds.height / height) - 1;
		const y = bounds.y + bounds.height / 2;
		const x = bounds.x + bounds.width * 0.75;
		async function wheel(
			deltaY,
			deltaMode,
			repeat = 1,
			ctrlKey = false,
			clientX = x,
			pressEscape = false,
		) {
			return page.locator('.nvim-grid').evaluate(
				(grid, options) => {
					let canceled = false;
					for (let i = 0; i < options.repeat; i++) {
						canceled = !grid.dispatchEvent(
							new WheelEvent('wheel', {
								deltaY: options.deltaY,
								deltaMode: options.deltaMode,
								ctrlKey: options.ctrlKey,
								clientX: options.x,
								clientY: options.y,
								cancelable: true,
								bubbles: true,
							}),
						);
					}
					if (options.pressEscape) {
						grid
							.querySelector('textarea')
							.dispatchEvent(
								new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
							);
					}
					return canceled;
				},
				{ x: clientX, y, deltaY, deltaMode, repeat, ctrlKey, pressEscape },
			);
		}
		// A trackpad delta can cover many screen rows in a single frame.
		// Publishing each intermediate view makes selection scrolling fall behind.
		const leftX = bounds.x + bounds.width / 4;
		const observer = await lua<number>(`
			local owner = vim.api.nvim_get_current_win()
			return vim.api.nvim_create_autocmd('WinScrolled', {pattern=tostring(owner), callback=function()
				vim.b.scroll_updates = (vim.b.scroll_updates or 0) + 1
			end})
		`);
		await page.mouse.move(leftX, y);
		const selection = () => lua("return {vim.fn.mode(), vim.fn.getpos('v'), vim.b.changedtick}");
		for (const { keys, mode } of [
			{ keys: ['v'], mode: 'v' },
			{ keys: ['V'], mode: 'V' },
			{ keys: ['Control+v'], mode: '\x16' },
			{ keys: ['v', 'Control+g'], mode: 's' },
		]) {
			for (const key of keys) await page.keyboard.press(key);
			await expect.poll(() => lua('return vim.fn.mode()')).toBe(mode);
			const beforeSelection = await selection();
			await lua('vim.b.scroll_updates = 0');
			await page.mouse.wheel(0, Math.ceil(12 * height));
			await expectPanes(13, 1);
			assert.deepEqual(await selection(), beforeSelection);
			assert.equal(
				await lua('return vim.b.scroll_updates'),
				1,
				'One wheel gesture scrolls the selection in a single update.',
			);
			await page.keyboard.press('Escape');
			await page.keyboard.press('g');
			await page.keyboard.press('g');
			await expectPanes(1, 1);
		}
		await lua('vim.api.nvim_del_autocmd(...)', observer);
		await lua(
			`vim.keymap.set('x','<ScrollWheelDown>',function() vim.b.mapped_wheel = true end,{buffer=true})`,
		);
		await page.keyboard.press('v');
		await wheel(1, 1, 1, false, leftX);
		await expect.poll(() => lua('return vim.b.mapped_wheel or false')).toBe(true);
		await expectPanes(1, 1);
		await page.keyboard.press('Escape');
		await lua("vim.keymap.del('x','<ScrollWheelDown>',{buffer=true})");
		for (const offset of [0, 12, 24, 36]) {
			assert.equal(await wheel(height / 4, 0, 1, false, x + offset), true);
		}
		await expectPanes(1, 2);
		for (let i = 0; i < 4; i++) await wheel(-height / 4, 0);
		await expectPanes(1, 1);
		await wheel(1, 1);
		await expectPanes(1, 2);
		assert.equal(await block.count(), 0);
		await wheel(4, 1);
		await expectPanes(1, 6);
		await wheel(1, 2);
		await expectPanes(1, 6 + visibleLines);
		assert.equal(await wheel(-1, 2, 1, true), false, 'Pinch zoom stays with the browser');
		// A keystroke in the same browser frame must not cancel a wheel movement
		// that already happened, or focus the pane beneath the pointer.
		await wheel(3, 1, 4, false, x, true);
		await expectPanes(1, 18 + visibleLines);
		await input.focus();
		await page.keyboard.press('i');
		const caret = page.locator('.nvim-grid span[style*="box-shadow:"][style*="inset"]');
		await caret.first().waitFor();
		await wheel(0.1, 1);
		assert.equal(await caret.count(), 1, 'The insertion point stays visible while editing.');
		await page.keyboard.insertText('TYPED-');
		await page.keyboard.press('Escape');
		await page.waitForFunction(
			(selector) => document.querySelector(selector).textContent.includes('TYPED-WHEEL-001'),
			firstRow,
		);
		await wheel(-12, 1);
		await expectPanes(1, 6 + visibleLines);
		await wheel(-1, 2);
		await expectPanes(1, 6);

		if (browser.browserType().name() === 'chromium') {
			const client = await context.newCDPSession(page);
			const finger = { x: bounds.x + bounds.width / 4, y };
			await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
			await client.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ ...finger, y: y - 2.25 * height }],
			});
			await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await expectPanes(3, 6);
			assert.equal(await block.count(), 0);
			const cursorLine = () => lua<number>("return vim.fn.line('.')");
			const beforeTap = await cursorLine();
			await page.touchscreen.tap(finger.x, finger.y);
			await expect.poll(cursorLine).not.toBe(beforeTap);
			await expect(block).toHaveCount(0);
			console.log('Touch scrolling stayed in the native split under the finger.');
		}
		await command('enew');
		await command('setlocal wrap');
		await command(`call setline(1, map(range(1,12), 'repeat(printf("WRAP-%d ", v:val), 30)'))`);
		await page.waitForFunction(
			(selector) => document.querySelector(selector).textContent.includes('WRAP-1 '),
			firstRow,
		);
		const skippedColumns = () => lua<number>('return vim.fn.winsaveview().skipcol');
		const before = await skippedColumns();
		await wheel(2, 1, 1, false, bounds.x + bounds.width / 4);
		await expect.poll(skippedColumns).toBeGreaterThan(before);
		await page.waitForFunction((selector) => {
			const row = document.querySelector(selector).textContent;
			return row.includes('WRAP-1 ') && row.includes('WHEEL-006');
		}, firstRow);
		await page.goto(base + '/?mode=neovim');
		await input.waitFor();
		await page.locator('.nvim-grid span').filter({ hasText: 'Aymeric Beaumet' }).first().click();
		await expect(block).toHaveCount(0);
		const cursor = () => lua<number[]>('return vim.api.nvim_win_get_cursor(0)');
		const previous = await cursor();
		await page.keyboard.press('j');
		await expect.poll(cursor).not.toEqual(previous);
		await page.mouse.wheel(0, 32);
		await expect(block).toHaveCount(0);
		console.log('Fractional wheel, wrapped rows, prompt typing and native split targeting passed.');
	} finally {
		await context.close();
	}
}
