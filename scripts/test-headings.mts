import assert from 'node:assert/strict';
import { expect } from 'playwright/test';
import type { Page } from 'playwright';

type Lua = <T>(code: string, ...args: unknown[]) => Promise<T>;

export async function testPinnedHeadings(page: Page, lua: Lua) {
	const original = page.viewportSize()!;
	async function visibleHeader() {
		const rect = await lua<number[]>(
			`
			local owner=vim.api.nvim_get_current_win()
			for _,w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
				if vim.b[vim.api.nvim_win_get_buf(w)].blog_header_owner==owner then
					local i=vim.fn.getwininfo(w)[1]
					return {i.winrow-1,i.wincol-1,i.width,i.height}
				end
			end
			return {}
		`,
		);
		if (!rect.length) return [];
		return page
			.locator('.nvim-grid > [aria-hidden] > div')
			.evaluateAll(
				(rows, [y, x, width, height]) =>
					rows.slice(y, y + height).map((row) => row.textContent.slice(x, x + width).trim()),
				rect,
			);
	}
	const note = 'notes/2022-08-19-developers-please-nurture-your-coding-experience.md';
	await lua("require('blog_workspace').open(...)", note);
	const title = 'Developers, please nurture your coding experience';
	const rows = page.locator('.nvim-grid > [aria-hidden] > div');
	const titles = rows.filter({ hasText: title });
	await expect(titles).toHaveCount(1);
	const firstTitle = await titles.boundingBox();
	const openingRow = () =>
		rows.evaluateAll((lines) =>
			lines.findIndex((line) => line.textContent.includes('I see writing code')),
		);
	const initial = await openingRow();
	for (const direction of [5, 25, 5, 5, 25, 25]) {
		const before = await openingRow();
		await lua('vim.cmd.normal({args={string.char(...)},bang=true})', direction);
		await page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		);
		await expect(titles).toHaveCount(1);
		assert.equal((await titles.boundingBox()).y, firstTitle.y);
		const after = await openingRow();
		if (before >= 0 && after >= 0) {
			assert.ok(Math.abs(after - before) <= 1);
			assert.ok(direction === 5 ? after <= before : after >= before);
		}
	}
	await lua("vim.cmd('normal! ggzt')");
	await expect.poll(openingRow).toBe(initial);
	const tag = page.locator('.nvim-tag').filter({ hasText: /^#productivity$/ });
	const headerView = () =>
		lua<number[]>(`
		for _,w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
			if vim.b[vim.api.nvim_win_get_buf(w)].blog_header_owner then
				local view=vim.api.nvim_win_call(w,vim.fn.winsaveview)
				return {view.topline,view.leftcol}
			end
		end
		return {}
	`);
	await page.keyboard.press('v');
	const anchor = await lua("return vim.fn.getpos('v')");
	await tag.hover();
	await page.mouse.wheel(180, 240);
	await expect.poll(() => lua<number>("return vim.fn.line('w0')")).toBeGreaterThan(1);
	assert.deepEqual(await headerView(), [1, 0]);
	assert.equal(await lua('return vim.api.nvim_get_mode().mode'), 'v');
	assert.deepEqual(await lua("return vim.fn.getpos('v')"), anchor);
	await page.keyboard.press('Escape');
	await lua("vim.cmd('normal! ggzt')");
	await expect.poll(openingRow).toBe(initial);
	const tagBox = await tag.boundingBox();
	await page.keyboard.press('Control+k');
	await expect.poll(() => lua('return vim.bo.filetype')).toBe('TelescopePrompt');
	await page.mouse.move(tagBox.x, firstTitle.y / 2);
	await page.mouse.wheel(170, 170);
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
	);
	assert.deepEqual(await headerView(), [1, 0]);
	assert.equal(await lua('return vim.bo.filetype'), 'TelescopePrompt');
	await page.keyboard.press('Escape');
	await expect(titles).toHaveCount(1);
	await expect.poll(openingRow).toBe(initial);
	const talk = 'talks/2018-09-27-resilience-why-how-what.md';
	const expected =
		'Resilience: why, how, what? September 27, 2018 27 min watch #resilience #nodejs #french';
	const titleAndRule = async () => {
		const rows = await visibleHeader();
		const rule = rows.pop();
		if (rows.shift() !== '') return [];
		return [rows.join(' ').replace(/\s+/g, ' '), !!rule && /^─+$/.test(rule), rule?.length];
	};
	const rules = page.locator('.nvim-grid span').filter({ hasText: /^─{8,}$/ });
	await lua("require('blog_workspace').open(...)", talk);
	for (const width of [original.width, 320]) {
		await page.setViewportSize({ width, height: 670 });
		await lua("vim.cmd('normal! ggzt')");
		await expect(rules).toHaveCount(1);
		await expect.poll(async () => (await titleAndRule())[0]).toBe(expected);
		await lua("vim.fn.search('^## Attachments','w'); vim.cmd('normal! jzt')");
		await expect
			.poll(async () => {
				const [title, ruled, cells] = await titleAndRule();
				const width = await lua<number>(
					'local i=vim.fn.getwininfo(vim.api.nvim_get_current_win())[1];return i.width-i.textoff',
				);
				return [title, ruled, cells === width];
			})
			.toEqual([expected, true, true]);
		await expect(rules).toHaveCount(1);
		assert.ok(await lua("return vim.fn.expand('%:t')=='2018-09-27-resilience-why-how-what.md'"));
		await lua("vim.cmd('normal! ggzt')");
		await expect.poll(async () => (await titleAndRule())[0]).toBe(expected);
		await expect(rules).toHaveCount(1);
		const cursor = await lua('return vim.api.nvim_win_get_cursor(0)');
		await page.keyboard.press('i');
		await expect(rules).toHaveCount(0);
		assert.deepEqual(await lua('return vim.api.nvim_win_get_cursor(0)'), cursor);
		await expect(page.locator('.nvim-grid')).toContainText('timeToWatch:');
		await page.keyboard.press('Escape');
		await expect(rules).toHaveCount(1);
	}
	await lua(
		"require('blog_workspace').open('notes/2014-10-12-properly-shim-angularjs-applications-using-browserify.md')",
	);
	await lua("vim.cmd('normal! 72Gzt')");
	await expect
		.poll(async () => (await titleAndRule())[0])
		.toBe(
			'Properly shim AngularJS applications using Browserify October 12, 2014 #angularjs #browserify #javascript',
		);
	const before = await lua<number>("return vim.fn.line('w0')");
	const header = await lua<number[]>(`
		for _,w in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
			if vim.b[vim.api.nvim_win_get_buf(w)].blog_header_owner then
				local i=vim.fn.getwininfo(w)[1]
				return {(i.wincol+i.width/2)/vim.o.columns,(i.winrow-.5)/vim.o.lines}
			end
		end
	`);
	await page.mouse.click(header[0] * 320, header[1] * 670);
	assert.ok(await lua("return vim.bo.filetype=='markdown'"));
	await page.mouse.wheel(0, 440);
	await expect.poll(() => lua<number>("return vim.fn.line('w0')")).toBeGreaterThan(before);
	await page.setViewportSize(original);
	await lua("require('blog_workspace').open(...)", talk);
	await lua("vim.fn.search('^## Attachments','w');vim.cmd('normal! jzt')");
	await expect.poll(async () => (await titleAndRule())[0]).toBe(expected);
	// A document without front matter is titled by the heading that opens it,
	// or by its file name.
	const titled = async () => {
		const rows = await visibleHeader();
		return [rows[0], rows[1], /^─+$/.test(rows.at(-1) ?? ''), rows.length];
	};
	await lua("require('blog_workspace').open('README.md')");
	await expect.poll(titled).toEqual(['', 'Aymeric Beaumet', true, 3]);
	assert.ok(!(await page.locator('.nvim-grid').innerText()).includes('# Aymeric Beaumet'));
	await page.keyboard.press('i');
	await expect(page.locator('.nvim-grid')).toContainText('# Aymeric Beaumet');
	await expect.poll(visibleHeader).toEqual([]);
	await page.keyboard.press('Escape');
	await expect.poll(titled).toEqual(['', 'Aymeric Beaumet', true, 3]);
	await lua(`
		require('blog_workspace').open('untitled-note.md')
		vim.api.nvim_buf_set_lines(0, 0, -1, false, {'A note without a title.'})
		vim.bo.modified = false
	`);
	await expect.poll(titled).toEqual(['', 'untitled-note.md', true, 3]);
	await expect(page.locator('.nvim-grid')).toContainText('A note without a title.');
	await lua(`
		vim.api.nvim_buf_set_lines(0, 0, 0, false, {'---', 'date: 2024-01-01T00:15:00+14:00', '---', ''})
		vim.bo.modified = false
	`);
	await expect.poll(async () => (await titleAndRule())[0]).toBe('untitled-note.md January 1, 2024');
	await lua("require('blog_workspace').open('README.md')");
	await expect.poll(titled).toEqual(['', 'Aymeric Beaumet', true, 3]);
}
