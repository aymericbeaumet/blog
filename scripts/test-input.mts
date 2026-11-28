import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

async function openEditor(browser: Browser, base: string, platform: string) {
	const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
	await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
	const page = await context.newPage();
	await page.addInitScript(captureWorker);
	await page.addInitScript((value) => {
		Object.defineProperty(navigator, 'platform', { get: () => value });
		localStorage.setItem('aymeric.nvim.file.v1/keyboard.txt', '');
	}, platform);
	await page.goto(base + '/#file=keyboard.txt');
	await page.waitForFunction(() =>
		document.activeElement?.matches('body.editing #nvim-host textarea'),
	);
	const lua = nativeAssertions(page);
	return {
		context,
		page,
		lua,
		line: () => lua<string>('return vim.api.nvim_get_current_line()'),
		mode: (name: string) =>
			page.waitForFunction(
				(expected) => document.querySelector<HTMLElement>('.nvim-grid').dataset.mode === expected,
				name,
			),
		// Playwright's keyboard has one layout. Send the event a real one produces.
		key: (init: { key: string; altKey: boolean }) =>
			page.evaluate(
				(options) =>
					document.activeElement.dispatchEvent(
						new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options }),
					),
				init,
			),
	};
}

export async function testInput(browser: Browser, base: string) {
	const mac = await openEditor(browser, base, 'MacIntel');
	try {
		const { context, page, lua, line, mode, key } = mac;
		await lua("vim.keymap.set('i', '<A-Left>', function() vim.g.option_arrow = true end)");
		await page.keyboard.press('i');
		await mode('insert');
		// Option+( and its neighbours on a French Mac keyboard, Option+L on a German one.
		for (const composed of ['{', '[', '|', '\\', '@', '<'])
			await key({ key: composed, altKey: true });
		await expect.poll(line).toBe('{[|\\@<');
		await key({ key: 'ArrowLeft', altKey: true });
		await expect.poll(() => lua('return vim.g.option_arrow')).toBe(true);

		// A dead key or an IME commits its text without a final plain input event.
		await lua("vim.api.nvim_buf_set_lines(0, 0, -1, false, {''})");
		const ime = await context.newCDPSession(page);
		await ime.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
		await ime.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
		await ime.send('Input.insertText', { text: 'é' });
		await page.keyboard.type('t');
		await expect.poll(line).toBe('ét');
		assert.equal(await page.locator('#nvim-host textarea').inputValue(), '');

		// The browser's copy command yanks a Visual selection to the clipboard.
		const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
		const copy = () =>
			page.evaluate(() => {
				const event = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
				document.activeElement.dispatchEvent(event);
				return event.defaultPrevented;
			});
		await page.keyboard.press('Escape');
		await mode('normal');
		await lua("vim.api.nvim_buf_set_lines(0, 0, -1, false, {'alpha beta gamma'})");
		await page.evaluate(() => navigator.clipboard.writeText('untouched'));
		assert.equal(await copy(), false, 'Normal mode has no selection to copy.');
		await page.keyboard.type('0ve');
		await mode('visual');
		await expect.poll(() => lua("return vim.fn.col('.')")).toBe(5);
		assert.equal(await copy(), true);
		await expect.poll(clipboard).toBe('alpha');
		await mode('normal');
		// A printable key replaces a Select-mode selection, so the yank leaves it first.
		await page.keyboard.type('wve');
		await mode('visual');
		await page.keyboard.press('Control+g');
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('s');
		assert.equal(await copy(), true);
		await expect.poll(clipboard).toBe('beta');
		assert.equal(await line(), 'alpha beta gamma');
		await mode('normal');
		await page.keyboard.type('wve');
		await mode('visual');
		await expect.poll(() => lua("return vim.fn.col('.')")).toBe(16);
		await page.keyboard.press('Control+Shift+C');
		await expect.poll(clipboard).toBe('gamma');
	} finally {
		await mac.context.close();
	}

	// Elsewhere Alt is a modifier. AltGr text arrives through the input event.
	const linux = await openEditor(browser, base, 'Linux x86_64');
	try {
		const { page, lua, line, mode, key } = linux;
		await lua("vim.keymap.set('i', '<A-x>', function() vim.g.alt_chord = true end)");
		await page.keyboard.press('i');
		await mode('insert');
		await key({ key: 'x', altKey: true });
		await expect.poll(() => lua('return vim.g.alt_chord')).toBe(true);
		assert.equal(await line(), '');
	} finally {
		await linux.context.close();
	}
	console.log('Option characters, composed text, the copy command and Alt chords passed.');
}

// Neovim's event loop wakes its thread about two hundred times a second. Once
// input has been quiet for a while, the worker lets it nap. Open this editor
// early, so that the quiet period overlaps the tests that run in between.
export async function watchIdleEditor(browser: Browser, base: string) {
	const { context, page, lua } = await openEditor(browser, base, 'MacIntel');
	const quietSince = Date.now();
	return async function idleEditor() {
		try {
			await page.waitForTimeout(Math.max(0, 15_500 - (Date.now() - quietSince)));
			const wakeUps = await page.workers()[0].evaluate(async () => {
				const schedule = self.setTimeout;
				let count = 0;
				self.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
					count++;
					return schedule(...args);
				}) as typeof setTimeout;
				await new Promise((resolve) => schedule(resolve, 1000));
				self.setTimeout = schedule;
				return count;
			});
			assert.ok(wakeUps < 50, 'Wake-ups in an idle second: ' + wakeUps);
			// A hidden page naps for a second at a time, and input still ends the nap.
			await page.evaluate(() =>
				(Reflect.get(window, 'markdownWorker') as Worker).postMessage({
					type: 'visibility',
					hidden: true,
				}),
			);
			await page.waitForTimeout(1200);
			const asked = Date.now();
			assert.equal(await lua('return 6 * 7'), 42);
			assert.ok(Date.now() - asked < 400, 'Input wakes a napping editor.');
			console.log('The idle editor naps, and input wakes it at once.');
		} finally {
			await context.close();
		}
	};
}
