import assert from 'node:assert/strict';
import type { Browser, BrowserContextOptions, Page } from 'playwright';

declare global {
	interface Window {
		bootFrames: string[];
		bootSurfaces: [name: string, time: number, background: string, chrome: string][];
		bootPhases: Record<string, number>;
		typed: { ssh: Map<string, number>; nvim: Map<string, number> };
		heardKey?: boolean;
		heardModem?: boolean;
	}
}

const wasm = /\/nvim\/nvim\.wasm\.[a-f\d]+\.gz$/;
const catalog = /\/workspace\/catalog\.[a-f\d]+\.json$/;
const engineAsset =
	/\/(?:nvim\/(?:worker\.|runtime\.tar\.|nvim\.wasm\.)|js\/(?:workbench|shell|nvim)\.|workspace\/catalog\.|fonts\/.*\.woff2)/;
const screen = '#boot-screen[open]';
const sshCommand = 'ssh guest@aymericbeaumet.com';

async function observeBoot(page: Page) {
	await page.addInitScript(() => {
		window.bootFrames = [];
		window.bootPhases = {};
		window.typed = { ssh: new Map(), nvim: new Map() };
		new MutationObserver(() => {
			const dialog = document.querySelector<HTMLDialogElement>('#boot-screen[open]');
			if (!dialog) {
				if (window.bootPhases['typing-ssh']) window.bootPhases.closed ??= performance.now();
				return;
			}
			if (dialog.dataset.phase) window.bootPhases[dialog.dataset.phase] ??= performance.now();
			for (const command of ['ssh', 'nvim'] as const) {
				const text = document.querySelector('#' + command + '-command').textContent;
				if (text && !window.typed[command].has(text))
					window.typed[command].set(text, performance.now());
			}
			const frame = dialog.innerText;
			if (window.bootFrames.at(-1) !== frame) window.bootFrames.push(frame);
		}).observe(document, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
		});
	});
}

async function expectEditor(page: Page, file?: string) {
	await page.waitForFunction(
		() => document.activeElement?.matches('body.editing #nvim-host textarea'),
		null,
		{ timeout: 15000 },
	);
	if (file) assert.equal(await page.locator('body').getAttribute('data-active-file'), file);
}

async function testStartup(
	browser: Browser,
	base: string,
	{ skip = false, fail = false, slow = false, route = '/', file = 'README.md' } = {},
) {
	const context = await browser.newContext({
		serviceWorkers: 'block',
		...(skip ? { viewport: { width: 390, height: 844 }, hasTouch: true } : {}),
	});
	const page = await context.newPage();
	let tries = 0;
	let release: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	await context.route(wasm, async (route) => {
		if (++tries === 1) {
			await gate;
			if (fail) {
				const response = await route.fetch();
				const archive = await response.body();
				// Changing only the gzip timestamp leaves the WASM intact. Its published digest
				// must still be verified before the worker can start Neovim.
				archive[4] ^= 1;
				return route.fulfill({ response, body: archive });
			}
		}
		await route.continue();
	});
	try {
		await observeBoot(page);
		// Sample the midpoint for the timing assertions. A short random command
		// can legitimately draw only slow keystrokes, including ordinary letters.
		if (!slow && !fail && !skip) await page.addInitScript(() => (Math.random = () => 0.5));
		if (route !== '/') {
			await page.addInitScript(() => {
				localStorage.setItem(
					'ab.workspace.last-login',
					new Date(2020, 0, 2, 3, 4, 5).toISOString(),
				);
			});
		}
		if (skip) {
			// Observe audible PCM via the actual Web Audio sources, including after a trusted tap.
			await page.addInitScript(() => {
				const start = AudioBufferSourceNode.prototype.start;
				AudioBufferSourceNode.prototype.start = function (...args) {
					const samples = this.buffer?.getChannelData(0);
					if (samples?.some((sample) => Math.abs(sample) > 0.001)) {
						if (this.buffer.duration < 0.09) window.heardKey = true;
						if (this.buffer.duration > 0.5) window.heardModem = true;
					}
					return start.apply(this, args);
				};
			});
		}
		const loading = page.locator(screen);
		const catalogFinished = page.waitForResponse(catalog).then((response) => response.finished());
		const binaryRequested = context.waitForEvent('request', (request) => wasm.test(request.url()));
		await page.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' });
		await loading.waitFor({ timeout: 5000 });
		const metrics = await page.evaluate(() => {
			function font(selector: string) {
				const style = getComputedStyle(document.querySelector(selector)!);
				return [style.fontFamily, style.fontSize, style.lineHeight];
			}
			return { login: font('#ssh-command'), editor: font('#nvim-host') };
		});
		assert.deepEqual(metrics.login, metrics.editor);
		assert.equal(await loading.getByRole('button').count(), 0);
		if (skip) await page.touchscreen.tap(130, 145);
		await Promise.all([catalogFinished, binaryRequested]);
		if (!slow && !fail && !skip) release();
		await page.waitForFunction(() => !!window.bootPhases.connecting);
		assert.equal(await loading.locator('#ssh-command').textContent(), sshCommand);
		assert.match(await loading.innerText(), /\$\s+ssh guest@aymericbeaumet\.com/);

		if (skip) {
			await page.waitForFunction(() => window.heardKey && window.heardModem, null, {
				timeout: 6000,
			});
			await page.keyboard.press('Escape');
			await loading.waitFor({ state: 'hidden', timeout: 1000 });
			assert.ok(await page.locator('#reader a[href]:visible').first().isVisible());
		} else if (slow) {
			// A fast catalog and elapsed typing/handshake timers cannot substitute for a running editor.
			await page.waitForFunction(() => performance.now() - window.bootPhases.connecting > 1300);
			assert.equal(await loading.getAttribute('data-phase'), 'connecting');
			assert.equal(await loading.locator('#ssh-session').isVisible(), false);
			assert.equal(await loading.locator('#nvim-command').textContent(), '');
			assert.equal(await page.locator('body.editing').count(), 0);
			await loading.waitFor({ state: 'hidden' });
			assert.ok(await page.locator('#reader a[href]:visible').first().isVisible());
			assert.ok(await page.evaluate(() => window.bootPhases.closed < 3000));
			assert.equal(await page.locator('body.editing').count(), 0);
		}
		release();
		if (fail) {
			await page.waitForFunction(() =>
				document.querySelector('#boot-state').textContent.includes('Could not start Neovim'),
			);
		}
		await loading.waitFor({ state: 'hidden', timeout: 20000 });
		if (skip || fail) {
			assert.equal(await page.locator('body.editing').count(), 0);
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await page.goto(new URL(route, base).href);
		} else if (!slow) {
			const { frames, phases, strokes } = await page.evaluate(() => ({
				frames: window.bootFrames,
				phases: window.bootPhases,
				strokes: [Array.from(window.typed.ssh.values()), Array.from(window.typed.nvim.values())],
			}));
			const connected = frames.findIndex((text) => text.includes(sshCommand));
			const loggedIn = frames.findIndex((text) =>
				/Last login:\s+\w{3} \w{3}\s+\d{1,2} \d\d:\d\d:\d\d \d{4} on pts\/0/.test(text),
			);
			const launch = frames.findIndex((text) =>
				text.includes('guest@aymericbeaumet:/home/aymeric$ nvim ' + file),
			);
			assert.ok(connected >= 0 && loggedIn > connected && launch > loggedIn, frames.at(-1));
			if (route !== '/') {
				assert.match(frames[loggedIn], /Last login: Thu Jan\s+0?2 03:04:05 2020 on pts\/0/);
			}
			const localPause = phases['typing-ssh'] - phases['local-prompt'];
			const remotePause = phases['typing-nvim'] - phases['login-wait'];
			assert.ok(localPause >= 195 && remotePause >= 195, JSON.stringify(phases));
			assert.ok(Math.abs(localPause - remotePause) < 150, 'Both shells pause on arrival.');
			assert.ok(phases.connecting - phases['typing-ssh'] >= 500);
			assert.ok(phases.closed < 3000, 'The transcript has a navigation-relative deadline.');
			assert.ok(!frames[loggedIn].includes('guest@aymericbeaumet:/home/aymeric$'));
			assert.ok(phases.launching - phases['typing-nvim'] >= 425, 'Neovim typing is readable.');
			const launchDuration = phases.closed - phases.launching;
			assert.ok(launchDuration >= 165, 'The remote nvim command visibly executes after Enter.');
			const sshExecution = phases['login-wait'] - phases.connecting;
			assert.ok(sshExecution >= 440);
			if (route !== '/') assert.ok(Math.abs(sshExecution / launchDuration - 2.5) < 0.65);
			for (const [index, times] of strokes.entries()) {
				assert.ok(times.length > 4, 'Each command appears through successive keystrokes.');
				const intervals = times.slice(1).map((time, i) => time - times[i]);
				assert.ok(Math.max(...intervals) > Math.min(...intervals) * 1.5, 'Typing varies in pace.');
				assert.ok(
					[phases.connecting, phases.launching][index] - times.at(-1) >= 205,
					'The complete command is visible before Enter.',
				);
			}
		}
		await expectEditor(page, file);
		assert.equal(tries, fail || skip ? 2 : 1);
		if (route === '/' && !skip && !fail && !slow) {
			// A back traversal may restore a cached page or run a fresh document.
			await page.evaluate(() => (window.bootFrames.length = 0));
			await page.goto('about:blank');
			await page.goBack({ waitUntil: 'domcontentloaded' });
			await expectEditor(page, file);
			assert.deepEqual(await page.evaluate(() => window.bootFrames), []);
		}
	} finally {
		release();
		await context.close();
	}
}

async function testBypass(
	browser: Browser,
	base: string,
	contextOptions: BrowserContextOptions,
	{
		connection,
		missingWasm = false,
	}: {
		connection?: { saveData?: boolean; effectiveType?: string };
		missingWasm?: boolean;
	} = {},
) {
	const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
	const page = await context.newPage();
	const requested: string[] = [];
	context.on('request', (request) => {
		if (engineAsset.test(request.url())) requested.push(request.url());
	});
	try {
		await observeBoot(page);
		if (connection) {
			await page.addInitScript(
				(value) => Object.defineProperty(navigator, 'connection', { value }),
				connection,
			);
		}
		if (missingWasm)
			await page.addInitScript(() =>
				Object.defineProperty(window, 'WebAssembly', { value: undefined }),
			);
		await page.goto(base + '/notes/');
		assert.equal(await page.locator(screen).count(), 0);
		if (contextOptions.reducedMotion === 'reduce') {
			await expectEditor(page);
			assert.equal(requested.filter((url) => wasm.test(url)).length, 1);
		} else {
			if (missingWasm || contextOptions.javaScriptEnabled === false)
				assert.equal(await page.locator('[data-action=edit]').isVisible(), false);
			const article = page.locator('#reader .directory-index tbody a:not([rel=up])').first();
			const destination = new URL(await article.getAttribute('href'), page.url()).href;
			await article.click();
			const hosted = new URL(destination);
			if (contextOptions.javaScriptEnabled !== false)
				hosted.pathname = hosted.pathname.replace(/\.md\/$/, '.md');
			await page.waitForURL(hosted.href);
			assert.ok((await page.locator('#reader').innerText()).length > 150);
			const canonical = await page.locator('link[rel=canonical]').getAttribute('href');
			assert.equal(
				new URL(canonical).pathname,
				new URL(destination).pathname.replace(/\.md$/, '.md/'),
			);
			assert.deepEqual(requested, []);
			if (contextOptions.javaScriptEnabled === false) {
				await page.goto(base + '/README.md');
				await page.getByRole('heading', { name: /Aymeric Beaumet$/, level: 1 }).waitFor();
				assert.ok(await page.getByRole('link', { name: 'LinkedIn', exact: true }).isVisible());
			}
		}
		if (contextOptions.javaScriptEnabled !== false)
			assert.deepEqual(await page.evaluate(() => window.bootFrames), []);
	} finally {
		await context.close();
	}
}

// Record what covers the page in each frame from the first one: the reader,
// the terminal's color over it, the login or the editor.
function sampleSurfaces() {
	window.bootSurfaces = [];
	const sample = () => {
		const reader = document.querySelector('#reader');
		if (reader) {
			const name = document.querySelector<HTMLDialogElement>('#boot-screen')?.open
				? 'login'
				: document.body.classList.contains('editing')
					? 'editor'
					: getComputedStyle(reader).visibility === 'visible'
						? 'reader'
						: 'terminal';
			if (window.bootSurfaces.at(-1)?.[0] !== name)
				window.bootSurfaces.push([
					name,
					performance.now(),
					getComputedStyle(document.body).backgroundColor,
					document.querySelector<HTMLMetaElement>('meta[name=theme-color]').content,
				]);
		}
		requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
}

async function firstSurfaces(
	browser: Browser,
	url: string,
	contextOptions: BrowserContextOptions,
	settled: (page: Page) => Promise<unknown>,
	workbench: 'late' | 'lost' = 'late',
) {
	const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
	try {
		const page = await context.newPage();
		await page.addInitScript(sampleSurfaces);
		// The first surface has to hold for as long as the page's scripts are on their way.
		await context.route(/\/js\/workbench\.[a-f\d]+\.js$/, async (route) => {
			if (workbench === 'lost') return route.abort();
			await new Promise((resolve) => setTimeout(resolve, 250));
			await route.continue();
		});
		await page.goto(url, { waitUntil: 'commit' });
		await settled(page);
		// A page with nothing left to fetch can finish loading before its first frame.
		await page.waitForFunction(() => window.bootSurfaces.length > 0);
		return await page.evaluate(() => window.bootSurfaces);
	} finally {
		await context.close();
	}
}

// A visit that lands on the home leaves for README.md from its head script. The
// page it leaves shows none of its reader and starts none of the editor.
async function leavingSurfaces(
	browser: Browser,
	url: string,
	contextOptions: BrowserContextOptions,
	settled: (page: Page) => Promise<unknown>,
) {
	const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	try {
		const page = await context.newPage();
		const started: string[] = [];
		context.on('request', (request) => {
			if (/\/(?:js\/workbench\.|workspace\/catalog\.|nvim\/)/.test(request.url()))
				started.push(request.url());
		});
		// A page that is leaving cannot be inspected, so it reports its frames.
		const surfaces: string[] = [];
		page.on('console', (message) => {
			const [kind, path, name] = message.text().split(' ');
			if (kind === 'surface' && path === '/') surfaces.push(name);
		});
		await page.addInitScript(() => {
			let last = '';
			const sample = () => {
				const reader = document.querySelector('#reader');
				if (reader) {
					const name = getComputedStyle(reader).visibility === 'visible' ? 'reader' : 'covered';
					if (name !== last) console.log('surface ' + location.pathname + ' ' + name);
					last = name;
				}
				requestAnimationFrame(sample);
			};
			requestAnimationFrame(sample);
		});
		// Hold the next page, so that every frame of this one can show.
		await context.route(
			(address) => address.pathname === '/README.md/',
			async (route) => {
				await gate;
				await route.continue();
			},
		);
		const arrival = page.goto(url, { waitUntil: 'commit' });
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(started, []);
		release();
		await arrival;
		await page.waitForURL((address) => address.pathname === '/README.md');
		await settled(page);
		return surfaces;
	} finally {
		release();
		await context.close();
	}
}

// A page that opens Neovim starts on the terminal. The reader shows where it
// is the page, and returns when the editor has not drawn within its budget.
async function testFirstSurface(browser: Browser, base: string) {
	const names = (surfaces: Window['bootSurfaces']) => surfaces.map(([name]) => name);
	const loaded = (page: Page) => page.waitForLoadState('load');
	const terminal = ['rgb(11, 12, 14)', '#0b0c0e'];
	const article = ['rgb(255, 255, 255)', '#ffffff'];

	const reading = (page: Page) => page.locator('#reader h1:visible').first().waitFor();
	for (const [url, settled] of [
		[base + '/', expectEditor],
		[base + '/?mode=apache', reading],
	] as const) {
		const left = await leavingSurfaces(browser, url, {}, settled);
		assert.ok(!left.includes('reader'), url + ' painted its reader: ' + left);
	}

	let surfaces = await firstSurfaces(browser, base + '/', {}, expectEditor);
	assert.deepEqual(names(surfaces), ['terminal', 'login', 'editor']);
	assert.deepEqual(surfaces[0].slice(2), terminal);
	surfaces = await firstSurfaces(browser, base + '/', { reducedMotion: 'reduce' }, expectEditor);
	assert.deepEqual(names(surfaces), ['terminal', 'editor']);

	const readable = (page: Page) => page.locator('#reader a[href]:visible').first().waitFor();
	surfaces = await firstSurfaces(browser, base + '/', {}, readable, 'lost');
	assert.deepEqual(names(surfaces), ['terminal', 'reader']);
	assert.deepEqual(surfaces[0].slice(2), terminal);
	assert.deepEqual(surfaces[1].slice(2), article);
	assert.ok(surfaces[1][1] > 2800 && surfaces[1][1] < 3300, 'The reader returns on the budget.');

	surfaces = await firstSurfaces(browser, base + '/?mode=apache', {}, loaded);
	assert.deepEqual(names(surfaces), ['reader']);
	assert.deepEqual(surfaces[0].slice(2), article);
	surfaces = await firstSurfaces(browser, base + '/?mode=apache#directory=', {}, loaded);
	assert.deepEqual(surfaces[0].slice(2), ['rgb(255, 255, 255)', '#ffffff']);
	const phone = { hasTouch: true, viewport: { width: 390, height: 844 } };
	assert.deepEqual(names(await firstSurfaces(browser, base + '/', phone, loaded)), ['reader']);
}

export async function testBoot(browser: Browser, base: string) {
	await testFirstSurface(browser, base);
	await testStartup(browser, base);
	await testStartup(browser, base, {
		route: '/notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md',
		file: 'notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md',
	});
	await testStartup(browser, base, { slow: true });
	await testStartup(browser, base, { skip: true, route: '/?mode=neovim' });
	await testStartup(browser, base, { fail: true });
	await testBypass(browser, base, { javaScriptEnabled: false });
	await testBypass(browser, base, { hasTouch: true, viewport: { width: 390, height: 844 } });
	await testBypass(browser, base, { hasTouch: true, viewport: { width: 844, height: 390 } });
	await testBypass(browser, base, { hasTouch: true, viewport: { width: 1024, height: 768 } });
	await testBypass(browser, base, { reducedMotion: 'reduce' });
	await testBypass(browser, base, {}, { connection: { saveData: true, effectiveType: '4g' } });
	await testBypass(
		browser,
		base,
		{},
		{ connection: { saveData: false, effectiveType: 'slow-2g' } },
	);
	await testBypass(browser, base, {}, { missingWasm: true });
	console.log(
		'The first surface, guest login, real engine readiness, audio, skip, history, recovery and static fallback passed.',
	);
}
