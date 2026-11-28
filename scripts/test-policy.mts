import assert from 'node:assert/strict';
import type { Browser, Route } from 'playwright';

export async function testPagePolicy(browser: Browser, base: string) {
	const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
	try {
		const page = await context.newPage();
		await page.addInitScript(() => {
			const blocked: string[] = [];
			Reflect.set(window, 'blockedResources', blocked);
			window.addEventListener('securitypolicyviolation', (event) =>
				blocked.push(event.effectiveDirective),
			);
		});
		await page.goto(base + '/');
		await page.locator('body.editing textarea').waitFor();
		await page.keyboard.press('Control+z');
		await page.locator('#shell-input').waitFor();
		const policy = await page
			.locator('meta[http-equiv="Content-Security-Policy"]')
			.getAttribute('content');
		assert.match(policy, /default-src 'none'/);
		assert.match(policy, /script-src 'self';/);
		assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
		assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'blockedResources')), []);

		const parent = await context.newPage();
		const privateAssets: string[] = [];
		parent.on('request', (request) => {
			if (/\/(?:nvim\/|workspace\/catalog\.|js\/shell\.)/.test(new URL(request.url()).pathname))
				privateAssets.push(request.url());
		});
		await parent.setContent('<iframe title="Published reader"></iframe>');
		await parent.locator('iframe').evaluate((frame, url) => {
			frame.setAttribute('src', url);
		}, base + '/README.md?mode=neovim');
		const frame = parent.frameLocator('iframe');
		await frame.locator('#reader h1').waitFor();
		await frame
			.locator('body')
			.evaluate(
				() =>
					document.readyState === 'complete' ||
					new Promise((resolve) => window.addEventListener('load', resolve, { once: true })),
			);
		assert.equal(await frame.locator('body.editing, #boot-screen[open]').count(), 0);
		assert.deepEqual(privateAssets, []);

		// The page's digests also cover the modules that it imports later.
		const alter = async (route: Route) => {
			const response = await route.fetch();
			await route.fulfill({ response, body: (await response.text()) + '\n// altered in transit' });
		};
		const editor = await context.newPage();
		await editor.route(/\/js\/nvim\.[a-f\d]+\.js$/, alter);
		await editor.goto(base + '/');
		await editor.locator('#notice').filter({ hasText: 'Neovim could not start' }).waitFor();
		assert.equal(await editor.locator('body.editing').count(), 0);
		assert.ok(await editor.locator('#reader a[href]:visible').first().isVisible());
		await editor.close();
		const shell = await context.newPage();
		await shell.route(/\/js\/shell\.[a-f\d]+\.js$/, alter);
		await shell.goto(base + '/');
		await shell.locator('body.editing textarea').waitFor();
		await shell.keyboard.press('Control+z');
		await shell.locator('#notice').filter({ hasText: 'Could not load the shell' }).waitFor();
		assert.equal(await shell.locator('#shell').isVisible(), false);
	} finally {
		await context.close();
	}
}
