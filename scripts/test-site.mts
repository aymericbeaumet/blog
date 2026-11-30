import assert from 'node:assert/strict';
import { preview } from './preview.mts';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { testSourceTree } from './test-source-tree.mts';
import { testCrawl } from './test-crawl.mts';
import { testSeoMetadata } from './test-seo-metadata.mts';
import { testShell } from './test-shell.mts';
import { testFileSystem } from './test-filesystem.mts';
import { testFences } from './test-fences.mts';
import { testPagePolicy } from './test-policy.mts';
import { testBoot } from './test-boot.mts';
import { testClipboard } from './test-clipboard.mts';
import { testInput, watchIdleEditor } from './test-input.mts';
import { testWorkbench } from './test-workbench.mts';
import { testNavigation } from './test-navigation.mts';
import { testFrames } from './test-frames.mts';
import { testMouse } from './test-mouse.mts';
import { testMarkdown } from './test-markdown.mts';
import { testTags } from './test-tags.mts';
import { testScroll } from './test-scroll.mts';
import { testScrollbar } from './test-scrollbar.mts';
import { testImages } from './test-images.mts';
import { testStress } from './test-stress.mts';

const server = preview();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address === 'object');
const base = 'http://127.0.0.1:' + address.port;
let browser;
try {
	browser = await chromium.launch();
	await testSourceTree();
	await testCrawl(browser, base);
	await testSeoMetadata(browser, base);
	await testFileSystem();
	await testPagePolicy(browser, base);
	const idleEditor = await watchIdleEditor(browser, base);
	await testBoot(browser, base);
	await testClipboard(browser, base);
	await testInput(browser, base);
	await idleEditor();
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto(base);
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
	await page.waitForFunction(() =>
		document.activeElement?.matches('body.editing #nvim-host textarea'),
	);
	const image =
		'assets/prevent-chromedp-chromium-zombie-processes-from-stacking--activity-monitor.png';
	const mediaTab = await page.context().newPage();
	await mediaTab.emulateMedia({ reducedMotion: 'reduce' });
	await mediaTab.goto(base + '/' + image);
	await mediaTab.waitForFunction(
		(path) => document.body.matches('.editing') && document.body.dataset.activeFile === path,
		image,
	);
	// The worker opened the editor at the address of the original. Only a page
	// answers a forced reload, so the editor names the picture on its folder's.
	const address = new URL(mediaTab.url());
	assert.equal(address.pathname, '/assets/');
	assert.equal(new URLSearchParams(address.hash.slice(1)).get('file'), image);
	const rawType = await mediaTab.evaluate(
		async (path) => (await fetch('/' + path)).headers.get('content-type'),
		image,
	);
	assert.equal(rawType, 'image/png');
	const reloading = await mediaTab.context().newCDPSession(mediaTab);
	for (const ignoreCache of [false, true]) {
		await Promise.all([
			mediaTab.waitForEvent('load'),
			reloading.send('Page.reload', { ignoreCache }),
		]);
		await mediaTab.waitForFunction(
			(path) => document.body.matches('.editing') && document.body.dataset.activeFile === path,
			image,
		);
		assert.equal(mediaTab.url(), address.href);
	}
	await mediaTab.close();
	const grid = page.locator('#nvim-host .nvim-grid');
	async function command(text) {
		await page.keyboard.press('Escape');
		await page.keyboard.insertText(':' + text);
		await page.keyboard.press('Enter');
	}
	async function visibleText(text) {
		await page.waitForFunction(
			(expected) => document.querySelector('#nvim-host .nvim-grid')?.textContent.includes(expected),
			text,
			{ timeout: 10000 },
		);
	}
	await command('edit ~/diagnostics.md');
	await page.waitForURL('**/*#file=diagnostics.md');
	await command(
		"lua vim.api.nvim_set_current_line(vim.env.HOME .. ' scratch=' .. vim.fn.filereadable(vim.env.HOME .. '/scratch.md'))",
	);
	await visibleText('/home/aymeric scratch=0');
	await command(
		"lua vim.api.nvim_set_current_line(vim.fn.fnamemodify(vim.api.nvim_buf_get_name(0), ':p'))",
	);
	await visibleText('/home/aymeric/diagnostics.md');
	// Ask Neovim itself about the Lua modules and Markdown syntax it is executing.
	for (const [module, method, directory] of [
		['nvim-tree', 'setup', 'nvim-tree'],
		['telescope', 'setup', 'telescope'],
		['image', 'from_file', 'image'],
	]) {
		await command(
			`lua vim.api.nvim_set_current_line(debug.getinfo(require('${module}').${method}, 'S').source)`,
		);
		await visibleText('/nvim/plugins/' + directory + '/lua/');
	}
	await command(
		"lua vim.api.nvim_set_current_line('Markdown '..tostring(vim.fn.execute('scriptnames'):find('/vim-markdown/syntax/markdown.vim',1,true)~=nil)..' level '..vim.wo.conceallevel)",
	);
	await visibleText('Markdown true level 2');
	await command(
		"lua vim.api.nvim_set_current_line('Running Neovim '..vim.version().major..'.'..vim.version().minor..' with '..vim.bo.filetype)",
	);
	await visibleText('with markdown');
	assert.match(await grid.innerText(), /Running Neovim \d+\.\d+ with markdown/);
	await command('help');
	await visibleText('help.txt');
	await command('help :write');
	await visibleText('Write the whole buffer');
	await command('close');
	await command('normal! ggccUndo this');
	await visibleText('Undo this');
	await command('undo');
	await visibleText('Running Neovim');
	await command('write');
	const wasm = await page.locator('#nvim-assets').getAttribute('data-wasm');
	// First-visit engine startup can race the service worker taking control of the page.
	const byteLength = (url) =>
		fetch(url, { cache: 'no-store' }).then(async (response) => {
			if (!response.ok) throw new Error(`Asset returned HTTP ${response.status}`);
			return (await response.arrayBuffer()).byteLength;
		});
	const onlineBytes = await page.evaluate(byteLength, wasm);
	assert.ok(onlineBytes > 0);
	await page.waitForFunction(async (url) => !!(await caches.match(url)), wasm, { timeout: 10000 });
	await page.context().setOffline(true);
	assert.equal(await page.evaluate(byteLength, wasm), onlineBytes);
	await testShell(browser, base);
	await testWorkbench(browser, base);
	await testScroll(browser, base);
	await testScrollbar(browser, base);
	await testImages(browser, base);
	await testNavigation(browser, base);
	await testFrames(browser, base);
	await testMouse(browser, base);
	await testMarkdown(browser, base);
	await testFences(browser, base);
	await testTags(browser, base);
	await testStress(browser, base);
	console.log(
		'Static reading, Neovim editing, navigation, local saves, help and asset caching passed.',
	);
} finally {
	await browser?.close();
	server.close();
}
