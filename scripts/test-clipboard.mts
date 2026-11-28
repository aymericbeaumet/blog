import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { Browser } from 'playwright';

export async function testClipboard(browser: Browser, base: string) {
	const context = await browser.newContext({ reducedMotion: 'reduce' });
	try {
		await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
		const page = await context.newPage();
		const visible = (expected: string) =>
			page.waitForFunction(
				(text) => document.querySelector<HTMLElement>('.nvim-grid')?.innerText.includes(text),
				expected,
				{ timeout: 3500 },
			);
		await page.goto(base);
		await page.waitForFunction(() =>
			document.activeElement?.matches('body.editing #nvim-host textarea'),
		);
		await page.keyboard.insertText(':edit ~/clipboard.txt');
		await page.keyboard.press('Enter');
		await page.waitForURL('**/*#file=clipboard.txt');
		await page.keyboard.press('i');
		await page.keyboard.insertText('Café noir\nSecond line\nPaste:');
		await page.keyboard.press('Escape');
		async function expectClipboard(expected: string) {
			const deadline = Date.now() + 3500;
			let text: string;
			do {
				text = await page.evaluate(() => navigator.clipboard.readText());
				if (text === expected) return;
				await delay(25);
			} while (Date.now() < deadline);
			assert.equal(text, expected);
		}
		await page.keyboard.type('gg2yy');
		await expectClipboard('Café noir\nSecond line\n');
		await page.keyboard.type('0v3ly');
		await expectClipboard('Café');
		await page.keyboard.type('G$p');
		await visible('Paste:Café');

		// After both private yanks have reached Neovim, paste the named register.
		await page.keyboard.type('ggj"ayygg"_yyG"ap');
		await page.keyboard.insertText(':lua print("pasted " .. vim.api.nvim_get_current_line())');
		await page.keyboard.press('Enter');
		await visible('pasted Second line');
		assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Café');

		await page.keyboard.press('Escape');
		await page.keyboard.type('gg0"+yy');
		await expectClipboard('Café noir\n');
		await page.evaluate(() => {
			navigator.clipboard.writeText = async () => {
				throw new DOMException('Clipboard write denied', 'NotAllowedError');
			};
		});
		await page.keyboard.type('0wyiw');
		await expectClipboard('noir');

		await page.evaluate(() => {
			document.execCommand = () => false;
		});
		await page.keyboard.type('0yiw');
		await page
			.locator('#notice')
			.filter({ hasText: /clipboard access is unavailable/i })
			.waitFor();
		await page.keyboard.type('G$p');
		await visible('Second lineCafé');
		assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'noir');
	} finally {
		await context.close();
	}
}
