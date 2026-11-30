import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

const article = 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md';
const articleRoute = '/' + article;
const talk = 'talks/2018-11-20-automatic-persisted-queries-why-does-it-matter.md';
const talkRoute = '/' + talk;
const image =
	'assets/prevent-chromedp-chromium-zombie-processes-from-stacking--activity-monitor.png';

function editorFile(page: Page, path: string) {
	return page.waitForFunction(
		(expected) =>
			// A tab that has only committed waits for the head script without a body.
			document.body?.matches('.editing') &&
			document.body.dataset.activeFile === expected &&
			!!document.querySelector('.nvim-grid textarea'),
		path,
		{ timeout: 10000 },
	);
}

// The home opens README.md in the reader as it does in the editor, and a
// fragment names its listing. A style rule shows either view without a script.
// With one, the listing is there from the first frame and outlasts the skip link.
export async function testReaderHome(browser: Browser, base: string) {
	const listed = (url: URL) =>
		url.pathname === '/' && url.searchParams.get('mode') === 'apache' && url.hash === '#directory=';
	const views = (page: Page) => {
		const readme = page.getByRole('heading', { name: /Aymeric Beaumet$/, level: 1 });
		const listing = page.getByRole('heading', { name: 'Index of ~aymeric/', exact: true });
		const only = async (shown: Locator, hidden: Locator) => {
			await shown.waitFor();
			assert.equal(await hidden.count(), 0);
		};
		return { readme: () => only(readme, listing), listing: () => only(listing, readme) };
	};
	// What the home shows in each frame of a document, from its first one. A page
	// with nothing left to fetch can finish loading before that frame.
	const painted = async (page: Page) => {
		await page.waitForFunction(() => Reflect.get(window, 'homeViews').length > 0);
		return page.evaluate(() => Reflect.get(window, 'homeViews'));
	};
	const arrivals: [BrowserContextOptions, string][] = [
		[{ javaScriptEnabled: false }, '/'],
		[{ hasTouch: true, viewport: { width: 390, height: 844 } }, '/'],
		[{}, '/?mode=apache'],
	];
	for (const [options, address] of arrivals) {
		const scripted = options.javaScriptEnabled !== false;
		const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
		try {
			const page = await context.newPage();
			await page.addInitScript(() => {
				const seen: string[] = [];
				Reflect.set(window, 'homeViews', seen);
				const shown = (element: Element | null) =>
					!!element && getComputedStyle(element).display !== 'none';
				const sample = () => {
					const readme = document.querySelector('.content-page');
					if (readme) {
						const listing = shown(document.querySelector('.directory-index'));
						const view = [listing && 'listing', shown(readme) && 'readme']
							.filter(Boolean)
							.join('+');
						if (seen.at(-1) !== view) seen.push(view);
					}
					requestAnimationFrame(sample);
				};
				requestAnimationFrame(sample);
			});
			// A browser reads the fragment once the page has parsed, which waits for
			// this script. The first frame must not wait for it to show the listing.
			await context.route(/\/js\/entry\.[a-f\d]+\.js$/, async (route) => {
				await new Promise((resolve) => setTimeout(resolve, 250));
				await route.continue();
			});
			const shows = views(page);
			const up = page.locator('#reader .workspace-path a[rel=up]');
			await page.goto(base + address);
			await shows.readme();
			// A landing visit moves to the file that the home opens, before anything runs.
			const landed = scripted ? address.replace('/', '/README.md') : address;
			assert.equal(page.url(), base + landed);
			if (scripted) assert.deepEqual(await painted(page), ['readme']);
			await up.click();
			await page.waitForURL(listed);
			await shows.listing();
			assert.deepEqual(await page.locator('.directory-index tbody a').allTextContents(), [
				'README.md',
				'assets/',
				'notes/',
				'projects/',
				'tags/',
				'talks/',
			]);
			if (scripted) {
				// The skip link takes the fragment and leaves the listing in place.
				await page.locator('.skip').focus();
				await page.keyboard.press('Enter');
				await page.waitForURL((url) => url.hash === '#reader');
				await shows.listing();
				await page.goBack();
				await page.waitForURL(listed);
				await shows.listing();
			}
			await page.goBack();
			await shows.readme();
			await page.goForward();
			await shows.listing();
			// The file keeps its own address, whose folder is the same listing.
			await page.getByRole('link', { name: 'README.md', exact: true }).click();
			await page.waitForURL((url) => url.pathname.replace(/\/$/, '') === '/README.md');
			await shows.readme();
			await up.click();
			await page.waitForURL(listed);
			await shows.listing();
			if (scripted) assert.deepEqual(await painted(page), ['listing']);
			await page.goto(base + '/notes/?mode=apache');
			await page.getByRole('link', { name: 'Parent Directory' }).click();
			await page.waitForURL(listed);
			await shows.listing();
			if (scripted) assert.deepEqual(await painted(page), ['listing']);
			// The file's breadcrumb opens its directory with the reader mode intact.
			await page.goto(base + articleRoute + '?mode=apache#sparse-checkouts');
			const section = page.locator('#sparse-checkouts:target');
			await expect(section).toBeInViewport();
			const crumbs = page.locator('.workspace-path a');
			assert.deepEqual(await crumbs.allTextContents(), ['~aymeric/', 'notes/']);
			await crumbs.first().click();
			await page.waitForURL(listed);
			await shows.listing();
			await page.goBack();
			await page.waitForURL((url) => url.hash === '#sparse-checkouts');
			if (!scripted) await page.setViewportSize({ width: 390, height: 844 });
			await up.click();
			await page.waitForURL(base + '/notes/?mode=apache');
			await page.getByRole('link', { name: 'NOTES.md', exact: true }).click();
			await page.waitForURL((url) => url.pathname.replace(/\/$/, '') === '/notes/NOTES.md');
			assert.equal(new URL(page.url()).searchParams.get('mode'), 'apache');
			// A same-site visit, then a reload, keeps the home's own address.
			await page.goto(base + '/?mode=apache', { referer: page.url() });
			await shows.readme();
			await page.reload();
			await shows.readme();
			assert.equal(page.url(), base + '/?mode=apache');
			await page.goto(base + talkRoute + '?mode=apache');
			const path = page.locator('.workspace-path');
			assert.equal(await path.textContent(), '~aymeric/' + talk);
			for (const width of [320, 1440]) {
				await page.setViewportSize({ width, height: 800 });
				const geometry = await path.evaluate((element) => {
					const filename = document.createRange();
					filename.selectNodeContents(element.lastChild);
					element.scrollLeft = element.scrollWidth;
					return {
						lines: filename.getClientRects().length,
						end: filename.getBoundingClientRect().right,
						right: element.getBoundingClientRect().right,
						overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
					};
				});
				assert.equal(geometry.lines, 1, 'The talk filename stays on one line at ' + width);
				assert.ok(geometry.end <= geometry.right + 1, 'The full filename can be read');
				assert.ok(geometry.overflow <= 1, 'The path fits the page');
			}
		} finally {
			await context.close();
		}
	}

	const context = await browser.newContext({
		viewport: { width: 1390, height: 950 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	});
	try {
		const page = await context.newPage();
		const shows = views(page);
		const run = async (command: string) => {
			await page.goto(base + '/');
			await editorFile(page, 'README.md');
			await page.locator('.nvim-grid textarea').focus();
			await page.keyboard.insertText(command);
			await page.keyboard.press('Enter');
		};
		// The editor leaves the home for the same file, or for the folder that holds it.
		await run(':Apache');
		await page.waitForURL(base + '/README.md?mode=apache');
		await shows.readme();
		await run(':Directory');
		await page.waitForURL(listed);
		await shows.listing();
	} finally {
		await context.close();
	}
}

export async function testNavigation(browser: Browser, base: string) {
	await testReaderHome(browser, base);
	const context = await browser.newContext({
		viewport: { width: 1390, height: 950 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	});
	const page = await context.newPage();
	await page.addInitScript(captureWorker);
	const native = nativeAssertions(page);
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await context.route('https://beside.com/**', (route) =>
		route.fulfill({ contentType: 'text/html', body: 'Beside' }),
	);
	await context.route('https://github.com/**', (route) =>
		route.fulfill({ contentType: 'text/html', body: 'Source' }),
	);
	const click = async (text: string, button: 'left' | 'right' = 'left') => {
		await page.mouse.click(...(await gridPoint(page, text)), { button });
	};
	const modifierClick = async (text: string, modifier: 'Shift' | 'Meta') => {
		await page.keyboard.down(modifier);
		try {
			await click(text);
		} finally {
			await page.keyboard.up(modifier);
		}
	};
	async function popup(click: () => Promise<void>, expected: string, file?: string) {
		const original = page.url();
		const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 4500 }), click()]);
		try {
			await tab.waitForURL(expected, { timeout: 6500, waitUntil: 'commit' });
			if (file) await editorFile(tab, file);
			assert.equal(await tab.evaluate(() => window.opener === null), true);
			assert.equal(page.url(), original);
			assert.ok(await page.locator('body.editing .nvim-grid').isVisible());
		} finally {
			await tab.close();
			await page.bringToFront();
		}
	}
	await page.addInitScript(() => {
		new MutationObserver(() => {
			if (document.querySelector('#boot-screen[open]'))
				sessionStorage.setItem('navigation-boot-shown', 'yes');
		}).observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
		// Record a hand-off to the mail application, which no test machine provides.
		const mail: string[] = [];
		Reflect.set(window, 'mailLinks', mail);
		const follow = HTMLAnchorElement.prototype.click;
		HTMLAnchorElement.prototype.click = function () {
			if (this.protocol === 'mailto:') mail.push(this.href);
			else follow.call(this);
		};
	});

	let release: () => void = () => {};
	// Browser chrome takes the color of the surface that covers the page.
	const themeColor = () => page.locator('meta[name=theme-color]').getAttribute('content');
	try {
		await page.goto(base);
		await editorFile(page, 'README.md');
		assert.equal(await themeColor(), '#0b0c0e');
		await native(
			"require('blog_workspace').open('notes/2018-02-14-behold-z-the-unsung-jewel-that-rethinks-shell-navigation.md')",
		);
		const go = page.locator('.nvim-link').filter({ hasText: 'Go philosophy' });
		await context.route('https://go.dev/**', (route) =>
			route.fulfill({ body: 'Go workspace layout' }),
		);
		await popup(
			() => go.click({ timeout: 2500 }),
			'https://go.dev/wiki/GOPATH#gopath-development-mode',
		);
		await native(
			"require('blog_workspace').open('notes/2021-02-13-prevent-chromedp-chromium-zombie-processes-from-stacking.md');vim.fn.search('^_TLDR');vim.cmd('normal! zt')",
		);
		const jump = page
			.locator('.nvim-link[title="#the-solution"]')
			.filter({ hasText: 'end of this note' })
			.first();
		await jump.waitFor();
		assert.match(
			await jump.evaluate((node) => node.parentElement.textContent),
			/jump to the end of this note\./,
		);
		await jump.click();
		await page.waitForURL((url) => url.hash === '#the-solution');
		assert.equal(await native('return vim.api.nvim_get_current_line()'), '### The solution');
		await native(
			"require('blog_workspace').open('link-wrap.md');vim.api.nvim_buf_set_lines(0,0,-1,false,{...});vim.cmd('redraw!')",
			'_TLDR: if you are looking for the solution, jump to the [end of this note](#the-solution)._',
		);
		const wrapped = page.locator('.nvim-link[title="#the-solution"]');
		await wrapped.first().waitFor();
		assert.doesNotMatch(await page.locator('.nvim-grid').innerText(), /\]\(#the-solution\)/);
		const fragments = await wrapped.allTextContents();
		assert.equal(
			fragments
				.map((part) => part.trim())
				.join(' ')
				.replace(/\s+/g, ' '),
			'end of this note',
		);
		assert.ok(
			fragments.every((text) => !text.endsWith('  ')),
			'Wrap padding is outside the link.',
		);
		await native("require('blog_workspace').open('README.md')");
		await editorFile(page, 'README.md');
		await popup(() => click('Beside'), 'https://beside.com/');
		await popup(() => click('Subscribe via RSS'), base + '/feed.xml');
		// A mail link opens an application. It must not leave an empty tab behind.
		const tabs = context.pages().length;
		const home = page.url();
		await click('Email');
		await page.waitForFunction(() => Reflect.get(window, 'mailLinks').length > 0);
		assert.deepEqual(await page.evaluate(() => Reflect.get(window, 'mailLinks')), [
			'mailto:hi@aymericbeaumet.com',
		]);
		assert.equal(context.pages().length, tabs);
		assert.equal(page.url(), home);
		await popup(() => modifierClick('2022-07-23', 'Meta'), base + articleRoute, article);
		// A picture is named on its folder's page, which any reload can open.
		const imageUrl = new URL('/assets/', base);
		imageUrl.hash = new URLSearchParams({ file: image }).toString();
		await click('› assets');
		await popup(() => modifierClick(' prevent-chromedp-', 'Shift'), imageUrl.href, image);
		await click(' prevent-chromedp-');
		await editorFile(page, image);
		await page.waitForURL(imageUrl.href);
		await page.goBack();
		await editorFile(page, 'README.md');

		const menu = async () => {
			await click('2022-07-23', 'right');
			await page.waitForFunction(
				() => {
					const text = document.querySelector('.nvim-grid')?.textContent;
					return (
						text?.includes('File Actions') && text.includes('INSERT') && text.includes('Copy Path')
					);
				},
				null,
				{ timeout: 3500 },
			);
			const grid = await page.locator('.nvim-grid').innerText();
			for (const choice of ['Open in New Tab', 'View Source on GitHub', 'Copy Link', 'Copy Path'])
				assert.ok(grid.includes(choice), choice);
		};
		async function downloadSource(path: string) {
			const original = page.url();
			const [download] = await Promise.all([
				page.waitForEvent('download', { timeout: 5000 }),
				click('Download Source'),
			]);
			assert.equal(download.suggestedFilename(), path.split('/').at(-1));
			assert.deepEqual(
				await readFile(await download.path()),
				await readFile(new URL('../~aymeric/' + path, import.meta.url)),
			);
			assert.equal(page.url(), original);
			await page.waitForFunction(
				() => !document.querySelector('.nvim-grid')?.textContent?.includes('Download Source'),
			);
		}
		if (browser.browserType().name() === 'chromium') {
			await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
			for (const [option, expected] of [
				['Copy Link', base + articleRoute],
				['Copy Path', '~aymeric/' + article],
			]) {
				await menu();
				await click(option);
				await page.waitForFunction(
					(label) => document.querySelector('#notice')?.textContent === label,
					option === 'Copy Link' ? 'Link copied.' : 'Path copied.',
					{ timeout: 3500 },
				);
				assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
				await page.waitForFunction(
					() => !document.querySelector('.nvim-grid')?.textContent?.includes('File Actions'),
					null,
					{ timeout: 3500 },
				);
			}
		}
		await menu();
		await popup(
			() => click('View Source on GitHub'),
			'https://github.com/aymericbeaumet/blog/blob/main/~aymeric/' + article,
		);
		await page.waitForFunction(
			() => !document.querySelector('.nvim-grid')?.textContent?.includes('File Actions'),
			null,
			{ timeout: 4000 },
		);
		await click('I’m a French', 'right');
		await downloadSource('README.md');
		await menu();
		await downloadSource(article);
		await click(' prevent-chromedp-', 'right');
		await downloadSource(image);
		await click('2018-11-20');
		await editorFile(page, talk);
		// PDF handling is browser-specific. Headless WebKit downloads it, while
		// Chromium can display a viewer. Both must target a separate browsing context.
		const pdf = base + '/assets/automatic-persisted-queries-why-does-it-matter--slides.pdf';
		const [attachment, request] = await Promise.all([
			context.waitForEvent('page', { timeout: 5000 }),
			context.waitForEvent('request', {
				predicate: (req) => req.isNavigationRequest() && req.url() === pdf,
				timeout: 5000,
			}),
			page.locator('.nvim-link').filter({ hasText: 'slides.pdf' }).click(),
		]);
		assert.equal(request.frame().page(), attachment);
		if (!attachment.isClosed()) await attachment.close();
		await page.bringToFront();
		assert.equal(page.url(), base + talkRoute);

		const readerGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await context.route(base + articleRoute, async (route) => {
			if (route.request().resourceType() === 'fetch') await readerGate;
			await route.continue();
		});
		const pending = page.waitForRequest(
			(req) => req.url() === base + articleRoute && req.resourceType() === 'fetch',
			{ timeout: 5000 },
		);
		await click('2022-07-23');
		await pending;
		await editorFile(page, article);
		await page.goBack();
		await editorFile(page, talk);
		assert.equal(page.url(), base + talkRoute);
		await page.goForward();
		await editorFile(page, article);
		assert.equal(page.url(), base + articleRoute);
		release();

		await click('README.md');
		await editorFile(page, 'README.md');
		// The home page links the index of each folder, which describes its entries.
		await click('Notes');
		await editorFile(page, 'notes/NOTES.md');
		assert.equal(page.url(), base + '/notes/NOTES.md');
		await click('Faster git clones with sparse checkouts');
		await editorFile(page, article);
		// The address of the folder itself still lists it.
		await native("require('blog_workspace').open('notes/')");
		await editorFile(page, 'notes/');
		assert.equal(page.url(), base + '/notes/');
		await click('2022-07-23');
		await editorFile(page, article);

		// A full-document Back should reattach (or restore the browser's cached page)
		// with the real motion preference enabled, without opening the login dialog.
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await context.route(base + '/navigation-away', (route) =>
			route.fulfill({ contentType: 'text/html', body: 'Another document' }),
		);
		await page.goto(base + '/navigation-away');
		await page.goBack();
		await editorFile(page, article);
		assert.equal(await page.evaluate(() => sessionStorage.getItem('navigation-boot-shown')), null);
		// The explicit mode travels with the URL and never changes plain-URL startup.
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.locator('.nvim-grid textarea').focus();
		await page.keyboard.insertText(':Apache');
		await page.keyboard.press('Enter');
		await page.waitForURL(base + articleRoute + '?mode=apache');
		assert.match(await page.locator('#reader').innerText(), /Sparse checkouts/);
		await expect(page.getByRole('link', { name: 'Open in Neovim' })).toHaveCount(0);
		assert.equal(await themeColor(), '#ffffff');
		assert.deepEqual(await page.locator('.page-tags a').allInnerTexts(), ['#git', '#performance']);
		let runtimeRequests = 0;
		page.on('request', (req) => {
			if (/\/(?:workspace\/catalog\.|nvim\/|js\/nvim\.)/.test(new URL(req.url()).pathname))
				runtimeRequests++;
		});
		await page.goto(base + '/notes/?mode=apache');
		const name = article.split('/').pop();
		await page.getByRole('link', { name, exact: true }).click();
		await page.waitForURL(base + articleRoute + '?mode=apache');
		await page.reload();
		assert.equal(await page.locator('.nvim-grid, #boot-screen[open]').count(), 0);
		assert.equal(runtimeRequests, 0);
		await page.goto(base + articleRoute + '?mode=neovim');
		await editorFile(page, article);
		await page.goto(base + '/?mode=apache#directory=');
		await page.getByRole('link', { name: 'README.md', exact: true }).click();
		await page.waitForURL(
			(url) => url.searchParams.get('mode') === 'apache' && url.pathname === '/README.md',
		);
		assert.ok(await page.locator('#reader .reader-content').isVisible());
		const email = page.locator('#reader a[href^="mailto:"]');
		assert.equal(await email.getAttribute('target'), null);
		assert.equal(
			await page.locator('#reader a[href^="https://github.com/"]').first().getAttribute('target'),
			'_blank',
		);
		// Even a browser that previously saved the old preference defaults to Neovim.
		await page.evaluate(() => {
			localStorage.setItem('ab.workspace.view', 'directory');
			history.replaceState(null, '', '/');
		});
		await page.reload();
		await editorFile(page, 'README.md');
		for (const legacy of [
			'/faster-git-clones-with-sparse-checkouts/',
			'/fastergitcloneswithsparsecheckouts/',
			'/posts/2022-07-23-faster-git-clones-with-sparse-checkouts.md',
			'/posts/faster-git-clones-with-sparse-checkouts.md',
			'/posts/faster-git-clones-with-sparse-checkouts/',
		]) {
			await page.goto(base + legacy);
			await editorFile(page, article);
			assert.equal(page.url(), base + articleRoute);
		}
		await page.goto(base + '/posts/?mode=apache');
		await page.waitForURL(base + '/notes/?mode=apache');
		assert.equal(await page.locator('h1').innerText(), 'Index of ~aymeric/notes/');
		await page.goto(
			base + '/posts/faster-git-clones-with-sparse-checkouts.md?mode=apache#sparse-checkouts',
		);
		await page.waitForURL(base + articleRoute + '?mode=apache#sparse-checkouts');
		await page.goto(base + '/projects/');
		await editorFile(page, 'projects/');
		await page.waitForFunction(() => document.activeElement?.matches('.nvim-grid textarea'));
		assert.ok(!(await page.locator('.nvim-grid').innerText()).includes('projects/index.md'));
		await page.goto(base + '/projects/missing-file.md');
		await editorFile(page, 'projects/');
		assert.equal(page.url(), base + '/projects/');
		await page.goto(base + '/never-published.md');
		await editorFile(page, 'README.md');
		assert.equal(page.url(), base + '/');
		for (const fragment of ['directory=..', '%']) {
			await page.goto(base + '/README.md#' + fragment);
			await page.waitForFunction(() => document.activeElement?.matches('.nvim-grid textarea'));
			assert.equal(await page.locator('body').getAttribute('data-active-file'), 'README.md');
		}
		const response = await page.goto(base + '/projects/missing-file.md?mode=apache');
		assert.equal(response.status(), 404);
		assert.equal(await page.locator('h1').innerText(), 'File not found');
		const movedEdits = [
			['posts/2022-07-23-faster-git-clones-with-sparse-checkouts.md', article],
			[
				'posts/developers-please-nurture-your-coding-experience.md',
				'notes/2022-08-19-developers-please-nurture-your-coding-experience.md',
			],
		];
		await page.evaluate((edits) => {
			for (const [path] of edits)
				localStorage.setItem('aymeric.nvim.file.v1/' + path, '# Private edit of ' + path);
		}, movedEdits);
		await page.goto(base + '/#file=' + encodeURIComponent(movedEdits[0][0]));
		await editorFile(page, article);
		assert.equal(page.url(), base + articleRoute);
		await page.waitForFunction(
			(path) =>
				Array.from(document.querySelectorAll('.nvim-article-title'), (line) =>
					line.textContent.trim(),
				).join(' ') ===
				'Private edit of ' + path,
			movedEdits[0][0],
		);
		for (const [oldPath, newPath] of movedEdits) {
			assert.deepEqual(
				await page.evaluate(
					(paths) => paths.map((path) => localStorage.getItem('aymeric.nvim.file.v1/' + path)),
					[oldPath, newPath],
				),
				[null, '# Private edit of ' + oldPath],
			);
		}
		assert.deepEqual(errors, []);
		console.log(
			'The home in the reader, mouse links, separate tabs, explorer actions and network-independent editor history passed.',
		);
	} finally {
		release();
		await context.close();
	}
}
