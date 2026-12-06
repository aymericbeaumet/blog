import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { withBacklog } from './worker-backlog.mts';
import { captureWorker, expectArticleCentered, nativeAssertions } from './test-markdown.mts';

type Editor = { page: Page; lua: ReturnType<typeof nativeAssertions> };

const sparse = {
	path: 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md',
	entry: '2022-07-23-faster-git',
	title: 'Faster git clones with sparse checkouts',
	opening: 'We at REKKI',
	section: 'Shallow clones',
};
const z = {
	entry: '2018-02-14-behold-z',
	title: 'Behold z, the unsung jewel',
	opening: 'I spend a fair amount of time',
	section: 'z?',
};
const home = {
	entry: 'README.md',
	title: 'Aymeric Beaumet',
	opening: 'I’m a French software engineer',
	section: 'Explore',
};
// A project opens with a figure, whose rows arrive with the text below it.
const gors = {
	entry: 'gors.md',
	title: 'Gors: an experimental Go compiler',
	caption: 'The Gors playground',
	opening: "I'm a big fan of Go",
};
const unfold = {
	path: 'projects/unfold.md',
	title: 'Unfold: interactive map',
	caption: 'Western Europe drawn',
	opening: 'I wanted to create',
};
// A row that only the explorer of the home directory shows.
const explorer = '⌄ notes';

// Every grid update is a frame the browser may paint. Record the row of each
// text in all of them, with -1 for a text that is not on screen.
async function watchFrames(page: Page, texts: string[]) {
	await page.evaluate((texts) => {
		const rows = document.querySelector('.nvim-grid > [aria-hidden]');
		const frames: number[][] = [];
		const observer = new MutationObserver(() => {
			const lines = [...rows.children].map((row) => row.textContent);
			frames.push(texts.map((text) => lines.findIndex((line) => line.includes(text))));
		});
		observer.observe(rows, { subtree: true, childList: true, characterData: true });
		Reflect.set(window, 'stopFrames', () => {
			observer.disconnect();
			return frames;
		});
	}, texts);
	return async () => {
		// Leave room for a late correction, which is what a visitor sees as a jump.
		await page.waitForTimeout(500);
		const frames: number[][] = await page.evaluate(() => Reflect.get(window, 'stopFrames')());
		return [...new Set(frames.map((rows) => rows.join()))].map((rows) =>
			rows.split(',').map(Number),
		);
	};
}

async function press(page: Page, text: string) {
	await page.mouse.click(...(await gridPoint(page, text)));
}

const onScreen = (page: Page, text: string, present = true) =>
	page.waitForFunction(
		({ text, present }) =>
			document.querySelector('.nvim-grid').textContent.includes(text) === present,
		{ text, present },
	);

async function headerKeepsItsRows({ lua }: Editor) {
	const [height, lines] = await lua<number[]>(`
		for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
			local buf = vim.api.nvim_win_get_buf(win)
			if vim.b[buf].blog_header_owner then
				return {vim.api.nvim_win_get_height(win), vim.api.nvim_buf_line_count(buf)}
			end
		end
		return {}
	`);
	assert.ok(lines > 0 && height === lines, `The header has ${height} rows for ${lines} lines`);
}

async function wideLayout({ page, lua }: Editor) {
	// Between headers with and without a row of details, in both directions.
	for (const article of [sparse, z, home, sparse]) {
		const frames = await watchFrames(page, [
			article.title,
			article.opening,
			'↑ Top',
			article.section,
		]);
		await press(page, article.entry);
		await onScreen(page, article.opening);
		const shown = (await frames()).filter(([, opening]) => opening >= 0);
		assert.equal(shown.length, 1, `${article.entry} moved after it appeared: ${shown.join(' | ')}`);
		const [[title, opening, topRow, section]] = shown;
		assert.ok(title >= 0 && title < opening, 'The header appears with the text');
		assert.equal(topRow, opening, 'The top-of-page link starts level with the first row of prose');
		assert.equal(section, opening + 1, 'The first heading sits right below the top-of-page link');
	}
	// The last heading is too close to EOF to sit at the top. Every painted
	// frame of a jump should already put it at its bounded position.
	const conclusion = page.locator('.nvim-link[title="#conclusion"]');
	const outlinePosition = await conclusion.boundingBox();
	const jumpFrames = await watchFrames(page, ['## Conclusion']);
	await conclusion.click();
	await page.waitForURL((url) => url.hash === '#conclusion');
	const accent = 'rgb(255, 255, 255)';
	await expect(conclusion).toHaveCSS('color', accent);
	await onScreen(page, '## Conclusion');
	const heading = page
		.locator('.nvim-grid span:not(.nvim-link)')
		.filter({ hasText: /^(?:## )?Conclusion\s*$/ });
	await expect(heading).toHaveCSS('background-color', 'rgb(57, 66, 77)');
	const visible = (await jumpFrames()).filter(([row]) => row >= 0);
	assert.equal(visible.length, 1, 'The last section moves after its first paint: ' + visible);
	assert.deepEqual(
		await conclusion.boundingBox(),
		outlinePosition,
		'The outline moved during a section jump',
	);
	await expect(conclusion).not.toHaveCSS('color', accent);
	await expect(heading).not.toHaveCSS('background-color', 'rgb(57, 66, 77)');
	const again = await watchFrames(page, ['## Conclusion']);
	await conclusion.click();
	await expect(conclusion).toHaveCSS('color', accent);
	await expect(heading).toHaveCSS('background-color', 'rgb(57, 66, 77)');
	assert.ok(
		(await again()).every(([row]) => row === visible[0][0]),
		'Repeated section click moved the text',
	);
	// An unchanged fragment must still jump back after the reader scrolls away.
	await lua("vim.cmd('normal! ggzt')");
	await onScreen(page, sparse.opening);
	await conclusion.click();
	await onScreen(page, '## Conclusion');
	await press(page, sparse.entry);
	await onScreen(page, sparse.opening);
	await page.waitForURL((url) => !url.hash);
	await page.goBack();
	await onScreen(page, '## Conclusion');
	await press(page, z.entry);
	await onScreen(page, z.opening);
	await press(page, sparse.entry);
	await onScreen(page, sparse.opening);

	// Keep the last complete grid while a busy editor has yet to acknowledge
	// the browser's new dimensions. Superseded sizes should never reach it.
	const renderedTitle = page.locator('.nvim-article-title').first();
	const titleLeft = (await renderedTitle.boundingBox()).x;
	const titleFont = await renderedTitle.evaluate((title) => getComputedStyle(title).fontSize);
	const viewport = page.viewportSize();
	const duringResize = await watchFrames(page, [sparse.title, sparse.opening]);
	const sent = await withBacklog(page, async () => {
		for (const width of [800, 480, 1250, viewport.width]) {
			await page.setViewportSize({ ...viewport, width });
			await page.evaluate(
				() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
			);
			assert.equal(
				(await renderedTitle.boundingBox()).x,
				titleLeft,
				'The previous grid stretched during resize',
			);
			assert.equal(
				await renderedTitle.evaluate((title) => getComputedStyle(title).fontSize),
				titleFont,
				'The previous grid switched to the phone font before its replacement arrived',
			);
		}
	});
	assert.ok(sent <= 1, `A stalled worker received ${sent} intermediate resize requests`);
	assert.ok(
		(await duringResize()).every(([title, opening]) => title >= 0 && opening >= 0),
		'The title and body must remain painted throughout the resize',
	);
	// Neovim flushes a new grid's dimensions before it sends the actual rows.
	// This settled resize must paint the new article directly over the old one.
	const settled = await watchFrames(page, [sparse.title, sparse.opening]);
	await page.setViewportSize({ ...viewport, width: viewport.width + 70 });
	await page.waitForFunction(() => {
		const grid = document.querySelector('.nvim-grid > [aria-hidden]');
		return Math.abs(grid.getBoundingClientRect().width - innerWidth) <= 1;
	});
	assert.ok(
		(await settled()).every(([title, opening]) => title >= 0 && opening >= 0),
		'Neovim briefly painted an empty grid while resizing',
	);
	// A drag also passes through pixels between two terminal column widths.
	// The explorer's text must keep its glyph size and position at every step.
	const cellWidth = await page
		.locator('.nvim-grid > span')
		.evaluate((probe) => probe.getBoundingClientRect().width / 64);
	const start = Math.ceil(Math.ceil((viewport.width + 70) / cellWidth) * cellWidth);
	const glyphs = [];
	for (let width = start; width < start + Math.floor(cellWidth) - 1; width++) {
		await page.setViewportSize({ ...viewport, width });
		await page.waitForFunction(
			() =>
				Math.abs(
					document.querySelector('.nvim-grid > [aria-hidden]').getBoundingClientRect().width -
						innerWidth,
				) < 1,
		);
		glyphs.push(
			await page
				.locator('.nvim-tree-entry')
				.filter({ hasText: 'README.md' })
				.first()
				.evaluate((entry) => {
					const range = document.createRange();
					range.selectNodeContents(entry);
					const { left, width } = range.getBoundingClientRect();
					return [left, width];
				}),
		);
	}
	assert.deepEqual(
		glyphs,
		glyphs.map(() => glyphs[0]),
		'Resizing between terminal columns distorted the explorer text',
	);
	await expectArticleCentered(page);
	for (const path of ['projects/gors.md', 'talks/2018-09-27-resilience-why-how-what.md']) {
		await lua("require('blog_workspace').open(...)", path);
		await expectArticleCentered(page);
	}
	// An explorer click composes the windows. A native command paints the
	// document from an autocommand.
	for (const [project, open] of [
		[gors, () => press(page, gors.entry)],
		[
			unfold,
			async () => {
				await page.keyboard.press('Escape');
				await page.keyboard.insertText(':edit ' + unfold.path);
				await page.keyboard.press('Enter');
			},
		],
	] as const) {
		const frames = await watchFrames(page, [project.title, project.caption, project.opening]);
		await open();
		await onScreen(page, project.opening);
		const shown = (await frames()).filter(([, , opening]) => opening >= 0);
		assert.equal(shown.length, 1, `The figure moved the text below it: ${shown.join(' | ')}`);
		const [[title, caption, opening]] = shown;
		assert.ok(title >= 0 && title < caption && caption < opening, 'The figure opens the project');
	}
	// A listing gives way to the explorer, the header and the text at once.
	await lua("require('blog_workspace').open('notes/')");
	await onScreen(page, '~aymeric/notes/');
	await onScreen(page, explorer, false);
	const frames = await watchFrames(page, [explorer, sparse.title, sparse.opening]);
	await press(page, sparse.entry);
	await onScreen(page, sparse.opening);
	const shown = (await frames()).filter(([, , opening]) => opening >= 0);
	assert.equal(shown.length, 1, `The article moved after it appeared: ${shown.join(' | ')}`);
	const [[tree, title, opening]] = shown;
	assert.ok(tree >= 0 && title >= 0 && title < opening);
}

// A phone shows the explorer above the document until one is chosen.
async function narrowLayout(editor: Editor) {
	const { page, lua } = editor;
	for (const article of [sparse, z]) {
		await onScreen(page, explorer);
		const frames = await watchFrames(page, [explorer, article.title, article.opening]);
		await press(page, article.entry);
		await onScreen(page, article.opening);
		const shown = (await frames()).filter(([, , opening]) => opening >= 0);
		assert.deepEqual(
			shown.map(([tree]) => tree),
			[-1],
			`${article.entry} moved after it appeared: ${shown.join(' | ')}`,
		);
		await headerKeepsItsRows(editor);
		await lua("require('blog_workspace').toggle_tree()");
	}
	// Closing the explorer returns its rows to the text, not to the header.
	await onScreen(page, explorer);
	await lua("require('blog_workspace').toggle_tree()");
	await onScreen(page, explorer, false);
	await headerKeepsItsRows(editor);
}

async function wrappedHeading({ page }: Editor) {
	await page.evaluate(() => {
		location.hash = 'modules-fetching-their-dependencies-on-the-global-context';
	});
	await onScreen(page, '### Modules fetching');
	const spans = page.locator('.nvim-grid span:not(.nvim-link)');
	const first = spans.filter({ hasText: /### Modules fetching/ });
	const last = spans.filter({ hasText: /^(?:global )?context\s*$/ });
	await expect(first).toHaveCSS('background-color', 'rgb(57, 66, 77)');
	await expect(last).toHaveCSS('background-color', 'rgb(57, 66, 77)');
	assert.ok((await first.boundingBox()).y < (await last.boundingBox()).y);
}

// A session can begin on a listing, whose window never held a document.
async function listingSession({ page, lua }: Editor) {
	await lua("require('blog_workspace').prepare_document(...)", sparse.path);
	await press(page, sparse.entry);
	await onScreen(page, sparse.title);
	assert.deepEqual(await lua('return {vim.wo.conceallevel, vim.wo.signcolumn}'), [2, 'yes:2']);
	const text = await page.locator('.nvim-grid').textContent();
	assert.ok(!text.includes('title: ' + sparse.title), 'A warmed article hides its front matter');
	assert.ok(text.includes(sparse.opening), 'A warmed article renders its links');
}

export async function testFrames(browser: Browser, base: string) {
	const angular = '/notes/2014-10-12-properly-shim-angularjs-applications-using-browserify.md';
	for (const [check, url, width] of [
		[wideLayout, base, 1390],
		[narrowLayout, base, 700],
		[listingSession, base + '/notes/', 1390],
		[wrappedHeading, base + angular, 320],
	] as const) {
		const context = await browser.newContext({
			viewport: { width, height: 900 },
			reducedMotion: 'reduce',
		});
		try {
			const page = await context.newPage();
			await page.addInitScript(captureWorker);
			await page.goto(url);
			await page.waitForFunction(() =>
				document.activeElement?.matches('body.editing #nvim-host textarea'),
			);
			await check({ page, lua: nativeAssertions(page) });
		} finally {
			await context.close();
		}
	}
	console.log('Article, figure, explorer and directory navigation each painted one frame.');
}
