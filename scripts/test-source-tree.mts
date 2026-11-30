import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';

import { fileURLToPath } from 'node:url';
import { restoreModificationTimes } from './restore-mtimes.mts';
import { testPublishingSecurity } from './test-publishing-security.mts';

type Media = { path: string; url: string; sourceUrl?: string; size: number };
type Page = {
	path: string;
	url: string;
	text: string;
	generated?: boolean;
	article?: { kind?: string; words: number; minutes: number };
	directory?: boolean;
	aliases: string[];
	sourceUrl: string;
	images?: Media[];
	attachments?: Media[];
	assets?: Media[];
};

function sourceSlug(file: string) {
	return basename(file, '.md').replace(/^\d{4}-\d{2}-\d{2}-/, '');
}

// NOTES.md introduces notes/ as README.md does the home.
function folderIndex(file: string) {
	const parts = file.split('/');
	return (
		file === 'README.md' ||
		(parts.length > 1 && parts.at(-1) === parts.at(-2).toUpperCase() + '.md')
	);
}

async function testUnprocessedImageCatalog() {
	// The published workspace has no SVG or ICO. Exercise the actual Hugo partial
	// without adding decorative fixtures to the visitor's home directory.
	const root = await mkdtemp(join(tmpdir(), 'workspace-media-'));
	try {
		const media = join(root, '~aymeric/assets');
		await mkdir(media, { recursive: true });
		await mkdir(join(root, 'layouts/partials'), { recursive: true });
		await copyFile(
			new URL('../layouts/partials/workspace-asset.html', import.meta.url),
			join(root, 'layouts/partials/workspace-asset.html'),
		);
		for (const template of [
			'partials/file-images.html',
			'partials/file-path.html',
			'_markup/render-image.html',
			'_markup/render-link.html',
			'partials/workspace-url.html',
			'partials/apache-url.html',
		]) {
			await mkdir(join(root, 'layouts', template.split('/')[0]), { recursive: true });
			await copyFile(
				new URL('../layouts/' + template, import.meta.url),
				join(root, 'layouts', template),
			);
		}
		await mkdir(join(root, 'content'));
		await writeFile(
			join(root, 'content/formats.md'),
			'---\ntitle: Formats\n---\n![Vector](assets/diagram.svg)\n\n![Unsupported format](assets/archive.bin)\n\n[Unknown protocol](fixture:example) [Web](https://example.org/)\n\n<mark>Raw markup</mark>',
		);
		await writeFile(join(root, 'layouts/page.html'), '{{ .Content }}');
		await writeFile(
			join(root, 'hugo.toml'),
			'baseURL = "https://example.org/"\ndisableKinds = ["taxonomy", "term"]\n[[module.mounts]]\nsource = "~aymeric/assets"\ntarget = "assets/assets"\n',
		);
		await writeFile(
			join(root, 'layouts/home.html'),
			'{{ $assets := dict }}{{ range resources.Match "assets/*" }}{{ $assets = merge $assets (dict (path.Base .Name) (partial "workspace-asset.html" .)) }}{{ end }}{{ $assets | jsonify | safeHTML }}',
		);
		await writeFile(
			join(media, 'diagram.svg'),
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 80"><rect width="12" height="8"/></svg>',
		);
		await copyFile(new URL('../static/favicon.ico', import.meta.url), join(media, 'icon.ico'));
		await writeFile(join(media, 'archive.bin'), new Uint8Array([0, 255]));
		execFileSync('hugo', ['--source', root], { stdio: 'pipe' });
		const records = JSON.parse(await readFile(join(root, 'public/index.html'), 'utf8'));
		assert.deepEqual([records['diagram.svg'].width, records['diagram.svg'].height], [128, 80]);
		for (const name of ['diagram.svg', 'icon.ico']) {
			assert.equal(records[name].previewUrl, records[name].url);
			assert.ok(records[name].width > 0 && records[name].height > 0);
		}
		assert.equal(records['archive.bin'].previewUrl, undefined);
		const article = await readFile(join(root, 'public/formats/index.html'), 'utf8');
		assert.match(article, /<img src="\/assets\/diagram\.svg"/);
		assert.match(
			article,
			/<a href="\/assets\/archive\.bin" target="_blank" rel="noopener noreferrer">Unsupported format<\/a>/,
		);
		assert.doesNotMatch(article, /<img src=""|<img src="[^"]*archive\.bin/);
		assert.doesNotMatch(article, /href="fixture:|<mark>/);
		assert.match(article, /Unknown protocol/);
		assert.match(article, /href="https:\/\/example\.org\/"/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function testNestedDirectory() {
	const root = await mkdtemp(join(tmpdir(), 'workspace-directories-'));
	try {
		const doc = 'projects/example/notes.md';
		await mkdir(join(root, '~aymeric/projects/example'), { recursive: true });
		await writeFile(join(root, '~aymeric/README.md'), '# Home');
		await writeFile(join(root, '~aymeric', doc), '---\ntitle: Notes\n---\nNested article.');
		await writeFile(
			join(root, '~aymeric/projects/example/EXAMPLE.md'),
			'# Example\n\n[Notes](notes.md)',
		);
		for (const [file, date] of [
			['projects/2023-01-01-new-notes.md', '2023-01-01'],
			['projects/example/2024-01-01-new-notes.md', '2024-01-01'],
			['projects/2025-01-01-newnotes.md', '2025-01-01'],
			['projects/projects.md', '2022-01-01'],
		]) {
			await writeFile(
				join(root, '~aymeric', file),
				`---\ntitle: Fixture\ndate: ${date}\n---\nBody.`,
			);
		}
		await mkdir(join(root, 'layouts/partials'), { recursive: true });
		for (const name of [
			'directory-index',
			'reader-breadcrumbs',
			'directory-url',
			'folder-index',
			'workspace-url',
			'apache-url',
			'file-path',
			'legacy-routes',
		]) {
			const template = 'layouts/partials/' + name + '.html';
			await copyFile(new URL('../' + template, import.meta.url), join(root, template));
		}
		await copyFile(
			new URL('../layouts/_content.gotmpl', import.meta.url),
			join(root, 'layouts/_content.gotmpl'),
		);
		await writeFile(join(root, 'layouts/list.html'), '{{ partial "directory-index.html" . }}');
		await writeFile(
			join(root, 'layouts/page.html'),
			'{{ partial "file-path.html" . }} {{ index (partialCached "legacy-routes.html" .Site) .File.Path | jsonify | safeHTML }} {{ .Content }} {{ partial "reader-breadcrumbs.html" .Parent }}',
		);
		await writeFile(
			join(root, 'hugo.toml'),
			[
				'baseURL = "https://example.org/"',
				'disableKinds = ["taxonomy", "term"]',
				'[[module.mounts]]',
				'source = "~aymeric"',
				'target = "content"',
				'[[module.mounts]]',
				'source = "~aymeric"',
				'target = "assets/workspace-markdown"',
				'[[module.mounts]]',
				'source = "layouts/_content.gotmpl"',
				'target = "content/_content.gotmpl"',
			].join('\n'),
		);
		execFileSync('hugo', ['--source', root], { stdio: 'pipe' });
		const html = (path: string) => readFile(join(root, 'public', path, 'index.html'), 'utf8');
		assert.match(await html('projects'), /href="\/projects\/example\/\?mode=apache">example\//);
		assert.doesNotMatch(await html('projects'), /example\/notes\.md/);
		assert.match(await html('projects/example'), /href="\/projects\/\?mode=apache" rel="up"/);
		// The home's address opens its README, so a link to its listing names the directory.
		assert.match(await html('projects'), /href="\/\?mode=apache#directory=" rel="up"/);
		assert.match(
			await html('projects/example'),
			/href="\/projects\/example\/notes\.md\/\?mode=apache">notes\.md/,
		);
		const nested = await html(doc);
		assert.ok(nested.includes(doc));
		assert.ok(
			nested.includes(
				'<a href="/?mode=apache#directory=">~aymeric/</a><a href="/projects/?mode=apache">projects/</a><a href="/projects/example/?mode=apache" rel="up">example/</a>',
			),
		);
		// The file named after its folder leads the listing and claims no short address.
		const listing = await html('projects/example');
		assert.ok(
			listing.indexOf('>EXAMPLE.md<') > 0 &&
				listing.indexOf('>EXAMPLE.md<') < listing.indexOf('>2024-01-01-new-notes.md<'),
		);
		assert.match(
			await html('projects/example/EXAMPLE.md'),
			/^projects\/example\/EXAMPLE\.md null /,
		);
		assert.match(await html(doc), /\["\/notes\/"\]/);
		assert.match(
			await html('projects/2023-01-01-new-notes.md'),
			/\["\/new-notes\/","\/newnotes\/"\]/,
		);
		for (const duplicate of [
			'projects/example/2024-01-01-new-notes.md',
			'projects/2025-01-01-newnotes.md',
			'projects/projects.md',
		])
			assert.doesNotMatch(await html(duplicate), /"\/(?:new-?notes|projects)\/"/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

async function testModificationTimes() {
	const root = await mkdtemp(join(tmpdir(), 'workspace-times-'));
	try {
		// Stay independent of this machine's Git identity, signing and hooks.
		const git = (date: string, ...args: string[]) =>
			execFileSync(
				'git',
				['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', ...args],
				{
					cwd: root,
					stdio: 'pipe',
					env: {
						...process.env,
						GIT_CONFIG_GLOBAL: '/dev/null',
						GIT_CONFIG_NOSYSTEM: '1',
						GIT_AUTHOR_DATE: date,
						GIT_COMMITTER_DATE: date,
					},
				},
			);
		const first = '2020-01-02T03:04:05Z';
		const second = '2021-06-07T08:09:10Z';
		await mkdir(join(root, '~aymeric/notes'), { recursive: true });
		await writeFile(join(root, '~aymeric/README.md'), '# Home');
		await writeFile(join(root, '~aymeric/notes/first.md'), 'First');
		git(first, 'init', '--quiet');
		git(first, 'add', '.');
		git(first, 'commit', '--quiet', '--message', 'first');
		await writeFile(join(root, '~aymeric/notes/first.md'), 'Edited');
		git(second, 'commit', '--quiet', '--all', '--message', 'second');
		await writeFile(join(root, '~aymeric/notes/draft.md'), 'Not committed');
		const modified = async (path: string) => (await stat(join(root, path))).mtime.toISOString();
		const draft = await modified('~aymeric/notes/draft.md');
		restoreModificationTimes('~aymeric', root);
		const time = (date: string) => new Date(date).toISOString();
		assert.equal(await modified('~aymeric/README.md'), time(first));
		assert.equal(await modified('~aymeric/notes/first.md'), time(second));
		assert.equal(await modified('~aymeric/notes'), time(second));
		assert.equal(await modified('~aymeric'), time(second));
		assert.equal(await modified('~aymeric/notes/draft.md'), draft);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

export async function testSourceTree(publicDir = resolve('public')) {
	await testPublishingSecurity();
	await testUnprocessedImageCatalog();
	await testNestedDirectory();
	await testModificationTimes();
	const source = new URL('../~aymeric/', import.meta.url);
	const home = await readFile(join(publicDir, 'index.html'), 'utf8');
	const catalogUrl = home.match(/\bdata-catalog=["']?(\/workspace\/catalog\.[a-f\d]+\.json)/)?.[1];
	assert.ok(catalogUrl);
	const catalog: Page[] = JSON.parse(await readFile(join(publicDir, catalogUrl), 'utf8'));
	const feed = await readFile(join(publicDir, 'feed.xml'), 'utf8');
	const sitemap = await readFile(join(publicDir, 'sitemap.xml'), 'utf8');
	const site = 'https://aymericbeaumet.com';
	const published = new Set(catalog.map((page) => page.url));
	const tagIndex = catalog.find((page) => page.path === 'tags/TAGS.md');
	assert.ok(tagIndex && !tagIndex.generated, 'The home contains an editable tags/TAGS.md');
	const topics = catalog.filter((page) => page.generated && /^\/tags\/[^/]+\/$/.test(page.url));
	assert.ok(topics.length > 0);
	assert.deepEqual(
		Array.from(tagIndex.text.matchAll(/\]\((\/tags\/[^/)]+\/)\)/g), (match) => match[1]).sort(),
		topics.map((page) => page.url).sort(),
		'TAGS.md links to each published topic exactly once',
	);
	for (const page of catalog) {
		const html = await readFile(join(publicDir, page.url, 'index.html'), 'utf8');
		if (page.directory) {
			assert.equal(page.url, '/' + page.path);
			assert.ok(page.path.endsWith('/'));
			assert.ok(
				html.includes('data-file=' + page.path) || html.includes('data-file="' + page.path + '"'),
			);
		}
		assert.doesNotMatch(html, /data-action=["']?edit\b/);
		for (const match of html.matchAll(/<a\b[^>]*?\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
			const href = (match[1] ?? match[2] ?? match[3]).replaceAll('&amp;', '&');
			if (href.startsWith('#')) continue;
			const target = new URL(href, site + page.url);
			if (target.origin === site && published.has(target.pathname.replace(/\.md\/$/, '.md')))
				assert.equal(target.searchParams.get('mode'), 'apache', page.url + ' links to ' + href);
		}
	}
	const files = new Set<string>();
	const owners = new Map<string, Page[]>();
	const authored = catalog.filter((page) => !page.generated);
	const shortPaths = authored
		.filter((page) => !folderIndex(page.path))
		.flatMap((page) => {
			const slug = sourceSlug(page.path);
			return [...new Set([slug, slug.replaceAll('-', '')])].map((name) => '/' + name + '/');
		});
	for (const page of authored) {
		assert.equal(page.text, await readFile(new URL(page.path, source), 'utf8'), page.path);
		const filename = sourceSlug(page.path);
		const route = '/' + page.path;
		assert.equal(page.url, route, page.path);
		const html = await readFile(join(publicDir, route, 'index.html'), 'utf8');
		const canonical = /<link\s+rel=["']?canonical["']?\s+href=["']?([^"' >]+)/i;
		assert.equal(html.match(canonical)?.[1], site + route + '/');
		assert.ok(sitemap.includes('<loc>' + site + route + '/</loc>'), route);
		assert.ok(Number.isInteger(page.article.words) && page.article.words > 0, page.path);
		const github = 'https://github.com/aymericbeaumet/blog/blob/main/~aymeric/' + page.path;
		assert.equal(page.sourceUrl, github);
		assert.ok(
			html.includes('data-repo-home=') &&
				html.includes('https://github.com/aymericbeaumet/blog/tree/main/~aymeric'),
		);
		if (page.path === 'README.md') {
			assert.match(html, /<a[^>]+href=["']?\/feed\.xml(?:["' >])/);
			assert.match(
				html,
				/<a[^>]+href=["']?https:\/\/github\.com\/aymericbeaumet\/blog\/tree\/main\/~aymeric(?:["' >])/,
			);
		} else if (folderIndex(page.path)) {
			// An index lists its folder. It is neither an article nor a feed entry.
			assert.equal(page.article.kind, undefined, page.path);
			assert.doesNotMatch(html, /min read|article:published_time|BlogPosting/, page.path);
			assert.deepEqual(page.aliases, [], page.path);
			assert.ok(!feed.includes('<link>' + site + route + '</link>'), page.path);
			const folder = page.path.slice(0, page.path.lastIndexOf('/') + 1);
			for (const entry of authored) {
				if (
					entry !== page &&
					entry.path.startsWith(folder) &&
					!entry.path.slice(folder.length).includes('/')
				)
					assert.ok(
						html.includes('href="/' + entry.path + '/?mode=apache"') ||
							html.includes('href=/' + entry.path + '/?mode=apache'),
						page.path + ' lists ' + entry.path,
					);
			}
		} else {
			owners.set(filename, [...(owners.get(filename) ?? []), page]);
			const kind = page.path.split('/')[0].replace(/s$/, '');
			assert.equal(page.article?.kind, kind, page.path);
			assert.ok(Number.isInteger(page.article.minutes) && page.article.minutes > 0);
			assert.ok(!html.includes('<li>' + kind + '<'), page.path);
			const header = html.match(/<header><h1>[\s\S]*?<\/header>/)?.[0];
			assert.ok(header, page.path);
			assert.doesNotMatch(header, /\d+ min read/, page.path);
			if (kind !== 'project') {
				const date = basename(page.path).slice(0, 10);
				const label = new Intl.DateTimeFormat('en-US', {
					dateStyle: 'long',
					timeZone: 'UTC',
				}).format(new Date(date));
				assert.ok(header.includes('>' + label + '</time>'), page.path);
			}
			assert.doesNotMatch(html, /<footer\b/, page.path);
			assert.match(html, /<link[^>]+type=["']?application\/rss\+xml/, page.path);
			if (/^(notes|talks)\//.test(page.path)) {
				const item = Array.from(feed.matchAll(/<item>[\s\S]*?<\/item>/g), ([xml]) => xml).find(
					(xml) => xml.includes('<link>' + site + route + '</link>'),
				);
				assert.ok(item, route);
				assert.ok(
					item.includes('<guid>' + site + (page.aliases[0] ?? route) + '</guid>'),
					filename,
				);
			}
			const expected = [...new Set([filename, filename.replaceAll('-', '')])].map(
				(name) => '/' + name + '/',
			);
			for (const alias of expected) {
				if (!published.has(alias) && shortPaths.filter((path) => alias === path).length === 1)
					assert.ok(page.aliases.includes(alias), page.path + ' lost ' + alias);
			}
			if (expected.every((alias) => page.aliases.includes(alias)))
				assert.deepEqual(
					page.aliases.filter((alias) => /^\/[^/]+\/$/.test(alias)),
					expected,
				);
			if (page.path.startsWith('notes/')) {
				assert.ok(page.aliases.includes('/posts/' + page.path.slice('notes/'.length)));
				assert.ok(page.aliases.includes('/posts/' + filename + '.md'));
			}
			for (const address of page.aliases) {
				const alias = await readFile(join(publicDir, address, 'index.html'), 'utf8');
				assert.equal(alias.match(canonical)?.[1], site + route + '/');
				assert.equal(
					alias.match(/http-equiv=["']?refresh["']? content=["']0;\s*url=([^"']+)/i)?.[1],
					route + '/',
					address,
				);
				if (!/^\/[^/]+\/$/.test(address)) continue;
				for (const suffix of ['.md', '.markdown', '.txt', '.raw', '.source']) {
					const shortcut = '/' + basename(address) + suffix;
					if (published.has(shortcut)) continue;
					const raw = await readFile(join(publicDir, shortcut, 'index.html'), 'utf8');
					assert.equal(raw.match(canonical)?.[1], github);
					assert.match(raw, /name="robots" content="noindex"/, shortcut);
				}
				for (const attachment of page.attachments ?? []) {
					const name = basename(attachment.path);
					if (name.startsWith(filename + '--'))
						assert.deepEqual(
							await readFile(join(publicDir, address, name)),
							await readFile(join(publicDir, attachment.url)),
						);
				}
			}
		}
		files.add(page.path);
		for (const media of [
			...(page.assets ?? []),
			...(page.images ?? []),
			...(page.attachments ?? []),
		]) {
			assert.match(media.path, /^assets\/[^/]+$/);
			const url = new URL(media.sourceUrl ?? media.url, 'https://aymericbeaumet.com');
			const original = await readFile(new URL(media.path, source));
			assert.equal(media.size, original.byteLength, media.path);
			assert.deepEqual(
				await readFile(resolve(publicDir, '.' + url.pathname)),
				original,
				media.path,
			);
			files.add(media.path);
		}
	}
	const monitorImage = await readFile(
		join(
			publicDir,
			'assets/prevent-chromedp-chromium-zombie-processes-from-stacking--activity-monitor.png',
		),
	);
	for (const bookmark of ['resources/chromium_zombies.png', 'assets/chromium_zombies.png'])
		assert.deepEqual(await readFile(join(publicDir, bookmark)), monitorImage, bookmark);
	const disk = await readdir(source, { recursive: true, withFileTypes: true });
	const tree = disk
		.filter((entry) => entry.isFile())
		.map((entry) => relative(fileURLToPath(source), join(entry.parentPath, entry.name)));
	for (const path of tree.filter((path) => path.startsWith('assets/'))) {
		const match =
			/^assets\/([a-z0-9]+(?:-[a-z0-9]+)*)--[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+)+$/.exec(path);
		assert.ok(match, `Expected assets/<owner-slug>--<filename>.<ext>, got ${path}`);
		const documents = owners.get(match[1]);
		assert.ok(documents, `Missing source document for ${path}`);
		assert.ok(
			documents.some((page) => page.text.includes('/' + path)),
			`An owner must reference ${path}`,
		);
	}
	assert.deepEqual(
		[...files].sort(),
		tree.sort(),
		'The visible editor tree matches every physical file.',
	);
	console.log(
		'Physical source files, canonical routes, RSS, source links and legacy aliases passed.',
	);
}
