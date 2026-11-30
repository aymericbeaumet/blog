import assert from 'node:assert/strict';
import type { Browser } from 'playwright';
import { expect } from 'playwright/test';
import { captureWorker, nativeAssertions } from './test-markdown.mts';

export async function testSeoMetadata(browser: Browser, base: string) {
	const context = await browser.newContext({ javaScriptEnabled: false });
	try {
		const page = await context.newPage();
		async function head(path: string) {
			await page.goto(base + path);
			return page.evaluate(() => {
				const meta = (name: string) =>
					document.head.querySelector<HTMLMetaElement>(
						'meta[name="' + name + '"],meta[property="' + name + '"]',
					)?.content;
				const graph = [
					...document.head.querySelectorAll('script[type="application/ld+json"]'),
				].flatMap((script) => {
					const node = JSON.parse(script.textContent);
					return node['@graph'] ?? [node];
				});
				return {
					title: document.title,
					description: meta('description'),
					socialTitle: meta('og:title'),
					socialDescription: meta('og:description'),
					canonical: document.head.querySelector<HTMLLinkElement>('link[rel=canonical]')?.href,
					socialUrl: meta('og:url'),
					image: meta('og:image'),
					alt: meta('og:image:alt'),
					width: Number(meta('og:image:width')),
					height: Number(meta('og:image:height')),
					card: meta('twitter:card'),
					twitterImage: meta('twitter:image'),
					graph,
				};
			});
		}
		const home = await head('/');
		assert.deepEqual(
			await head('/README.md/'),
			home,
			'Both public introductions describe the same home',
		);
		assert.equal(home.canonical, home.socialUrl);
		assert.equal(
			home.graph.find((n) => n['@type'] === 'ProfilePage').mainEntity['@id'],
			home.graph.find((n) => n['@type'] === 'Person')['@id'],
		);
		assert.ok(home.graph.find((n) => n['@type'] === 'WebSite').url.endsWith('/'));
		const project = await head('/projects/gors.md/');
		assert.equal(project.socialDescription, project.description);
		assert.equal(project.canonical, project.socialUrl);
		assert.equal(project.card, 'summary_large_image');
		assert.ok(project.width > 0 && project.height > 0 && project.alt);
		assert.equal(project.image, project.twitterImage);
		assert.equal(new URL(project.image).origin, new URL(project.canonical).origin);
		const source = project.graph.find((n) => n['@type'] === 'SoftwareSourceCode');
		assert.equal(source.codeRepository, 'https://github.com/aymericbeaumet/gors');
		assert.equal(source.image, project.image);
		const media = await context.request.get(base + new URL(project.image).pathname);
		assert.ok(media.ok() && media.headers()['content-type'].startsWith('image/'));
		const post = await head('/notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md/');
		const note = post.graph.find((n) => n['@type'] === 'BlogPosting');
		assert.equal(note.headline, post.socialTitle);
		assert.equal(note.author['@id'], home.graph.find((n) => n['@type'] === 'Person')['@id']);
		assert.equal(note.datePublished.slice(0, 10), '2022-07-23');
		assert.equal(note.mainEntityOfPage['@id'], post.canonical);
		assert.equal(post.image, undefined, 'Text-only note must not inherit another page’s image');
		const talk = await head('/talks/2018-09-27-resilience-why-how-what.md/');
		assert.equal(
			talk.graph.find((n) => n['@type'] === 'Article').datePublished.slice(0, 10),
			'2018-09-27',
		);
		for (const path of ['/notes/NOTES.md/', '/tags/git/']) {
			const doc = await head(path);
			assert.equal(doc.graph.find((n) => n['@type'] === 'CollectionPage').url, doc.canonical);
			const crumbs = doc.graph.find((n) => n['@type'] === 'BreadcrumbList').itemListElement;
			assert.equal(crumbs.at(-1).item, doc.canonical);
		}
	} finally {
		await context.close();
	}
	const editor = await browser.newContext({ reducedMotion: 'reduce' });
	try {
		const page = await editor.newPage();
		await page.addInitScript(captureWorker);
		await page.goto(base + '/projects/gors.md/?mode=neovim');
		await page.locator('body.editing .nvim-grid textarea').waitFor();
		const image = page.locator('meta[property="og:image"]');
		const graph = page.locator('script[type="application/ld+json"]');
		await expect(image).toHaveCount(1);
		await nativeAssertions(page)(
			"require('blog_workspace').open('notes/2022-07-23-faster-git-clones-with-sparse-checkouts.md')",
		);
		await expect.poll(() => graph.textContent()).toContain('BlogPosting');
		await expect(image).toHaveCount(0);
		await page.goBack();
		await expect.poll(() => graph.textContent()).toContain('SoftwareSourceCode');
		await expect(image).toHaveCount(1);
	} finally {
		await editor.close();
	}
}
