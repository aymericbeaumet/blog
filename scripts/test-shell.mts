import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { testMatrixShortcut } from './test-matrix.mts';

export async function testShell(browser: Browser, base: string) {
	await testMatrixShortcut(browser, base);
	const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
	try {
		const page = await context.newPage();
		await page.goto(base);
		const editor = page.locator('body.editing .nvim-grid textarea');
		const input = page.locator('#shell-input');
		const output = page.locator('#shell-output');
		const command = async (value: string) => {
			await input.fill(value);
			await input.press('Enter');
		};
		const ex = async (value: string) => {
			await editor.press('Escape');
			await page.keyboard.insertText(':' + value);
			await page.keyboard.press('Enter');
		};
		await editor.waitFor();
		await ex('autocmd VimResume * let g:shell_resumed = 1');
		await ex('edit note.md');
		// A private file is named on the page of the document that was open.
		await page.waitForURL('**/*#file=note.md');
		await editor.press('i');
		await page.keyboard.insertText('saved line');
		await ex('write');
		await editor.press('A');
		await page.keyboard.insertText(' and unsaved text');
		await editor.press('Escape');
		await editor.press('Control+z');
		await input.waitFor({ timeout: 3000 });
		assert.equal(await input.evaluate((el) => el === document.activeElement), true);
		const shellTheme = await page.evaluate(() => {
			const shell = getComputedStyle(document.querySelector('#shell')!);
			const host = getComputedStyle(document.querySelector('#nvim-host')!);
			const prompt = getComputedStyle(document.querySelector('#shell-prompt')!);
			const field = getComputedStyle(document.querySelector('#shell-input')!);
			return {
				shellBg: shell.backgroundColor,
				hostBg: host.backgroundColor,
				shellFg: shell.color,
				hostFg: host.color,
				prompt: prompt.color,
				caret: field.caretColor,
			};
		});
		assert.equal(shellTheme.shellBg, shellTheme.hostBg, 'Shell background matches Neovim');
		assert.equal(shellTheme.shellFg, shellTheme.hostFg, 'Shell foreground matches Neovim');
		assert.equal(
			shellTheme.prompt,
			'rgb(154, 208, 203)',
			'Shell prompt uses Neovim Identifier accent',
		);
		assert.equal(shellTheme.caret, 'rgb(245, 185, 108)', 'Shell caret matches Neovim cursor');
		async function recall(expected: string) {
			await input.fill('unfinished input');
			await input.press('ArrowUp');
			assert.equal(await input.inputValue(), expected);
			await input.press('ArrowDown');
			assert.equal(await input.inputValue(), 'unfinished input');
			await input.fill('');
		}
		await recall('nvim README.md');
		await command('jobs');
		await output.getByText('Stopped', { exact: false }).first().waitFor();
		await command('cat note.md');
		await page.waitForFunction(() =>
			document.querySelector('#shell-output').textContent.endsWith('saved line\n'),
		);
		await input.fill('cd proj');
		await input.press('Tab');
		await page.waitForFunction(
			() => document.querySelector<HTMLInputElement>('#shell-input').value === 'cd projects/',
		);
		await input.press('Enter');
		await page.waitForFunction(() =>
			document.querySelector('#shell-prompt').textContent.includes('/projects$'),
		);
		await command('ls');
		await output.getByText('gors.md', { exact: false }).waitFor();
		await command('help');
		const help = (await output.locator('span').last().innerText()).trimEnd().split('\n');
		assert.deepEqual(
			help.map((line) => line.trimStart().split(/\s/)[0]),
			[
				'cat',
				'cd',
				'clear',
				'echo',
				'env',
				'exit',
				'fg',
				'help',
				'history',
				'jobs',
				'ls',
				'mkdir',
				'neovim',
				'nvim',
				'pwd',
				'touch',
				'v',
				'vim',
				'whoami',
			],
		);
		await command('env');
		const variables = (await output.locator('span').last().innerText()).split('\n');
		for (const expected of [
			'USER=guest',
			'HOME=/home/aymeric',
			'PWD=/home/aymeric/projects',
			'OLDPWD=/home/aymeric',
		]) {
			assert.ok(variables.includes(expected), expected);
		}
		await command('fg %1');
		await editor.waitFor();
		assert.ok(
			(await page.locator('.nvim-grid').innerText()).includes('saved line and unsaved text'),
		);
		await ex("echo 'VimResume=' . get(g:, 'shell_resumed', 0)");
		await page.waitForFunction(() =>
			document.querySelector('.nvim-grid').textContent.includes('VimResume=1'),
		);
		await ex('suspend');
		await input.waitFor();
		await command('v gors.md');
		await page.waitForURL(base + '/projects/gors.md');
		await editor.waitFor();
		await ex('qa!');
		await input.waitFor();
		await command('fg');
		await output.getByText('no current job', { exact: false }).waitFor();
		await command('cat ../note.md');
		await page.waitForFunction(() =>
			document.querySelector('#shell-output').textContent.endsWith('saved line\n'),
		);
		const wasm = /\/nvim\/nvim\.wasm\.[a-f\d]+\.gz$/;
		let release: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await context.route(wasm, async (route) => {
			await gate;
			await route.continue();
		});
		try {
			await Promise.all([
				context.waitForEvent('request', (req) => wasm.test(req.url())),
				command('nvim ../note.md'),
			]);
			assert.ok(await output.isVisible());
			assert.ok((await output.innerText()).trimEnd().endsWith('nvim ../note.md'));
			assert.equal(await page.locator('.shell-line').isVisible(), false);
		} finally {
			release();
		}
		await editor.waitFor();
		assert.ok((await page.locator('.nvim-grid').innerText()).includes('saved line'));
		for (const alias of ['vim', 'neovim']) {
			await ex('suspend');
			await command(alias + ' ../README.md');
			await editor.waitFor();
			assert.equal(await page.locator('body').getAttribute('data-active-file'), 'README.md');
		}
		for (const logout of ['Control+d', 'exit']) {
			await ex('suspend');
			await input.waitFor();
			if (logout === 'exit') await command('exit');
			else await input.press(logout);
			await input.waitFor();
			assert.equal(await page.locator('#shell-prompt').innerText(), '$');
			assert.ok(
				(await output.innerText()).trimEnd().endsWith('Connection to aymericbeaumet.com closed.'),
			);
			assert.equal(await page.locator('.shell-exit-code').count(), 0);
			assert.equal(await page.locator('.nvim-grid').count(), 0);
			await recall('ssh guest@aymericbeaumet.com');
			await command('history');
			const localHistory = await output.locator('span').last().innerText();
			assert.match(localHistory, /1  ssh guest@aymericbeaumet\.com/);
			assert.doesNotMatch(localHistory, /note\.md/);
			if (logout === 'Control+d') {
				await command('env');
				const localEnv = (await output.locator('span').last().innerText()).split('\n');
				for (const entry of ['HOME=/', 'PWD=/', 'HOSTNAME=localhost'])
					assert.ok(localEnv.includes(entry));
				await command('ls');
				assert.equal((await output.locator('span').last().innerText()).trim(), '$ ls');
				await command('mkdir -p /work/notes');
				await command('cd /work/notes');
				await command('echo "local > file" > "my notes"');
				await command('echo second>>"my notes"');
				await command('touch "my notes" empty');
				await command('cat "my notes"');
				assert.equal(
					(await output.locator('span').last().textContent()).trimEnd(),
					'local > file\nsecond',
				);
				await command('echo local-only');
				await page.emulateMedia({ reducedMotion: 'no-preference' });
				const timeOrigin = await page.evaluate(() => performance.timeOrigin);
				const entered = await page.evaluate(() => performance.now());
				await command('ssh guest@aymericbeaumet.com');
				assert.equal(await input.isVisible(), false, 'SSH owns the terminal during connection.');
				await page.waitForFunction(() =>
					document
						.querySelector('#shell-output span:last-child')
						?.textContent.startsWith('Last login:'),
				);
				assert.ok(await page.evaluate((start) => performance.now() - start >= 440, entered));
				assert.equal(await input.isVisible(), false, 'The remote shell waits briefly after login.');
				await page.waitForFunction(
					() =>
						document.querySelector('#shell-prompt')?.textContent.startsWith('guest@') &&
						!document.querySelector<HTMLElement>('#shell')?.hidden,
					undefined,
					{ timeout: 3500 },
				);
				assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin);
				assert.equal(await page.locator('#boot-screen[open], .nvim-grid').count(), 0);
				assert.match(await output.innerText(), /local-only[\s\S]*Last login:/);
				await command('history');
				const guestHistory = await output.locator('span').last().innerText();
				assert.match(guestHistory, /nvim \.\.\/note\.md/);
				assert.doesNotMatch(guestHistory, /local-only/);
				await command('cat note.md');
				assert.equal((await output.locator('span').last().innerText()).trimEnd(), 'saved line');
				await command('ls');
				assert.match(await output.locator('span').last().innerText(), /README\.md/);
				await command('mkdir -p writing/ideas');
				await command('echo "guest draft" > writing/ideas/next.md');
				await command('nvim writing/ideas/next.md');
				await editor.waitFor();
				assert.ok((await page.locator('.nvim-grid').innerText()).includes('guest draft'));
				await ex('suspend');
				await command('echo revised > writing/ideas/next.md');
				await command('fg');
				await editor.waitFor();
				await ex('edit!');
				await page.waitForFunction(() =>
					document.querySelector('.nvim-grid')?.textContent.includes('revised'),
				);
			} else {
				assert.match(localHistory, /echo local-only/);
				await command('pwd');
				assert.equal((await output.locator('span').last().innerText()).trim(), '/work/notes');
				await command('cat "my notes"');
				assert.match(await output.locator('span').last().innerText(), /local > file/);
				await command('ls /');
				assert.equal((await output.locator('span').last().innerText()).trim(), 'work/');
			}
		}
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.evaluate(() => {
			window.close = () => {
				document.body.dataset.closeAttempted = 'true';
			};
		});
		const now = new Date();
		await page.clock.install({ time: now });
		await page.clock.pauseAt(new Date(now.getTime() + 1000));
		await command('exit');
		await output.getByText('Session ended. You can close this tab.').waitFor();
		const animation = page.locator('#shell .shell-exit-code');
		await page.clock.fastForward(4999);
		assert.equal(await animation.count(), 0, 'Show the shell transcript alone for five seconds');
		assert.equal(await page.getByRole('button', { name: 'Start a new session' }).count(), 0);
		await page.clock.fastForward(1);
		await animation.waitFor({ timeout: 1500 });
		const restart = animation.getByRole('button', { name: 'Start a new session' });
		await restart.waitFor();
		assert.equal(await restart.evaluate((el) => el === document.activeElement), true);
		const rain = animation.locator('canvas');
		async function checkScreenCoverage() {
			const { width, height } = page.viewportSize();
			const bounds = { x: 0, y: 0, width, height };
			assert.deepEqual(await animation.boundingBox(), bounds);
			assert.deepEqual(await rain.boundingBox(), bounds);
		}
		await checkScreenCoverage();
		// The canvas's backdrop, how much of it is still transcript or already
		// rain, and whether the transcript's ink lies on a line of its text.
		const painted = () =>
			rain.evaluate((canvas: HTMLCanvasElement) => {
				const lines = [...document.querySelectorAll('#shell-output span, #shell-prompt')]
					.flatMap((line) => [...line.getClientRects()])
					.map((box) => [box.top - 1, box.bottom + 1]);
				const { width, height } = canvas;
				const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
				const colors = new Map<number, number>();
				let pale = 0,
					green = 0,
					astray = 0;
				for (let i = 0; i < data.length; i += 4) {
					const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
					const color = (r << 16) | (g << 8) | b;
					colors.set(color, (colors.get(color) ?? 0) + 1);
					if (g > r + 40 && g > b + 30) green++;
					else if (r > 170 && g > 170 && b > 160) {
						pale++;
						const y = Math.floor(i / 4 / width) / (height / canvas.clientHeight);
						if (!lines.some(([top, bottom]) => y >= top && y <= bottom)) astray++;
					}
				}
				const [backdrop] = [...colors].sort((a, b) => b[1] - a[1])[0];
				return {
					backdrop: [backdrop >> 16, (backdrop >> 8) & 255, backdrop & 255],
					pale,
					green,
					astray,
				};
			});
		const transcript = await painted();
		const shellColor = await page
			.locator('#shell')
			.evaluate((el) => getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number));
		assert.deepEqual(transcript.backdrop, shellColor, 'The dissolve starts on the shell colors');
		assert.ok(transcript.pale > 200, 'The dissolve starts from the characters on screen');
		assert.deepEqual([transcript.green, transcript.astray], [0, 0]);
		const rainFrame = () => rain.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
		const first = await rainFrame();
		await page.clock.fastForward(150);
		assert.ok((await rainFrame()) !== first, 'The full-screen rain should be moving');
		await page.setViewportSize({ width: 900, height: 600 });
		await page.clock.fastForward(150);
		await checkScreenCoverage();
		await page.clock.fastForward(400);
		const melting = await painted();
		assert.ok(
			melting.backdrop[0] > 7 && melting.backdrop[0] < shellColor[0],
			'The colors change gradually',
		);
		assert.ok(melting.green > 0, 'The characters turn green');
		const panel = animation.locator('.shell-exit-panel');
		assert.equal(await panel.evaluate((el: HTMLElement) => el.style.opacity), '0');
		const signOff = 'Session ended. Thanks for stopping by!';
		await page.clock.fastForward(3100);
		const rained = await painted();
		assert.deepEqual([rained.backdrop, rained.pale], [[7, 16, 12], 0], 'Only the rain remains');
		assert.equal(await panel.evaluate((el: HTMLElement) => el.style.opacity), '1');
		assert.equal(await animation.locator('.shell-exit-message').innerText(), signOff);
		await page.clock.fastForward(15_000);
		assert.equal(await animation.isVisible(), true, 'The visitor decides when to leave the Matrix');
		assert.equal(await page.locator('body').getAttribute('data-close-attempted'), null);
		assert.equal(await input.isVisible(), false);
		await page.clock.resume();
		await restart.click();
		await editor.waitFor();
		const popupPromise = context.waitForEvent('page');
		await page.evaluate((url) => {
			window.open(url, '_blank');
		}, base);
		const popup = await popupPromise;
		await popup.emulateMedia({ reducedMotion: 'reduce' });
		await popup.locator('body.editing textarea').press('Control+z');
		const popupInput = popup.locator('#shell-input');
		await popupInput.fill('exit');
		await popupInput.press('Enter');
		await popup.waitForFunction(() => document.querySelector('#shell-prompt')?.textContent === '$');
		await popupInput.press('Control+d');
		const staticScreen = popup.locator('.shell-exit-code');
		const newSession = staticScreen.getByRole('button', { name: 'Start a new session' });
		await newSession.waitFor({ timeout: 1500 });
		assert.equal(await staticScreen.locator('.shell-exit-message').innerText(), signOff);
		const frame = () =>
			staticScreen.locator('canvas').evaluate((el: HTMLCanvasElement) => el.toDataURL());
		const still = await frame();
		await popup.clock.install();
		await popup.clock.fastForward(10_000);
		assert.equal(await frame(), still, 'Reduced motion should show a still Matrix screen');
		assert.equal(await newSession.evaluate((el) => el === document.activeElement), true);
		await popup.keyboard.press('Enter');
		await popup.locator('body.editing textarea').waitFor();
		console.log(
			'Native suspend, shell navigation, saved files, foreground resume and editor relaunch passed.',
		);
	} finally {
		await context.close();
	}
}
