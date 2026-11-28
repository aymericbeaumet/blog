import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

export async function testWorkbench(browser: Browser, base: string) {
	const context = await browser.newContext({
		viewport: { width: 1280, height: 850 },
		reducedMotion: 'reduce',
	});
	const page = await context.newPage();
	await page.addInitScript(captureWorker);
	const lua = nativeAssertions(page);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	const editor = page.locator('#nvim-host textarea');
	const activeFile = () => page.locator('body').getAttribute('data-active-file');
	const slug = 'faster-git-clones-with-sparse-checkouts';
	const note = 'notes/2022-07-23-' + slug + '.md';
	const noteUrl = '/' + note;
	const ex = async (text: string) => {
		await editor.focus();
		await page.keyboard.press('Escape');
		await page.keyboard.insertText(':' + text);
		await page.keyboard.press('Enter');
	};
	const visible = (text: string) =>
		page.waitForFunction(
			(value) => document.querySelector<HTMLElement>('.nvim-grid')?.innerText.includes(value),
			text,
		);
	const clickText = async (text: string, status = false) => {
		await page.mouse.click(...(await gridPoint(page, text, status)));
	};
	const clickStatus = (text: string) => clickText(text, true);
	const highlightedFile = (filename: string) =>
		page.waitForFunction((part) => {
			return [
				...document.querySelectorAll<HTMLElement>('.nvim-grid > div[aria-hidden=true] span'),
			].some(
				(span) =>
					span.textContent.includes(part) &&
					span.style.fontWeight === 'bold' &&
					Boolean(span.style.backgroundColor),
			);
		}, filename);
	async function assertNative(label: string, expression: string) {
		await ex("lua print('" + label + ": '..tostring(" + expression + '))');
		await visible(label + ': true');
		await dismissPrompt();
	}
	async function dismissPrompt() {
		const prompt = 'Press ENTER or type command to continue';
		if ((await page.locator('.nvim-grid').innerText()).includes(prompt)) {
			await page.keyboard.press('Enter');
			await page.waitForFunction(
				(text) => !document.querySelector<HTMLElement>('.nvim-grid').innerText.includes(text),
				prompt,
			);
		}
	}
	async function checkDisk() {
		const source = fileURLToPath(new URL('../~aymeric/', import.meta.url));
		const entries = await readdir(source, { recursive: true, withFileTypes: true });
		const names = entries
			.filter((x) => x.isFile())
			.map((x) => relative(source, join(x.parentPath, x.name)))
			.sort();
		const hash = (contents: string) => createHash('sha256').update(contents).digest('hex');
		await ex(
			"lua local paths={}; local function walk(path) local dir=vim.uv.fs_scandir(vim.env.HOME..'/'..path); while true do local n,k=vim.uv.fs_scandir_next(dir); if not n then break end; if n:sub(1,1)~='.' then if k=='directory' then walk(path..n..'/') else table.insert(paths,path..n) end end end end; walk(''); table.sort(paths); print(vim.fn.sha256(table.concat(paths,string.char(10))))",
		);
		await visible(hash(names.join('\n')));
		await dismissPrompt();
		const archive = names.find((name) => name.endsWith('.tgz'));
		assert.ok(archive);
		const requests = () =>
			requestedAssets.filter((url) => new URL(url).pathname === '/' + archive).length;
		assert.equal(requests(), 0, 'Expanding directories does not fetch the archive.');
		const bytes = await readFile(join(source, archive));
		await ex(
			"lua local f=assert(io.open(vim.env.HOME..'/" +
				archive +
				"','rb')); local bytes=f:read('*a'); f:close(); print(vim.fn.sha256((bytes:gsub('.',function(c) return string.format('%02x',c:byte()) end))))",
		);
		await visible(hash(bytes.toString('hex')));
		await dismissPrompt();
		assert.equal(requests(), 1, 'Neovim loaded the original binary on its first read.');
	}
	const requestedAssets: string[] = [];
	context.on('request', (request) => requestedAssets.push(request.url()));
	async function fullscreen() {
		assert.ok(
			await page.evaluate(() => {
				const rect = document.querySelector('#nvim-host').getBoundingClientRect();
				return (
					Math.abs(rect.left) < 2 &&
					Math.abs(rect.top) < 2 &&
					Math.abs(rect.width - innerWidth) < 2 &&
					Math.abs(rect.height - innerHeight) < 2
				);
			}),
			'The attached editor covers the viewport.',
		);
		assert.equal(await page.locator('[data-action]:visible').count(), 0);
	}
	try {
		await page.goto(base);
		await page.waitForSelector('body.editing .nvim-grid');
		await visible('Aymeric Beaumet');
		assert.equal(await activeFile(), 'README.md');
		assert.equal(
			await page.locator('.nvim-image').count(),
			0,
			'The home README has no decorative portrait.',
		);
		await fullscreen();
		await visible('~aymeric/');
		const status = await page
			.locator('.nvim-grid > div[aria-hidden=true] > div')
			.last()
			.innerText();
		assert.match(status, /~aymeric\/README\.md/);
		assert.doesNotMatch(status, /\b(?:Files|Find|Edit|Reader)\b/);
		await highlightedFile('README.md');
		await assertNative(
			'Home focus',
			"vim.fn.expand('%:t') == 'README.md' and vim.wo.colorcolumn == ''",
		);
		await assertNative(
			'Bundled module paths',
			"vim.tbl_isempty(vim.tbl_filter(function(p) return not vim.startswith(p, '/nvim/') end, vim.split(package.path, ';', {plain=true, trimempty=true})))",
		);
		// Type through the browser's real keyboard path, including native Ex completion.
		await page.keyboard.type(':set shiftwid');
		await page.keyboard.press('Tab');
		await visible(':set shiftwidth');
		await page.keyboard.type('=6');
		await page.keyboard.press('Enter');
		await assertNative('Completed option', 'vim.bo.shiftwidth == 6');
		await page.keyboard.type(':set number');
		await editor.evaluate((el) => el.blur());
		await page.keyboard.press('Enter');
		await assertNative('Refocused command', 'vim.wo.number');
		await page.keyboard.type(':set number?');
		await page.keyboard.press('Enter');
		await visible('Press ENTER or type command to continue');
		await page.keyboard.press('Enter');
		await ex('set nonumber shiftwidth=4');
		await visible('› assets');
		await visible('⌄ notes');
		const historyBeforeWarmup = await page.evaluate(() => history.length);
		await ex("lua require('blog_workspace').prepare_document('" + note + "')");
		await assertNative(
			'Prepared article',
			"vim.fn.bufloaded(vim.env.HOME..'/" +
				note +
				"') == 1 and vim.fn.buflisted(vim.env.HOME..'/" +
				note +
				"') == 0 and vim.fn.expand('%:t') == 'README.md'",
		);
		assert.equal(await activeFile(), 'README.md');
		assert.equal(await page.evaluate(() => history.length), historyBeforeWarmup);
		// The home's landing address.
		assert.equal(new URL(page.url()).pathname, '/README.md');
		await checkDisk();
		await page.goto(base);
		await page.waitForSelector('body.editing .nvim-grid');
		await visible('⌄ notes');
		await visible('2022-07-23');
		// A double-click is a single activation even when collapsing a directory
		// immediately changes the rows below the pointer.
		await page.mouse.dblclick(...(await gridPoint(page, '⌄ notes')));
		await visible('› notes');
		await page.mouse.dblclick(...(await gridPoint(page, '› notes')));
		await visible('⌄ notes');
		const historyEntries = await page.evaluate(() => history.length);
		await page.mouse.dblclick(...(await gridPoint(page, '2022-07-23')));
		await page.waitForURL(base + noteUrl);
		assert.equal(await activeFile(), note);
		assert.equal(await page.evaluate(() => history.length), historyEntries + 1);
		await page.waitForFunction(() =>
			document.querySelector('#reader h1')?.textContent.includes('Faster git clones'),
		);
		assert.equal(
			new URL(await page.locator('link[rel=canonical]').getAttribute('href')).pathname,
			noteUrl,
		);
		await highlightedFile('2022-07-23');
		await assertNative(
			'Article focus',
			"vim.fn.expand('%:t') == '" + note.slice(6) + "' and vim.wo.colorcolumn == ''",
		);
		await page.goBack();
		await page.waitForFunction(() => document.body.dataset.activeFile === 'README.md');
		await ex('edit field-notes.md');
		await page.waitForURL('**/*#file=field-notes.md');
		await ex(
			"lua vim.api.nvim_buf_set_lines(0,0,-1,false,{string.rep('wrapped text ',30),'second','third','fourth'}); vim.api.nvim_win_set_cursor(0,{1,0})",
		);
		const cursor = () => lua<[number, number]>("return {vim.fn.line('.'), vim.fn.virtcol('.')}");
		await page.keyboard.press('j');
		await expect
			.poll(async () => {
				const [line, column] = await cursor();
				return line === 1 && column > 1;
			})
			.toBe(true);
		await page.keyboard.press('k');
		await expect.poll(cursor).toEqual([1, 1]);
		await page.keyboard.type('2j');
		await expect.poll(async () => (await cursor())[0]).toBe(3);
		await page.keyboard.type('2k');
		await expect.poll(async () => (await cursor())[0]).toBe(1);
		await ex(
			"lua vim.keymap.set('i','<F7>',function() vim.g.test_unnumbered=not (vim.wo.number or vim.wo.relativenumber) end,{buffer=true}); vim.api.nvim_buf_set_lines(0,0,-1,false,{''})",
		);
		await page.keyboard.press('i');
		await page.keyboard.press('F7');
		await page.keyboard.press('Escape');
		await assertNative(
			'No line numbers in Insert or Normal mode',
			'vim.g.test_unnumbered and not (vim.wo.number or vim.wo.relativenumber)',
		);
		await page.keyboard.press('i');
		await page.keyboard.type('Saved locally.');
		await visible('Saved locally.');
		await ex('write');
		await page.waitForFunction(() =>
			Object.values(localStorage).some((value) => value.includes('Saved locally.')),
		);
		await page.reload();
		await page.waitForSelector('body.editing .nvim-grid');
		await visible('Saved locally.');
		assert.equal(await activeFile(), 'field-notes.md');
		await ex('edit README.md');
		await page.waitForURL(base + '/README.md');
		// Capture the full list from Telescope's active finder, including off-screen entries.
		await ex(
			"lua vim.keymap.set('i','<F8>',function() local entries=require('telescope.actions.state').get_current_picker(vim.api.nvim_get_current_buf()).finder.results; vim.g.hidden_menu_count=#vim.tbl_filter(function(e) return e.value:match('^tags/') or e.value:match('/index%.md$') end,entries) end)",
		);
		await page.keyboard.press('Meta+k');
		await visible('Find a file');
		await visible('INSERT');
		await page.keyboard.press('F8');
		await page.keyboard.type('field-notes');
		await visible('› field-notes.md');
		await page.keyboard.press('Enter');
		await page.waitForURL('**/*#file=field-notes.md');
		await visible('Saved locally.');
		await ex("echo 'Hidden menu entries: ' . g:hidden_menu_count");
		await visible('Hidden menu entries: 0');
		await ex('edit ' + note);
		await page.waitForURL(base + noteUrl);
		await ex('Reader');
		await page.waitForSelector('body:not(.editing)');
		assert.match(await page.locator('#reader h1').innerText(), /Faster git clones/);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(base + noteUrl);
		await page.waitForSelector('body.editing .nvim-grid');
		await fullscreen();
		await assertNative(
			'Mobile content focused',
			"require('nvim-tree.api').tree.is_visible() and vim.fn.expand('%:t') == '" +
				note.slice(6) +
				"'",
		);
		await page.mouse.move(55, 55);
		// Scroll the shallow tree pane in trackpad-sized increments so both talks stay visible.
		const firstRow = page.locator('.nvim-grid > div[aria-hidden=true] > div').first();
		for (let step = 0; step < 16; step++) {
			if ((await page.locator('.nvim-grid').innerText()).includes('2018-09-27')) break;
			const before = await firstRow.textContent();
			await page.mouse.wheel(0, 90);
			await page.waitForFunction(
				(prior) =>
					document.querySelector('.nvim-grid > div[aria-hidden=true] > div').textContent !== prior,
				before,
				{ timeout: 2500 },
			);
		}
		await visible('2018-09-27');
		const tree = await page.locator('.nvim-grid').innerText();
		assert.ok(
			tree.indexOf('2018-11-20') >= 0 && tree.indexOf('2018-11-20') < tree.indexOf('2018-09-27'),
		);
		assert.doesNotMatch(tree, /[›⌄] tags\b|\bindex\.md\b/);
		const talkSlug = 'automatic-persisted-queries-why-does-it-matter';
		const talkFile = 'talks/2018-11-20-' + talkSlug + '.md';
		const talkUrl = '/' + talkFile;
		await clickText('2018-11-20');
		await page.waitForURL(base + talkUrl);
		assert.equal(await activeFile(), talkFile);
		await page.waitForFunction(
			() => !document.querySelector<HTMLElement>('.nvim-grid').innerText.includes('2018-09-27'),
		);
		await clickStatus('~aymeric/');
		await visible('2018-09-27');
		// These two saved files emulate a returning browser from before the path change.
		await page.evaluate((oldTalk) => {
			localStorage.setItem('aymeric.nvim.file.v1/scratch.md', 'Previously saved scratch.');
			localStorage.setItem(
				'aymeric.nvim.file.v1/talks/' + oldTalk + '.md',
				'Previously edited talk.',
			);
		}, talkSlug);
		await page.reload();
		await page.waitForSelector('body.editing .nvim-grid');
		await visible('Previously edited talk.');
		assert.equal(await activeFile(), talkFile);
		const canonical = await page.locator('link[rel=canonical]').getAttribute('href');
		assert.equal(new URL(canonical).pathname, talkUrl);
		await ex('edit scratch.md');
		await page.waitForURL('**/*#file=scratch.md');
		await visible('Previously saved scratch.');
		// Filtered pages remain published and independently addressable.
		const tag = await page.evaluate(async () =>
			(await (await fetch(document.body.dataset.catalog)).json()).find(
				(f: { path: string; url: string }) => f.path.startsWith('tags/') && f.url !== '/tags/',
			),
		);
		for (const { url, path } of [{ url: '/talks/', path: 'talks/' }, tag]) {
			await page.goto(base + url);
			await page.waitForSelector('body.editing .nvim-grid');
			assert.equal(await activeFile(), path);
			assert.equal(
				new URL(await page.locator('link[rel=canonical]').getAttribute('href')).pathname,
				url,
			);
		}
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		assert.deepEqual(errors, []);
		console.log(
			'Native tree mouse navigation, dated permalinks, browser history, Telescope shortcuts, mobile layout and private saves passed.',
		);
	} finally {
		await context.close();
	}
}
