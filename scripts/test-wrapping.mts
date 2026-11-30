import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { expect } from 'playwright/test';
import { gridPoint } from './grid-point.mts';

export async function testProseWrapping(
	page: Page,
	lua: <T>(code: string, ...args: unknown[]) => Promise<T>,
) {
	await lua(
		"require('blog_workspace').open('notes/2022-08-19-developers-please-nurture-your-coding-experience.md')",
	);
	const fade = page.locator('.nvim-scroll-fade');
	await expect(fade).toBeHidden();
	async function show(pattern: string) {
		await lua("vim.fn.search(..., 'w');vim.cmd('normal! zt')", pattern);
	}
	async function screenLines() {
		return lua<string[]>(`
			vim.cmd('redraw!')
			local w=vim.api.nvim_get_current_win()
			local i=vim.fn.getwininfo(w)[1]
			local lines={}
			for row=i.winrow,i.winrow+i.height-1 do
				local s=''
				for col=i.wincol+i.textoff,i.wincol+i.width-1 do s=s..vim.fn.screenstring(row,col) end
				table.insert(lines,(s:gsub('%s+$','')))
			end
			return lines
		`);
	}
	await show('^1. .*Keep your stack simple');
	await expect(
		page.locator('.nvim-grid .nvim-link').filter({ hasText: 'choose simplicity' }).first(),
	).toBeVisible();
	const first = (await screenLines()).join('\n');
	assert.doesNotMatch(first, /^\s*\.\s*$/m);
	assert.match(first, /complexity\.\s+Find the smallest/);
	assert.match(first, /Unix\s+philosophy applies here/);
	await show('^The first one I want');
	const body = await screenLines();
	assert.ok(body.some((line) => line.includes('Well, I found myself')));
	for (const line of body.slice(0, body.indexOf(''))) {
		assert.doesNotMatch(line, /^\s/, 'Soft-wrapped prose stays flush with its first line.');
	}
	await lua('vim.cmd.normal({args={string.char(5)},bang=true})');
	assert.ok(await lua('return vim.wo.smoothscroll and vim.fn.winsaveview().skipcol > 0'));
	await expect(fade).toBeVisible();
	await expect(page.locator('.nvim-grid')).not.toContainText('<<<');
	assert.equal(
		(await screenLines())[0],
		body[1],
		'Scrolling a wrapped row to the top preserves every displayed character.',
	);
	await lua("vim.cmd('normal! gg0zt')");
	await expect(fade).toBeHidden();
	await show('^The last one is a story');
	const paragraphRows = async () => {
		const lines = await screenLines();
		return lines.slice(
			lines.findIndex((line) => line.startsWith('The last one is a story')),
			lines.findIndex((line) => line.endsWith('machines.')) + 1,
		);
	};
	const reading = await paragraphRows();
	assert.ok(reading.length > 1);
	assert.doesNotMatch(reading.join(' '), /\[REKKI\]|\[internal CLI\]|_What/);
	const verifySelection = async () => {
		await expect.poll(() => lua('return vim.fn.mode()')).toBe('v');
		await expect.poll(paragraphRows).toEqual(reading);
		const spans = page.locator('.nvim-grid [aria-hidden] > div > span');
		for (const label of ['REKKI', 'internal CLI']) {
			await expect(spans.filter({ hasText: new RegExp('^' + label + '$') }).first()).toHaveCSS(
				'text-decoration-line',
				'underline',
			);
		}
		await expect(spans.filter({ hasText: 'most tedious' }).first()).toHaveCSS(
			'font-style',
			'italic',
		);
		await page.keyboard.press('Escape');
	};
	await page.keyboard.type('v$');
	await verifySelection();
	const start = await gridPoint(page, 'current job.');
	const finish = await gridPoint(page, 'machines.');
	await page.mouse.move(...start);
	await page.mouse.down();
	await page.mouse.move(...finish, { steps: 6 });
	await page.mouse.up();
	const selection = () => lua("return {vim.fn.getpos('v'), vim.fn.getpos('.')}");
	const expectedSelection = await selection();
	await verifySelection();
	// A busy editor can receive many pointer samples before its next redraw.
	// Check that a fast sweep still finishes on the same character.
	await lua(`
		local workspace=require('blog_workspace')
		local left_mouse=workspace.left_mouse
		vim.g.drag_calls=0
		workspace.left_mouse=function(action,...)
			if action=='drag' then vim.g.drag_calls=vim.g.drag_calls+1 end
			if action=='release' then workspace.left_mouse=left_mouse end
			return left_mouse(action,...)
		end
	`);
	const pointerId = page.evaluate(
		() =>
			new Promise<number>((resolve) =>
				window.addEventListener('pointerdown', (e) => resolve(e.pointerId), { once: true }),
			),
	);
	await page.mouse.move(...start);
	await page.mouse.down();
	await page.locator('.nvim-grid').evaluate(
		(grid, { id, start, finish }) => {
			for (let i = 1; i <= 96; i++) {
				grid.dispatchEvent(
					new PointerEvent('pointermove', {
						pointerId: id,
						pointerType: 'mouse',
						buttons: 1,
						bubbles: true,
						clientX: start[0] + ((finish[0] - start[0]) * i) / 96,
						clientY: start[1] + ((finish[1] - start[1]) * i) / 96,
					}),
				);
			}
		},
		{ id: await pointerId, start, finish },
	);
	await page.mouse.move(...finish);
	await page.mouse.up();
	await expect.poll(selection).toEqual(expectedSelection);
	const dragCalls = await lua<number>('return vim.g.drag_calls');
	assert.ok(dragCalls <= 2, `Queued ${dragCalls} drag updates for one burst`);
	await page.keyboard.press('Escape');
	await page.keyboard.press('i');
	await expect(page.locator('.nvim-grid')).toContainText('[REKKI]');
	await page.keyboard.press('Escape');
	await lua(
		"require('blog_workspace').open('notes/2021-02-13-prevent-chromedp-chromium-zombie-processes-from-stacking.md')",
	);
	await show('^-g pgrp');
	const excerpt = await screenLines();
	const end = excerpt.findIndex((line) => line.trim() === '```');
	assert.ok(end > 1);
	for (const line of excerpt.slice(1, end))
		assert.equal(line.search(/\S/), excerpt[0].indexOf('Restrict'));
	await show('^46518 ttys001');
	const terminalRows = await screenLines();
	const nextProcess = terminalRows.findIndex((line) => line.trimStart().startsWith('46520 '));
	assert.ok(nextProcess > 1);
	assert.equal(
		terminalRows.slice(0, nextProcess).join('').replaceAll(/\s/g, ''),
		(await lua<string>("return vim.fn.getline('.')")).replaceAll(/\s/g, ''),
		'Long terminal output wraps without losing characters.',
	);
	for (const heading of ['## The quick fix', '### The solution']) {
		await show('^' + heading);
		const [marker, text] = await lua<string[]>(`
			local row = vim.fn.line('.')
			local function color(col)
				return vim.fn.synIDattr(vim.fn.synIDtrans(vim.fn.synID(row, col, 1)), 'fg#', 'gui')
			end
			return {color(1), color(#vim.fn.getline(row))}
		`);
		assert.ok(text);
		assert.equal(marker, text, 'Heading markers use the color of their heading level.');
	}
	await lua(
		"require('blog_workspace').open('talks/2018-11-20-automatic-persisted-queries-why-does-it-matter.md')",
	);
	await expect(page.locator('.nvim-link').filter({ hasText: 'slides.pdf' })).toBeVisible();
	assert.ok((await screenLines()).some((line) => line.includes('- slides.pdf')));
}
