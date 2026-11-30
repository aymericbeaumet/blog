import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { expect } from 'playwright/test';

const directions = [
	'ArrowUp',
	'ArrowUp',
	'ArrowDown',
	'ArrowDown',
	'ArrowLeft',
	'ArrowRight',
	'ArrowLeft',
	'ArrowRight',
];

async function enterCode(page: Page) {
	for (const key of [...directions, 'b', 'a']) await page.keyboard.press(key);
}

export async function testMatrixShortcut(browser: Browser, base: string) {
	const page = await browser.newPage({ reducedMotion: 'reduce', serviceWorkers: 'block' });
	try {
		const screen = page.getByRole('dialog', { name: 'The Matrix' });
		for (const path of [
			'/projects/learn.md/?mode=apache',
			'/projects/?mode=apache',
			'/missing-page/?mode=apache',
		]) {
			await page.goto(base + path);
			const address = page.url();
			for (const key of [...directions, 'x', 'b', 'a']) await page.keyboard.press(key);
			await expect(screen).toHaveCount(0);
			await enterCode(page);
			await expect(screen).toBeVisible();
			await screen.getByRole('button', { name: 'Return' }).click();
			await expect(screen).toHaveCount(0);
			assert.equal(page.url(), address);
			assert.equal(await page.locator('.nvim-grid').count(), 0);
		}
		await page.goto(base + '/README.md/?mode=neovim');
		const editor = page.locator('.nvim-grid textarea');
		await expect(editor).toBeFocused();
		await page.keyboard.press('Control+k');
		await page.locator('[data-entry]').first().waitFor();
		await page.keyboard.type('gors');
		await enterCode(page);
		await expect(screen).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(editor).toBeFocused();
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/projects\/gors\.md/);
		await page.keyboard.press('Control+z');
		const input = page.locator('#shell-input');
		for (const scope of ['remote', 'local']) {
			await expect(input).toBeFocused();
			await input.fill('echo ' + scope);
			await enterCode(page);
			await expect(screen).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(input).toBeFocused();
			await expect(input).toHaveValue('echo ' + scope);
			if (scope === 'remote') {
				await input.fill('exit');
				await input.press('Enter');
				await expect(page.locator('#shell-prompt')).toHaveText('$');
			}
		}
	} finally {
		await page.close();
	}
}
