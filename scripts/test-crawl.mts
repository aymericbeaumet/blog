import assert from 'node:assert/strict';
import type { Browser } from 'playwright';

type CatalogPage = {
	url: string;
	generated: boolean;
	directory: boolean;
	images: { url: string }[];
};

export async function testCrawl(browser: Browser, base: string) {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		await page.goto(base + '/');
		const catalogUrl = await page.locator('body').getAttribute('data-catalog');
		const catalog = (await (await context.request.get(base + catalogUrl)).json()) as CatalogPage[];
		const canonical = await page.locator('link[rel=canonical]').getAttribute('href');
		const site = new URL(canonical).origin;
		assert.equal(
			canonical,
			site + '/README.md/',
			'The home and its first-paint destination share a canonical',
		);

		const robots = await (await context.request.get(base + '/robots.txt')).text();
		assert.ok(robots.includes('Sitemap: ' + site + '/sitemap.xml'));
		assert.doesNotMatch(robots, /^Disallow:\s*\/(?:\s|$)/im);
		const xml = await (await context.request.get(base + '/sitemap.xml')).text();
		const entries = await page.evaluate((xml) => {
			const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
			if (
				root.namespaceURI !== 'http://www.sitemaps.org/schemas/sitemap/0.9' ||
				root.localName !== 'urlset'
			)
				throw Error('Invalid XML sitemap');
			return Array.from(root.children, (entry) => ({
				url: entry.getElementsByTagNameNS(root.namespaceURI, 'loc')[0].textContent,
				modified: entry.getElementsByTagNameNS(root.namespaceURI, 'lastmod')[0]?.textContent,
				images: Array.from(
					entry.getElementsByTagNameNS('http://www.google.com/schemas/sitemap-image/1.1', 'loc'),
					(node) => node.textContent,
				),
			}));
		}, xml);
		const editorial = catalog.filter((record) => !record.generated || !record.directory);
		assert.deepEqual(
			entries.map((entry) => entry.url).sort(),
			editorial.map((record) => site + record.url.replace(/\.md$/, '.md/')).sort(),
		);
		const byUrl = new Map(entries.map((entry) => [entry.url, entry]));
		const links = new Map<string, string[]>();
		const titles = new Map<string, string>();
		const descriptions = new Map<string, string>();
		for (const record of catalog) {
			const documentPath = record.url.replace(/\.md$/, '.md/');
			if (record.url !== documentPath) {
				const editorAddress = await context.request.head(base + record.url, { maxRedirects: 0 });
				assert.equal(editorAddress.status(), 301, record.url);
				assert.equal(editorAddress.headers().location, documentPath, record.url);
			}
			const response = await context.request.get(base + documentPath + '?mode=apache', {
				maxRedirects: 0,
			});
			assert.equal(response.status(), 200, record.url);
			const head = await page.evaluate(
				(html) => {
					const doc = new DOMParser().parseFromString(html, 'text/html');
					return {
						title: doc.title.trim(),
						description: doc
							.querySelector('meta[name=description]')
							?.getAttribute('content')
							?.trim(),
						canonical: doc.querySelector('link[rel=canonical]')?.getAttribute('href'),
						robots: doc.querySelector('meta[name=robots]')?.getAttribute('content') ?? '',
						hrefs: Array.from(doc.querySelectorAll('main a[href]'), (link) =>
							link.getAttribute('href')!,
						),
					};
				},
				await response.text(),
			);
			assert.equal(head.canonical, site + documentPath, record.url);
			const internal = head.hrefs
				.map((href) => new URL(href, head.canonical))
				.filter((url) => url.origin === site);
			links.set(
				record.url,
				internal.map((url) => url.pathname.replace(/\.md\/$/, '.md')),
			);
			const entry = byUrl.get(head.canonical);
			assert.equal(/\bnoindex\b/i.test(head.robots), !entry, record.url);
			if (!entry) continue;
			for (const [name, value, seen] of [
				['title', head.title, titles],
				['description', head.description, descriptions],
			] as const) {
				assert.ok(value, record.url + ' is missing its ' + name);
				assert.ok(
					!seen.has(value),
					record.url + ' shares its ' + name + ' with ' + seen.get(value),
				);
				seen.set(value, record.url);
			}
			const advertised = await context.request.head(base + new URL(entry.url).pathname, {
				maxRedirects: 0,
			});
			assert.equal(
				advertised.status(),
				200,
				entry.url + ' must serve a document without redirecting',
			);
			if (record.generated) assert.equal(entry.modified, undefined, record.url);
			else
				assert.ok(
					Number.isFinite(Date.parse(entry.modified ?? '')),
					record.url + ' has a source modification date',
				);
			assert.deepEqual(
				entry.images.sort(),
				[...new Set(record.images.map((image) => site + image.url))].sort(),
				record.url,
			);
		}
		// Follow exactly the links in the HTML a visitor without JavaScript sees.
		const reachable = new Set(['/README.md']);
		for (const url of reachable) {
			for (const next of links.get(url) ?? []) reachable.add(next);
		}
		assert.deepEqual(
			editorial.filter((record) => !reachable.has(record.url)).map((record) => record.url),
			[],
			'Unlinked canonical pages',
		);
		const images = new Set(entries.flatMap((entry) => entry.images));
		for (const image of images) {
			const response = await context.request.head(base + new URL(image).pathname);
			assert.equal(response.status(), 200, image);
			assert.match(response.headers()['content-type'] ?? '', /^image\//, image);
		}
		console.log(
			'Crawler checks passed for %d canonical URLs and %d article illustrations.',
			entries.length,
			images.size,
		);
	} finally {
		await context.close();
	}
}
