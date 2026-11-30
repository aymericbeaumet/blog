import assert from 'node:assert/strict';
import type { Browser, BrowserContext, Page } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

type Editor = {
	page: Page;
	context: BrowserContext;
	base: string;
	lua: ReturnType<typeof nativeAssertions>;
};

const sparse = 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md';
const gridText = (page: Page) => page.locator('.nvim-grid').innerText();
const filetype = ({ lua }: Editor) => lua<string>('return vim.bo.filetype');
const press = async (page: Page, text: string, button: 'left' | 'right' | 'middle' = 'left') =>
	page.mouse.click(...(await gridPoint(page, text)), { button });
const picker =
	"local picker = require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf()) ";

async function openFinder(editor: Editor) {
	await editor.page.keyboard.press('Control+k');
	await expect.poll(() => filetype(editor)).toBe('TelescopePrompt');
	// Telescope selects its first result once it has scored them all.
	await expect
		.poll(() => gridText(editor.page))
		.toMatch(/unfold\.md[^]*\d+ \/ \d+|\d+ \/ \d+[^]*unfold\.md/);
}

// The finder follows the pointer: moving over a result previews it and a click
// opens it.
async function finderPointer(editor: Editor) {
	const { page, lua, base } = editor;
	const selected = () =>
		lua<string>(
			"local entry = require('telescope.actions.state').get_selected_entry(); return entry and entry.value or ''",
		);
	await openFinder(editor);
	await expect.poll(selected).toBe('README.md');
	await page.mouse.move(...(await gridPoint(page, 'gors.md')), { steps: 3 });
	await expect.poll(selected).toBe('projects/gors.md');
	// Bare names fill the list. The preview says where its file lives.
	await expect.poll(() => gridText(page)).toContain('~aymeric/projects/gors.md');
	await expect.poll(() => gridText(page)).toContain('Since 2021');
	// The blank cells after a short name belong to its row.
	const [x, y] = await gridPoint(page, 'learn.md');
	await page.mouse.move(x + 200, y, { steps: 3 });
	await expect.poll(selected).toBe('projects/learn.md');
	// A pointer at rest leaves the arrow keys alone.
	await page.keyboard.press('ArrowDown');
	await expect.poll(selected).toBe('projects/pimp.md');

	// A press on the picker's own frame is not a press outside it.
	await press(page, 'click to open');
	await page.waitForTimeout(250);
	assert.equal(await filetype(editor), 'TelescopePrompt');
	// The home's landing address.
	assert.equal(new URL(page.url()).pathname, '/README.md');
	// One click opens a result, which the pointer has previewed on its way.
	const squeeze = await gridPoint(page, 'squeeze.md');
	await page.mouse.click(...squeeze);
	await page.waitForURL(base + '/projects/squeeze.md');
	await expect.poll(() => filetype(editor)).toBe('markdown');
	// The second press of a double click finds the page that the first one
	// uncovered. It still belongs to the picker.
	await page.mouse.down({ clickCount: 2 });
	await page.mouse.up({ clickCount: 2 });
	await page.waitForTimeout(300);
	assert.equal(new URL(page.url()).pathname, '/projects/squeeze.md');
	assert.equal(await lua('return vim.api.nvim_get_mode().mode'), 'n');

	// The preview stands for its file: a click opens it too.
	await openFinder(editor);
	await page.mouse.move(...(await gridPoint(page, 'unfold.md')), { steps: 3 });
	await expect.poll(selected).toBe('projects/unfold.md');
	// It draws the pictures of that file as the document does.
	await page.locator('.nvim-image[alt^="Western Europe"]').waitFor();
	const preview = await lua<number[]>(
		picker +
			'local r = vim.fn.getwininfo(picker.preview_win)[1]; return {(r.wincol + r.width / 2) / vim.o.columns, (r.winrow + r.height / 2) / vim.o.lines}',
	);
	const { width, height } = page.viewportSize()!;
	await page.mouse.click(preview[0] * width, preview[1] * height);
	await page.waitForURL(base + '/projects/unfold.md');
	// That press was the picker's and places no cursor in the document.
	await expect.poll(() => filetype(editor)).toBe('markdown');
	await page.waitForTimeout(150);
	const block = '.nvim-grid span[style*="rgb(245, 185, 108)"][style*="color: rgb(24, 26, 27)"]';
	assert.equal(await page.locator(block).count(), 0);

	// A pointer that moves while the finder opens keeps its row, though
	// Telescope selects its first result each time it has scored them.
	await openFinder(editor);
	const pimp = await gridPoint(page, 'pimp.md');
	await page.keyboard.press('Escape');
	await expect.poll(() => filetype(editor)).toBe('markdown');
	await page.keyboard.press('Control+k');
	await page.locator('.picker-open').waitFor();
	await page.mouse.move(...pimp, { steps: 3 });
	await expect.poll(selected).toBe('projects/pimp.md');
	await page.waitForTimeout(600);
	assert.equal(await selected(), 'projects/pimp.md');

	await page.mouse.click(12, height - 60);
	await expect.poll(() => filetype(editor)).toBe('markdown');

	// A press that arrives as early, from a pointer at rest, waits for the
	// scores and opens the result that appears under it.
	await page.locator('.picker-open').waitFor({ state: 'detached' });
	await page.mouse.move(...pimp);
	await page.keyboard.press('Control+k');
	await page.locator('.picker-open').waitFor();
	await page.mouse.down();
	await page.mouse.up();
	await page.waitForURL(base + '/projects/pimp.md');
	await expect(page.locator(block)).toHaveCount(0);

	await openFinder(editor);
	await page.keyboard.type('dotfiles');
	await expect.poll(selected).toBe('projects/dotfiles.md');
	await page.keyboard.press('Enter');
	await page.waitForURL(base + '/projects/dotfiles.md');
	await expect.poll(() => filetype(editor)).toBe('markdown');
	await expect(page.locator('.nvim-grid')).toHaveAttribute('data-mode', 'normal');
	await expect(page.locator(block)).toHaveCount(0);
	await page.keyboard.press('v');
	await expect(page.locator(block)).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(page.locator(block)).toHaveCount(0);
}

// A wheel gesture moves the preview once per frame, however many rows it spans.
async function previewWheel(editor: Editor) {
	const { page, lua } = editor;
	await openFinder(editor);
	await page.keyboard.type('nurture');
	await expect.poll(() => gridText(page)).toContain('I see writing code');
	const view = () =>
		lua<number[]>(
			picker +
				'return vim.api.nvim_win_call(picker.preview_win, function() local v = vim.fn.winsaveview(); return {v.topline, v.skipcol} end)',
		);
	const rect = await lua<number[]>(
		picker +
			'local r = vim.fn.getwininfo(picker.preview_win)[1]; return {(r.wincol + r.width / 2) / vim.o.columns, (r.winrow + r.height / 2) / vim.o.lines}',
	);
	const { width, height } = page.viewportSize()!;
	await page.mouse.move(rect[0] * width, rect[1] * height);
	const cell = await page.evaluate(
		() =>
			document.querySelector('.nvim-grid > [aria-hidden] > div')!.getBoundingClientRect().height,
	);
	// A long gesture must not queue work behind it. Neovim answers the next
	// request once it has caught up.
	for (let n = 0; n < 40; n++) {
		await page.mouse.wheel(0, n < 20 ? 30 : -30);
		await page.waitForTimeout(16);
	}
	const sent = Date.now();
	await view();
	const lag = Date.now() - sent;
	assert.ok(lag < 700, `The preview was still scrolling ${lag} ms after the gesture`);
	// The last row stops at the bottom of the pane.
	for (let n = 0; n < 12; n++) await page.mouse.wheel(0, 30 * cell);
	await expect.poll(() => gridText(page)).toContain('you will be rewarded.');
	const end = await view();
	await page.mouse.wheel(0, 30 * cell);
	await page.waitForTimeout(250);
	assert.deepEqual(await view(), end);
	const pane = await lua<number[]>(
		picker +
			'local r = vim.fn.getwininfo(picker.preview_win)[1]; return {r.winrow - 1, r.wincol - 1, r.width, r.height}',
	);
	const lines = await page
		.locator('.nvim-grid > [aria-hidden] > div')
		.evaluateAll(
			(rows, [top, left, width, height]) =>
				rows
					.slice(top, top + height)
					.map((row) => row.textContent.slice(left, left + width).trim()),
			pane,
		);
	const last = lines.findLastIndex((line) => line.includes('you will be rewarded.'));
	assert.ok(
		last >= lines.length - 2,
		'The preview stops on its last row: ' + last + ' of ' + lines.length,
	);
	await page.mouse.wheel(0, -4 * cell);
	await expect.poll(async () => (await view()).join()).not.toBe(end.join());
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect.poll(() => filetype(editor)).toBe('markdown');
}

// The first row of the explorer folds every folder, then unfolds them.
async function rootRow({ page }: Editor) {
	const label = page.locator('.nvim-tree-entry').filter({ hasText: '~aymeric/' }).first();
	const [labelX, y] = await gridPoint(page, '~aymeric/');
	const root = [3, y] as const;
	assert.match(await label.locator('..').textContent(), /^  ~aymeric\//);
	assert.ok(labelX > root[0]);
	await expect.poll(() => gridText(page)).toContain('⌄ notes');
	await page.mouse.click(...root);
	await expect.poll(() => gridText(page)).toContain('› notes');
	assert.ok(!(await gridText(page)).includes('⌄'));
	await page.mouse.click(...root);
	await expect.poll(() => gridText(page)).toContain('⌄ talks');
	const unfolded = await gridText(page);
	// Each index leads its folder, and the originals stay folded.
	for (const name of ['NOTES.md', 'PROJECTS.md', 'TALKS.md', '› assets', '› tags'])
		assert.ok(unfolded.includes(name), name);
	assert.ok(unfolded.indexOf('TALKS.md') < unfolded.indexOf('› assets'));
	assert.ok(unfolded.indexOf('› assets') < unfolded.indexOf('› tags'));
	assert.ok(!unfolded.includes('TAGS.md'));
	await press(page, '› tags');
	await expect.poll(() => gridText(page)).toContain('TAGS.md');
	await press(page, '⌄ tags');
	await expect.poll(() => gridText(page)).not.toContain('TAGS.md');
	assert.ok(unfolded.indexOf('NOTES.md') < unfolded.indexOf('2022-08-19'));
}

// The open file tints its whole row of the explorer and the cursor line tints
// another, so neither band stops where a name ends.
async function explorerRows({ page }: Editor) {
	const look = (name: string) =>
		page.evaluate((name) => {
			for (const row of document.querySelectorAll('.nvim-grid > div[aria-hidden=true] > div')) {
				const cells = [...row.querySelectorAll('.nvim-tree-entry, .nvim-tree-space')];
				const text = cells.map((cell) => cell.textContent).join('');
				if (!text.trimEnd().endsWith(name)) continue;
				const label = cells.findLast((cell) => cell.matches('.nvim-tree-entry'))!;
				return {
					bands: [...new Set(cells.map((cell) => getComputedStyle(cell).backgroundColor))],
					ink: getComputedStyle(label).color,
				};
			}
		}, name);
	const open = (await look('README.md'))!;
	const idle = (await look('learn.md'))!;
	assert.equal(open.bands.length, 1, 'The open file tints its whole row');
	assert.equal(idle.bands.length, 1);
	assert.notEqual(open.bands[0], idle.bands[0]);
	assert.notEqual(open.ink, idle.ink, 'The open file takes its own color');

	const rowEnd = page.locator('.nvim-tree-space[title="~aymeric/projects/gors.md"]').last();
	await rowEnd.hover();
	assert.equal(await rowEnd.evaluate((cell) => getComputedStyle(cell).cursor), 'pointer');
	await rowEnd.click();
	await expect.poll(() => look('gors.md')).toEqual(open);
	assert.deepEqual((await look('README.md'))!.bands, idle.bands);

	// A folder takes the cursor and leaves the document open.
	await press(page, '⌄ talks');
	await expect.poll(async () => (await look('talks'))!.bands).not.toEqual(idle.bands);
	const cursor = (await look('talks'))!.bands;
	assert.equal(cursor.length, 1, 'The cursor line tints its whole row');
	assert.notEqual(cursor[0], open.bands[0]);
	assert.deepEqual(await look('gors.md'), open);
}

// A secondary click names what the pointer is over and the ways around.
async function documentMenu(editor: Editor) {
	const { page, context, lua, base } = editor;
	await lua("require('blog_workspace').open('README.md')");
	await expect.poll(() => gridText(page)).toContain('Beside');
	await press(page, 'Beside', 'right');
	await expect.poll(() => gridText(page)).toContain('Open Link in New Tab');
	const menuSize = () =>
		lua<[number, number, number]>(
			picker +
				'return {vim.api.nvim_win_get_width(picker.results_win), vim.api.nvim_win_get_height(picker.results_win), #picker.finder.results}',
		);
	const [width, height, choices] = await menuSize();
	assert.ok(width <= 44, 'The desktop action menu fits a single column of commands.');
	assert.equal(height, choices, 'Each menu option gets one result row.');
	assert.doesNotMatch(await gridText(page), /\d+ \/ \d+/);
	if (context.browser()!.browserType().name() === 'chromium') {
		await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
		await press(page, 'Copy Link Address');
		await page.waitForFunction(
			() => document.querySelector('#notice')?.textContent === 'Link copied.',
		);
		assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://beside.com/');
	} else await page.keyboard.press('Escape');
	await expect.poll(() => filetype(editor)).toBe('markdown');

	await lua("require('blog_workspace').open(...)", sparse);
	await expect.poll(() => gridText(page)).toContain('We at REKKI');
	await press(page, 'working on a monorepo', 'right');
	await expect.poll(() => gridText(page)).toContain('Jump to a Section');
	assert.ok(!(await gridText(page)).includes('Open Link'), 'Plain text offers no link');
	const [, plainHeight, plainChoices] = await menuSize();
	assert.ok(plainChoices < choices);
	assert.equal(plainHeight, plainChoices);
	await press(page, 'Jump to a Section');
	await expect.poll(() => gridText(page)).toContain('Shallow clones');
	// The second press of a double click meets the list that the first one
	// opened. It is not a choice from that list.
	await page.mouse.down({ clickCount: 2 });
	await page.mouse.up({ clickCount: 2 });
	await page.waitForTimeout(250);
	assert.equal(await filetype(editor), 'TelescopePrompt');
	assert.equal(new URL(page.url()).hash, '');
	await press(page, 'Conclusion');
	await page.waitForURL((url) => url.hash === '#conclusion');
	await expect.poll(() => lua('return vim.api.nvim_get_current_line()')).toBe('## Conclusion');
	await expect.poll(() => filetype(editor)).toBe('markdown');
}

// As on any page, a modifier or the middle button asks for another tab.
async function otherTabs({ page, context, lua, base }: Editor) {
	await lua("require('blog_workspace').open('README.md')");
	await page.waitForURL((url) => url.pathname === '/README.md' || url.pathname === '/');
	await expect.poll(() => gridText(page)).toContain('Subscribe via RSS');
	const here = page.url();
	const tab = async (act: () => Promise<void>, expected: string) => {
		const [opened] = await Promise.all([context.waitForEvent('page', { timeout: 5000 }), act()]);
		try {
			await opened.waitForURL(expected, { timeout: 6500, waitUntil: 'commit' });
			assert.equal(page.url(), here);
		} finally {
			await opened.close();
			await page.bringToFront();
		}
	};
	await tab(() => press(page, 'Notes', 'middle'), base + '/notes/NOTES.md');
	await tab(async () => {
		await page.keyboard.down('Meta');
		try {
			await press(page, 'Projects');
		} finally {
			await page.keyboard.up('Meta');
		}
	}, base + '/projects/PROJECTS.md');
	await tab(() => press(page, 'gors.md', 'middle'), base + '/projects/gors.md');
	// Away from a link or a file, the middle button does nothing.
	const tabs = context.pages().length;
	await press(page, 'French software engineer', 'middle');
	await page.waitForTimeout(250);
	assert.equal(context.pages().length, tabs);
	assert.equal(page.url(), here);
}

// A figure sits in the middle of the text column, above its caption. Reading
// keys never leave the cursor on a row that the reader cannot see.
async function figures({ page, lua }: Editor) {
	const rule = page
		.locator('.nvim-grid span')
		.filter({ hasText: /^─{20,}$/ })
		.first();
	const cell = await page
		.locator('.nvim-grid > span')
		.evaluate((probe) => probe.getBoundingClientRect().width / probe.textContent.length);
	const openProject = async (destination: string) => {
		const context = page.context();
		const source = page.url();
		await context.route(destination, (route) => route.fulfill({ body: 'Project' }));
		try {
			const [tab] = await Promise.all([
				page.waitForEvent('popup'),
				page.locator('.nvim-image').first().click(),
			]);
			await tab.waitForURL(destination);
			assert.equal(page.url(), source);
			await tab.close();
		} finally {
			await context.unroute(destination);
		}
	};
	// Portrait and landscape figures share a width, even on short windows.
	for (const project of ['learn', 'die2nite-enhancer', 'gors']) {
		await lua(`require('blog_workspace').open('projects/${project}.md')`);
		const picture = page.locator(`.nvim-image[src*="${project}--"]`).first();
		await picture.waitFor();
		const { x, width } = (await picture.boundingBox())!;
		const column = await rule.boundingBox();
		const middle = column.x + column.width / 2;
		assert.ok(Math.abs(x + width / 2 - middle) <= cell, project + ' picture is centered');
		assert.ok(Math.abs(width - column.width * 0.75) <= cell * 2, project + ' figure width');
		if (project === 'die2nite-enhancer')
			await openProject('https://github.com/aymericbeaumet/die2nite-enhancer');
	}
	const image = page.locator('.nvim-image').first();
	const box = (await image.boundingBox())!;
	const caption = page
		.locator('.nvim-grid span')
		.filter({ hasText: /The Gors playground/ })
		.first();
	const text = (await caption.textContent())!;
	const label = (await caption.boundingBox())!;
	const written = text.trim().length * cell;
	const left = label.x + (text.length - text.trimStart().length) * cell;
	assert.ok(
		Math.abs(left + written / 2 - (box.x + box.width / 2)) <= cell,
		'The caption is centered',
	);
	assert.ok(label.y >= box.y + box.height - 1, 'The caption follows the picture');

	const hidden = `
		local row = vim.fn.line('.')
		for _, mark in ipairs(vim.api.nvim_buf_get_extmarks(0, -1, {row - 1, 0}, {row - 1, 0}, {details = true})) do
			if mark[4].conceal_lines then return true end
		end
		return false`;
	await page.locator('.nvim-grid textarea').focus();
	for (const key of ['j', 'j', 'k', 'k', 'G', 'j', 'k']) {
		await page.keyboard.press(key);
		await page.waitForTimeout(60);
		assert.equal(await lua(hidden), false, key + ' left the cursor on a hidden row');
	}
	await page.keyboard.press('g');
	await page.keyboard.press('g');
	await page.waitForTimeout(60);
	assert.equal(await lua(hidden), false);
	await openProject('https://gors.aymericbeaumet.com/');
	assert.ok(page.url().includes('/projects/gors.md'));
	// Opening the file from the workspace still gives it a full image buffer.
	await lua("require('blog_workspace').open('assets/gors--playground.png')");
	await page.waitForFunction(
		() => document.body.dataset.activeFile === 'assets/gors--playground.png',
	);
	await expect
		.poll(
			async () =>
				((await page.locator('.nvim-image').first().boundingBox())?.height ?? 0) / box.height,
		)
		.toBeGreaterThan(1.5);
	const alone = (await page.locator('.nvim-image').first().boundingBox())!;
	const view = await lua<number[]>(
		'local i = vim.fn.getwininfo(vim.api.nvim_get_current_win())[1]; return {i.wincol - 1 + i.textoff, i.width - i.textoff}',
	);
	assert.ok(Math.abs(alone.x + alone.width / 2 - (view[0] + view[1] / 2) * cell) <= cell);
	await expect.poll(() => gridText(page)).toContain('The Gors playground compiling Go');
}

export async function testMouse(browser: Browser, base: string) {
	const context = await browser.newContext({
		viewport: { width: 1390, height: 900 },
		reducedMotion: 'reduce',
		serviceWorkers: 'block',
	});
	try {
		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.addInitScript(captureWorker);
		const editor = { page, context, base, lua: nativeAssertions(page) };
		for (const check of [
			finderPointer,
			previewWheel,
			rootRow,
			explorerRows,
			documentMenu,
			otherTabs,
			figures,
		]) {
			// Each part starts from a fresh session on the home page.
			await page.goto(base);
			await page.waitForFunction(() =>
				document.activeElement?.matches('body.editing #nvim-host textarea'),
			);
			await check(editor);
		}
		assert.deepEqual(errors, []);
		console.log(
			'Finder hover, clicks and wheel, the folder toggle, explorer rows, the document menu, other tabs and figures passed.',
		);
	} finally {
		await context.close();
	}
}
