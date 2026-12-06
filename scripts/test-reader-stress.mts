import assert from 'node:assert/strict';
import type { Browser } from 'playwright';

export async function testReaderStress(browser: Browser, base: string) {
	const context = await browser.newContext({ javaScriptEnabled: false, colorScheme: 'dark' });
	const widths = [320, 540, 541, 959, 960, 961, 1440];
	const leftEdges = new Map<number, number>();
	try {
		const page = await context.newPage();
		await page.goto(base + '/README.md/');
		const catalogUrl = await page.locator('body').getAttribute('data-catalog');
		const catalog = (await (await context.request.get(new URL(catalogUrl, base).href)).json()) as {
			generated: boolean;
			path: string;
		}[];
		const files = catalog
			.filter((record) => !record.generated)
			.map((record) => record.path)
			.sort();
		assert.ok(files.includes('README.md'));
		const angularArticle = files.find((file) => file.includes('properly-shim-angularjs'));
		assert.ok(angularArticle);
		for (const file of files) {
			const response = await page.goto(base + '/' + file + '/?mode=apache');
			assert.equal(response.status(), 200, file);
			const documentColumn = page.locator('.reader-document');
			assert.equal(
				await page.locator('.content-page').evaluate((el) => getComputedStyle(el).backgroundColor),
				'rgb(255, 255, 255)',
				file + ' light reader',
			);
			const heading = documentColumn.getByRole('heading', { level: 1 });
			assert.equal(await heading.count(), 1, file);
			const title = await heading.innerText();
			const outline = documentColumn.locator('.reader-outline');
			const headings = await documentColumn
				.locator('.reader-content :is(h2,h3,h4,h5,h6)[id]')
				.evaluateAll((headings) => headings.map((heading) => heading.id));
			assert.deepEqual(
				await outline
					.locator('a')
					.evaluateAll((links) =>
						links.map((link) => decodeURIComponent(link.getAttribute('href').slice(1))),
					),
				headings.length ? ['top', ...headings] : [],
				file + ' section links',
			);
			const parent = documentColumn.locator('.workspace-path a[rel=up]');
			assert.equal(await parent.count(), 1, file + ' parent directory');
			for (const width of widths) {
				await page.setViewportSize({ width, height: width < 600 ? 660 : 800 });
				const metrics = await documentColumn.evaluate((column) => {
					const left = (selector: string) =>
						column.querySelector(selector).getBoundingClientRect().left;
					return {
						left: left('h1'),
						body: left('.reader-content'),
						centerOffset:
							column.getBoundingClientRect().left +
							column.getBoundingClientRect().right -
							document.documentElement.clientWidth,
						overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
					};
				});
				const scenario = file + ' at ' + width + 'px';
				assert.ok(metrics.overflow <= 1, scenario + ' overflows by ' + metrics.overflow + 'px');
				assert.ok(Math.abs(metrics.left - metrics.body) <= 1, scenario + ' title alignment');
				assert.ok(Math.abs(metrics.centerOffset) <= 2, scenario + ' document centering');
				assert.equal(
					await outline.isVisible(),
					headings.length > 0 && width >= 960,
					scenario + ' outline',
				);
				if (headings.length && width >= 960) {
					const body = await documentColumn.locator('.reader-content').boundingBox();
					const rail = await outline.boundingBox();
					const gap = rail.x - body.x - body.width;
					assert.ok(gap >= (width >= 1440 ? 48 : 32), scenario + ' outline gap: ' + gap);
					assert.ok(rail.width >= 88 && rail.x + rail.width <= width, scenario + ' outline room');
				}
				leftEdges.set(width, leftEdges.get(width) ?? metrics.body);
				assert.ok(
					Math.abs(metrics.body - leftEdges.get(width)) <= 1,
					scenario + ' article alignment',
				);
			}
			if (file === angularArticle) {
				const body = await documentColumn.locator('.reader-content').boundingBox();
				const rail = await outline.boundingBox();
				assert.ok(Math.abs(rail.y - body.y) <= 1);
				const link = outline.getByRole('link', { name: 'Explanations', exact: true });
				await link.click();
				assert.equal(await page.locator(':target').getAttribute('id'), 'explanations');
				assert.ok((await link.boundingBox()).y < 800, 'outline stays in view after a jump');
			}
			await parent.focus();
			assert.ok(
				await parent.evaluate((link) => document.activeElement === link),
				file + ' parent directory focus',
			);

			await page.emulateMedia({ media: 'print' });
			assert.ok(await outline.isHidden(), file + ' print outline');
			assert.equal(await heading.innerText(), title);
			assert.ok(await documentColumn.locator('.reader-content').isVisible(), file + ' print body');
			await page.emulateMedia({ media: 'screen' });
		}
		const enhanced = await browser.newPage({ viewport: { width: 1440, height: 800 } });
		try {
			await enhanced.goto(base + '/' + angularArticle + '/?mode=apache');
			const nav = enhanced.getByRole('navigation', { name: 'On this page' });
			const top = nav.locator('a.outline-top');
			assert.equal(await top.getAttribute('href'), '#top');
			const link = nav.getByRole('link', { name: 'Explanations', exact: true });
			for (let click = 0; click < 2; click++) {
				await link.click();
				assert.ok(await link.evaluate((el) => el.getAnimations().length > 0));
				await enhanced.locator(':target').evaluate(async (heading) => {
					const [feedback] = heading.getAnimations();
					if (!feedback) throw new Error('Missing section highlight');
					await feedback.finished;
				});
			}
			await top.click();
			await enhanced.waitForFunction(() => window.scrollY === 0 && !location.hash);
			await enhanced.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
			await enhanced.waitForFunction(() =>
				[...document.querySelectorAll('.reader-outline ul a')]
					.at(-1)
					?.classList.contains('current'),
			);
			const articleLinkCursors = await enhanced.evaluate(() =>
				[...document.querySelectorAll('#reader a[href]')].every(
					(a) => getComputedStyle(a).cursor === 'pointer',
				),
			);
			assert.ok(articleLinkCursors, 'Every Apache article link shows a pointer cursor');
			await enhanced.goto(base + '/notes/?mode=apache');
			const rowHit = await enhanced.evaluate(() => {
				const tr = document.querySelector('.directory-index tbody tr:nth-child(2)');
				const a = tr?.querySelector('a');
				if (!tr || !a) return null;
				const r = tr.getBoundingClientRect();
				const left = document.elementFromPoint(r.left + 8, r.top + r.height / 2);
				const right = document.elementFromPoint(r.right - 8, r.top + r.height / 2);
				return {
					leftIsLink: left === a,
					rightIsLink: right === a,
					leftCursor: left && getComputedStyle(left).cursor,
					rightCursor: right && getComputedStyle(right).cursor,
				};
			});
			assert.deepEqual(
				rowHit,
				{ leftIsLink: true, rightIsLink: true, leftCursor: 'pointer', rightCursor: 'pointer' },
				'Apache directory rows are full-row pointer links on desktop',
			);
		} finally {
			await enhanced.close();
		}
		console.log(
			'Reader stress passed for %d documents at %d widths, plus directory links and print.',
			files.length,
			widths.length,
		);
	} finally {
		await context.close();
	}
}
