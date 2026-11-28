import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

export async function testFences(browser: Browser, base: string) {
	const page = await browser.newPage({
		reducedMotion: 'reduce',
		viewport: { width: 1440, height: 1000 },
	});
	try {
		await page.addInitScript(captureWorker);
		const lua = nativeAssertions(page);
		await page.goto(
			base + '/notes/2021-02-13-prevent-chromedp-chromium-zombie-processes-from-stacking.md',
		);
		await page.locator('body.editing .nvim-grid textarea').waitFor();
		const groupAt = (row: number, col = 1) =>
			lua<string>(
				"local row,col=...; return vim.fn.synIDattr(vim.fn.synID(row,col,1),'name')",
				row,
				col,
			);
		const line = await lua<number>("return vim.fn.search('^func main()', 'nw')");
		await expect.poll(() => groupAt(line)).toMatch(/^go/);
		await lua(
			"vim.api.nvim_win_set_cursor(0,{...,8}); vim.cmd('normal! zz'); vim.cmd('redraw!')",
			line,
		);
		const keyword = page
			.locator('.nvim-grid span')
			.filter({ hasText: /^func$/ })
			.first();
		await expect(keyword).toBeVisible();
		const colors = await keyword.evaluate((el) => [
			getComputedStyle(el).color,
			getComputedStyle(el.parentElement).color,
		]);
		assert.notEqual(colors[0], colors[1], 'Go keywords have a visible foreground color');
		assert.equal(
			await lua("return vim.fn.execute('scriptnames'):find('/syntax/python.vim',1,true) ~= nil"),
			false,
		);
		await lua("require('blog_workspace').open('fence-edit.md')");
		await page.keyboard.press('i');
		await page.keyboard.insertText(
			['```py', 'def greet():', '    return "hello"', '```'].join('\n'),
		);
		await expect.poll(() => groupAt(2), { timeout: 6000 }).toMatch(/^python/);
		await page.keyboard.press('Escape');
		await lua('vim.api.nvim_buf_set_lines(0,0,-1,false,...)', [
			'~~~ts',
			'interface User { id: number }',
			'~~~',
			'',
			'```rs',
			'fn main() {}',
			'```',
		]);
		await expect.poll(() => groupAt(2), { timeout: 6000 }).toMatch(/^typescript/);
		await expect.poll(() => groupAt(6)).toMatch(/^rust/);
		// Loading Javadoc or PHP in the same buffer must preserve earlier fence groups.
		const samples = [
			['bash', 'if true; then', 'sh'],
			['c', 'int main(void) {', 'c'],
			['c++', 'class Example {};', 'cpp'],
			['c#', 'public class Example {}', 'cs'],
			['CSS', 'div { color: red; }', 'css'],
			['dart', 'class Example {}', 'dart'],
			['diff', '+added', 'diff'],
			['dockerfile', 'FROM alpine', 'dockerfile'],
			['golang', 'func main() {}', 'go'],
			['html', '<a>hello</a>', 'html'],
			['ini', '[section]', 'dosini'],
			['java', 'public class Example {}', 'java'],
			['js', 'function main() {}', 'javaScript'],
			['json', '{"name": true}', 'json'],
			['kt', 'fun main() {}', 'kt'],
			['lua', 'local name = 5', 'lua'],
			['makefile', 'include rules.mk', 'make'],
			['php', 'function greet() {}', 'php'],
			['pwsh', '$name = 1', 'ps1'],
			['py', 'def main():', 'python'],
			['r', 'if (TRUE) {}', 'r'],
			['rb', 'def hello', 'ruby'],
			['rs', 'fn main() {}', 'rust'],
			['sql', 'SELECT * FROM users;', 'sql'],
			['swift', 'let name = 1', 'swift'],
			['toml', 'name = "hello"', 'toml'],
			['ts', 'interface User { id: number }', 'typescript'],
			['tsx', 'const x = <span>hi</span>', 'typescript'],
			['viml', 'let x = 1', 'vim'],
			['xml', '<foo />', 'xml'],
			['yml', 'name: true', 'yaml'],
			['zsh', 'if true; then', 'zsh'],
		];
		await lua(
			'vim.api.nvim_buf_set_lines(0,0,-1,false,...)',
			samples.flatMap(([tag, src]) => ['~~~' + tag, src, '~~~', '']),
		);
		await expect
			.poll(
				async () => {
					const groups = await lua<string[]>(`
				local out = {}
				for row=2,vim.api.nvim_buf_line_count(0),4 do
				  table.insert(out, vim.fn.synIDattr(vim.fn.synID(row,1,1),'name'))
				end
				return out
			`);
					return samples.flatMap(([tag, , prefix], i) =>
						groups[i]?.startsWith(prefix) ? [] : [tag + ': ' + groups[i]],
					);
				},
				{ timeout: 8000 },
			)
			.toEqual([]);
		// A code file opened on its own uses the same runtime syntax as its fence.
		await lua(
			"require('blog_workspace').open('example.go'); vim.api.nvim_buf_set_lines(0,0,-1,false,{'package main','','func main() {}'})",
		);
		await expect
			.poll(() => lua('return {vim.bo.filetype, vim.b.current_syntax}'))
			.toEqual(['go', 'go']);
		await expect.poll(() => groupAt(3)).toMatch(/^go/);
		// Help hides its tag markup, as its filetype plugin does on a desktop.
		await lua("vim.cmd('help help')");
		await expect
			.poll(() => lua('return {vim.b.current_syntax, vim.wo.conceallevel, vim.wo.concealcursor}'))
			.toEqual(['help', 2, 'nc']);
		await expect(page.locator('.nvim-grid')).not.toContainText('*help*');
		console.log(
			'Native fenced Go colors, lazy syntax scripts, aliases, live edits and file syntax passed.',
		);
	} finally {
		await page.close();
	}
}
