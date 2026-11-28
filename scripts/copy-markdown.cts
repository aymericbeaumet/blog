#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const checkPublishTree = require('./check-publish-tree.cts');

const SUFFIXES = ['.md', '.markdown', '.txt', '.raw', '.source'];
const publicDir = path.join(process.cwd(), 'public');
checkPublishTree(publicDir);

function redirectHtml(target: string) {
	const escaped = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'">
<title>Redirecting to GitHub source…</title>
<link rel="canonical" href="${escaped}">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${escaped}">
</head>
<body>
<p>Redirecting to <a href="${escaped}">${escaped}</a>…</p>
</body>
</html>
`;
}

// Old source shortcuts and page-bundle download URLs remain public bookmarks.
type Media = { path: string; url: string };
type Page = {
	path: string;
	url: string;
	aliases: string[];
	sourceUrl: string;
	generated: boolean;
	attachments: Media[];
};
const home = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const catalogUrl = home.match(/\bdata-catalog=["']?(\/workspace\/catalog\.[a-f\d]+\.json)/)?.[1];
if (!catalogUrl) throw new Error('Missing workspace catalog on the homepage');
const pages: Page[] = JSON.parse(fs.readFileSync(path.join(publicDir, catalogUrl), 'utf8'));
const published = new Set(pages.map((page) => page.url));
for (const page of pages.filter((page) => !page.generated && page.url !== '/README.md')) {
	const slugs = page.aliases
		.filter((url) => /^\/[^/]+\/$/.test(url))
		.map((url) => path.basename(url));
	const owner = path.basename(page.path, '.md').replace(/^\d{4}-\d{2}-\d{2}-/, '');
	const html = redirectHtml(page.sourceUrl);
	for (const slug of slugs) {
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) continue;
		for (const suffix of SUFFIXES) {
			const shortcut = '/' + slug + suffix;
			if (published.has(shortcut)) continue;
			const target = path.join(publicDir, shortcut);
			fs.mkdirSync(target, { recursive: true });
			fs.writeFileSync(path.join(target, 'index.html'), html);
		}

		for (const media of page.attachments) {
			// Keep downloads next to the article for old page-bundle bookmarks.
			const name = path.basename(media.path);
			if (!name.startsWith(owner + '--')) continue;
			fs.copyFileSync(path.join(publicDir, media.url), path.join(publicDir, slug, name));
		}
	}
}
