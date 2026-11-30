import assert from 'node:assert/strict';
import { posix } from 'node:path';
import type { Browser } from 'playwright';

type PageRecord = {
	path: string;
	url: string;
	text: string;
	generated: boolean;
	images: { path: string; url: string; alt: string }[];
	attachments: { path: string; url: string }[];
	assets?: { path: string; url: string; previewUrl?: string }[];
};

async function checkStaticImages(browser: Browser, base: string) {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		await page.goto(base);
		const path = await page.locator('body').getAttribute('data-catalog');
		assert.ok(path);
		const records: PageRecord[] = await (
			await context.request.get(new URL(path, base).href)
		).json();
		const screenshotArticle = records.find((record) =>
			record.images.some(
				(image) =>
					image.path ===
					'assets/prevent-chromedp-chromium-zombie-processes-from-stacking--activity-monitor.png',
			),
		);
		assert.ok(screenshotArticle);
		const downloads = new Set<string>();
		const assets = new Map(
			records.flatMap((record) => record.assets ?? []).map((asset) => [asset.path, asset]),
		);

		for (const record of records) {
			await page.goto(new URL(record.url, base).href);
			const reader = page.locator('#reader');
			const rendered = await reader.evaluate((el) =>
				Array.from(el.querySelectorAll('img'), (img) => ({
					path: new URL(img.src).pathname,
					alt: img.alt,
				})),
			);
			if (record.url === '/assets/') {
				assert.deepEqual(
					rendered.map((img) => img.path).sort(),
					[...assets.values()]
						.filter((asset) => asset.previewUrl)
						.map((asset) => new URL(asset.previewUrl, base).pathname)
						.sort(),
				);
				assert.equal(await reader.locator('figure:visible').count(), 0);
			} else if (record.generated || record.url === '/') {
				assert.deepEqual(rendered, [], 'No decorative images in ' + record.url);
			} else {
				const inline = await reader.locator('.reader-content img').count();
				assert.equal(
					rendered.length,
					inline,
					'Only illustrations from the article body appear on ' + record.url,
				);
				const sources = [...record.text.matchAll(/!\[[^\]]*\]\(([^) ]+)\)/g)].map((match) =>
					posix.normalize(posix.join(posix.dirname(record.path), match[1])),
				);
				assert.deepEqual(
					record.images.map((image) => image.path),
					sources.filter((path) => assets.get(path)?.previewUrl),
					record.path,
				);
				assert.deepEqual(
					rendered,
					record.images.map((img) => ({ path: new URL(img.url, base).pathname, alt: img.alt })),
					record.url,
				);
				for (const caption of await reader.locator('.reader-content figure img').all()) {
					const link = caption.locator('..');
					const preview = await caption.getAttribute('src');
					const asset = record.images.find((image) => image.url === preview);
					assert.ok(asset);
					let destination = '/' + asset.path + '?raw=1';
					if (record.path.startsWith('projects/')) {
						const website = reader.getByRole('link', { name: 'Website', exact: true });
						const source = reader.getByRole('link', { name: 'Source code', exact: true });
						destination = (await ((await website.count()) ? website : source).getAttribute(
							'href',
						))!;
					}
					assert.equal(await link.getAttribute('href'), destination, record.path);
					assert.equal(await link.getAttribute('target'), '_blank');
					const text = caption.locator('xpath=ancestor::figure/figcaption');
					assert.equal(await text.innerText(), await caption.getAttribute('alt'));
					assert.equal(await text.evaluate((el) => getComputedStyle(el).fontStyle), 'italic');
					// A picture and its caption sit in the middle of the column.
					assert.equal(await text.evaluate((el) => getComputedStyle(el).textAlign), 'center');
					const offset = await caption.evaluate((img) => {
						const figure = img.closest('figure').getBoundingClientRect();
						const box = img.getBoundingClientRect();
						const target = Math.min(Number(img.getAttribute('width')), figure.width * 0.75);
						if (Math.abs(box.width - target) > 1)
							throw Error('Expected a centered 75%-wide figure, capped at its source width');
						return Math.abs(box.x + box.width / 2 - (figure.x + figure.width / 2));
					});
					assert.ok(offset < 1, 'The picture is centered on ' + record.url);
				}
			}
			const hrefs = await reader.evaluate((el) =>
				Array.from(el.querySelectorAll('a'), (a) => a.href),
			);
			for (const file of record.attachments) {
				const url = new URL(file.url, base).href;
				assert.ok(hrefs.includes(url), 'The article links its original attachment: ' + file.path);
				downloads.add(file.path);
			}
		}
		for (const file of [
			'automatic-persisted-queries-why-does-it-matter--slides.pdf',
			'resilience-why-how-what--slides.pdf',
			'properly-shim-angularjs-applications-using-browserify--example.tgz',
		]) {
			assert.ok(downloads.has('assets/' + file), 'Published attachment: ' + file);
		}
		assert.ok(
			screenshotArticle.images.some(
				(img) =>
					img.path ===
					'assets/prevent-chromedp-chromium-zombie-processes-from-stacking--activity-monitor.png',
			),
		);
		await page.goto(new URL(screenshotArticle.url, base).href);
		assert.equal(await page.locator('.reader-content figure > figcaption').count(), 1);
		return screenshotArticle;
	} finally {
		await context.close();
	}
}

export async function testImages(browser: Browser, base: string) {
	const article = await checkStaticImages(browser, base);
	const lines = article.text.split('\n');
	const imageLine =
		lines.findIndex((line) => /^!\[Activity Monitor[^\]]*\]\(([^)]+)\)/i.test(line)) + 1;
	assert.ok(imageLine > 0, 'The Chromium article embeds its actual Activity Monitor screenshot.');
	const source = lines[imageLine - 1].match(/\]\(([^)]+)\)/)![1];
	const imagePath = posix.join(posix.dirname(article.path), source);
	const context = await browser.newContext({
		viewport: { width: 1100, height: 700 },
		reducedMotion: 'reduce',
	});
	try {
		const page = await context.newPage();
		await page.goto(new URL(article.url, base).href);
		const input = page.locator('body.editing .nvim-grid textarea');
		await input.waitFor();
		await input.focus();
		const ex = async (text: string) => {
			await page.keyboard.press('Escape');
			await page.keyboard.insertText(':' + text);
			await page.keyboard.press('Enter');
		};
		const visible = () =>
			page.waitForFunction(() => {
				const image = document.querySelector<HTMLImageElement>('.nvim-image');
				return image?.complete && image.naturalWidth > 0 && image.alt.includes('Activity Monitor');
			});
		const reveal = () => ex('normal! ' + Math.max(1, imageLine - 3) + 'Gzt');
		await reveal();
		await visible();
		const image = await page.locator('.nvim-image').first().elementHandle();
		assert.ok(image);
		const initial = await image.evaluate((el: HTMLImageElement) => {
			const cell = document.querySelector('.nvim-grid > span')!.getBoundingClientRect();
			const box = el.getBoundingClientRect();
			return {
				url: el.src,
				x: box.x,
				y: box.y,
				width: box.width,
				height: box.height,
				cellWidth: cell.width / 64,
				cellHeight: cell.height,
			};
		});
		const caption = page
			.locator('.nvim-grid span')
			.filter({ hasText: /^Activity Monitor showing/ })
			.first();
		const captionStyle = await caption.evaluate((el) => ({
			italic: getComputedStyle(el).fontStyle,
			underline: getComputedStyle(el).textDecorationLine,
			top: el.getBoundingClientRect().top,
		}));
		assert.equal(captionStyle.italic, 'italic');
		assert.equal(captionStyle.underline, 'none');
		assert.ok(
			captionStyle.top >= initial.y + initial.height - 1,
			'The caption follows the picture.',
		);
		const nextParagraph = page
			.locator('.nvim-grid span')
			.filter({ hasText: /^\s*Running / })
			.first();
		const paragraphTop = await nextParagraph.evaluate((el) => el.getBoundingClientRect().top);
		assert.ok(
			Math.abs(paragraphTop - captionStyle.top - 2 * initial.cellHeight) < 1,
			'Only the authored blank line separates the caption and next paragraph.',
		);
		// Both the static article and the editor may request the screenshot.
		// Once the editor has decoded it, moving the existing image must reuse it.
		let repeatRequests = 0;
		page.on('request', (request) => {
			if (request.url() === initial.url) repeatRequests++;
		});

		// Cover only the right half. The float's real grid cells must win hit testing
		// while the same decoded image continues painting outside its rectangle.
		const row = Math.round(initial.y / initial.cellHeight);
		const col = Math.round((initial.x + initial.width / 2) / initial.cellWidth);
		await ex(
			`lua _G.cover=vim.api.nvim_open_win(vim.api.nvim_create_buf(false,true),false,{relative='editor',row=${row},col=${col},width=18,height=3,style='minimal'})`,
		);
		await page.waitForFunction(() =>
			Boolean(document.querySelector<HTMLElement>('.nvim-image')?.style.clipPath),
		);
		const hits = await image.evaluate((el, original) => {
			el.style.pointerEvents = 'auto';
			const covered = document.elementFromPoint(
				original.x + original.width * 0.54,
				original.y + original.cellHeight,
			);
			const uncovered = document.elementFromPoint(
				original.x + original.width * 0.2,
				original.y + original.cellHeight,
			);
			el.style.pointerEvents = '';
			return [covered === el, uncovered === el];
		}, initial);
		assert.deepEqual(hits, [false, true]);
		await ex('lua vim.api.nvim_win_close(_G.cover,true)');
		await page.waitForFunction((el) => el.isConnected && !el.style.clipPath, image);

		await page.keyboard.press('Control+e');
		await page.waitForFunction(
			({ el, y, cell }) => Math.abs(el.getBoundingClientRect().y - (y - cell)) < 1,
			{ el: image, y: initial.y, cell: initial.cellHeight },
		);
		await page.keyboard.press('Control+y');
		await page.waitForFunction(({ el, y }) => Math.abs(el.getBoundingClientRect().y - y) < 1, {
			el: image,
			y: initial.y,
		});

		// A picker may cover all or part of the picture depending on font metrics.
		await ex("lua require('blog_workspace').find_files()");
		await page.waitForFunction(() =>
			document.querySelector('.nvim-grid')?.textContent?.includes('Find a file'),
		);
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await page.waitForFunction(
			(el) =>
				el.isConnected &&
				!el.style.clipPath &&
				!document.querySelector('.nvim-grid')?.textContent?.includes('Find a file'),
			image,
		);
		await ex('normal! ggzt');
		await page.waitForFunction(() => !document.querySelector('.nvim-image'));
		await reveal();
		await visible();
		await page.keyboard.press('i');
		await page.waitForFunction(() => !document.querySelector('.nvim-image'));
		await page.keyboard.press('Escape');
		await visible();
		const beforeClick = page.url();
		const [original] = await Promise.all([
			page.waitForEvent('popup'),
			page.locator('.nvim-image').click(),
		]);
		await original.waitForURL(base + '/' + imagePath + '?raw=1');
		await original.waitForFunction(() => document.images[0]?.naturalWidth > 0);
		assert.equal(page.url(), beforeClick);
		await original.close();
		assert.equal(
			repeatRequests,
			0,
			'Scrolling back and restoring the article reuse the decoded preview.',
		);
		await ex('edit ~/' + imagePath);
		await page.waitForFunction((path) => document.body.dataset.activeFile === path, imagePath);
		await page.waitForFunction(() => {
			const img = document.querySelector<HTMLImageElement>('.nvim-image');
			return img?.complete && img.naturalWidth > 0;
		});
		await page.waitForFunction(() =>
			/png\s*│\s*100%/.test(document.querySelector('.nvim-grid')?.textContent ?? ''),
		);
		console.log(
			'Inline image scroll, partial float occlusion and cached Telescope restoration passed.',
		);
	} finally {
		await context.close();
	}
}
