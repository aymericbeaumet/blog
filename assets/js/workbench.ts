import type {
	ArticleInfo,
	WorkspaceAsset,
	startNeovim,
	createGuestFileSystem,
} from '../../src/nvim/index.ts';
import type { WorkspaceImage } from '../../src/nvim/images.ts';
import type { ShellFileSystem } from '../../src/nvim/filesystem.ts';
interface PageRecord {
	path: string;
	url: string;
	text: string;
	generated?: boolean;
	article?: ArticleInfo;
	legacyPath?: string;
	aliases?: string[];
	sourceUrl?: string;
	images?: WorkspaceImage[];
	assets?: WorkspaceAsset[];
}
import { publishedReader, selectAssetPreview } from './reader.ts';
import { shellPath, showBoot } from './boot.ts';
import { coverReader, paintChrome } from './mode.ts';
import {
	editorAssets,
	fetchCatalog,
	importModule,
	preloadModule,
	prepareWorker,
	takePrestart,
} from './prestart.ts';
import { startEditor } from './terminal.ts';
import type { createShell } from './shell.ts';

const body = document.body;
const host = document.querySelector<HTMLElement>('#nvim-host');
const reader = document.querySelector<HTMLElement>('#reader');
const bootScreen = document.querySelector<HTMLDialogElement>('#boot-screen');
const shellScreen = document.querySelector<HTMLElement>('#shell');
const assets = editorAssets();
const importEditor = () =>
	importModule<typeof import('../../src/nvim/index.ts')>(assets.module, assets.moduleIntegrity);
const importShell = () =>
	importModule<typeof import('./shell.ts')>(assets.shell, assets.shellIntegrity);
// Browser chrome follows each surface that comes to cover the page.
const surfaces = new MutationObserver(paintChrome);
surfaces.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
surfaces.observe(body, { attributes: true, attributeFilter: ['class'] });
surfaces.observe(bootScreen, { attributes: true, attributeFilter: ['open'] });
surfaces.observe(shellScreen, { attributes: true, attributeFilter: ['hidden'] });
const hashValue = (key: string) => new URLSearchParams(location.hash.slice(1)).get(key);
const localFile = () => hashValue('file');
// A visitor's own file has no published page. A picture does, on its folder's.
const privateFile = () => {
	const file = localFile();
	return file !== null && !document.getElementById('file=' + file);
};
function headingFragment() {
	const fragment = location.hash.slice(1);
	try {
		return decodeURIComponent(fragment);
	} catch {
		return fragment;
	}
}
const published = publishedReader(reader);
const canonicalOrigin = new URL(
	document.querySelector<HTMLLinkElement>('link[rel=canonical]')?.href || location.href,
).origin;
const filesByPath = new Map<string, PageRecord>();
const pagesByRoute = new Map<string, PageRecord>();
type AssetEntry = WorkspaceAsset & { view: 'image' | 'text' | 'external' };
const mediaByUrl = new Map<string, AssetEntry>();
const mediaByPath = new Map<string, AssetEntry>();
type Engine = Awaited<ReturnType<typeof startNeovim>>;
let engine: Engine,
	loading: Promise<Engine>,
	startup: ReturnType<typeof showBoot>,
	noticeTimer: ReturnType<typeof setTimeout>;
let shell: Promise<ReturnType<typeof createShell>>;
let guestFiles: ReturnType<typeof createGuestFileSystem>;
let localFiles: ShellFileSystem;
let shellTurn = 0;
let active = body.dataset.file,
	lastDocumentUrl = location.pathname;
const requestedMode = new URL(location.href).searchParams.get('mode');
let wantEditor = true,
	navigatingTo: string | undefined,
	navigationId = 0;
body.dataset.activeFile = active;

function announce(text: string) {
	const notice = document.querySelector('#notice');
	notice.textContent = text;
	if (engine && body.classList.contains('editing')) engine.echo(text).catch(console.error);
	clearTimeout(noticeTimer);
	noticeTimer = setTimeout(() => {
		notice.textContent = '';
	}, 3800);
}

function showEditor(enabled) {
	const visible = Boolean(enabled && engine);
	body.classList.toggle('editing', visible);
	// The editor or the reader takes over from the terminal's first surface.
	coverReader(false);
	host.inert = !visible;
	reader.inert = visible;
	if (visible && !bootScreen.open) {
		engine.resize();
		engine.focus();
	}
}

function routeKey(path: string) {
	return path.replace(/\/$/, '');
}
function editorUrl(path: string) {
	const url = new URL(path, location.href);
	if (requestedMode === 'neovim') url.searchParams.set('mode', 'neovim');
	return url;
}

function selectedRecord() {
	return pagesByRoute.get(routeKey(location.pathname));
}
function locationPath() {
	return (
		localFile() ||
		mediaByUrl.get(location.pathname)?.path ||
		selectedRecord()?.path ||
		body.dataset.file
	);
}

function nearestDirectory(path: string) {
	const parts = path.split('/').filter(Boolean);
	while (parts.length) {
		const record = filesByPath.get(parts.join('/') + '/');
		if (record) return record;
		parts.pop();
	}
	return pagesByRoute.get('');
}
function bufferOpened(path: string, reselected = false) {
	if (navigatingTo && path !== navigatingTo) return;
	const changed = path !== active;
	active = path;
	body.dataset.activeFile = path;
	const record = filesByPath.get(path);
	if (record || mediaByPath.has(path)) {
		lastDocumentUrl =
			!changed && path === 'README.md' && location.pathname === '/'
				? '/'
				: (record?.url ?? '/assets/');
		published.show(new URL(lastDocumentUrl, location.href).pathname).catch(report);
	}
	if ((!changed && !(reselected && record && location.hash)) || navigatingTo) return;
	const url = record ? editorUrl(record.url) : fileUrl(path, false);
	if (url.href !== location.href) history.pushState(null, '', url);
}

function fileUrl(path: string, directory: boolean) {
	if (directory && !path) return editorUrl('/');
	if (directory) path = path.replace(/\/?$/, '/');
	const record = filesByPath.get(path);
	if (record) return editorUrl(record.url);
	const asset = mediaByPath.get(path);
	if (asset?.view === 'external') return new URL(asset.url, location.href);
	// The address of an original serves that file. Its folder serves the page
	// that any reload can open, so a picture is named there like a private file.
	const url = editorUrl(asset ? '/assets/' : lastDocumentUrl);
	url.hash = new URLSearchParams({ [directory ? 'directory' : 'file']: path }).toString();
	return url;
}

// Browser activation comes from the native click or keyboard event that reached
// the worker. Leave a real link if the visitor's browser blocks scripted tabs.
function openTab(url: URL) {
	if (!['https:', 'http:', 'mailto:'].includes(url.protocol)) return;
	if (url.protocol === 'mailto:') {
		// The mail application takes over. A tab for it would stay empty.
		const link = document.createElement('a');
		link.href = url.href;
		link.click();
		return;
	}
	const tab = window.open('about:blank', '_blank');
	if (tab) {
		tab.opener = null;
		tab.location.replace(url.href);
		return;
	}
	const notice = document.querySelector<HTMLElement>('#notice');
	clearTimeout(noticeTimer);
	const link = document.createElement('a');
	link.href = url.href;
	link.target = '_blank';
	link.rel = 'noopener noreferrer';
	link.textContent = 'Open link in a new tab';
	link.addEventListener(
		'click',
		() =>
			setTimeout(() => {
				notice.replaceChildren();
				engine?.focus();
			}, 0),
		{ once: true },
	);
	notice.replaceChildren(link);
	link.focus();
}

async function restoreLocation(fresh = false) {
	const turn = ++navigationId;
	const directory = hashValue('directory');
	const record = selectedRecord();
	const file = locationPath();
	// A previous trip through history may already have sent an open to the
	// worker, even when the last buffer it acknowledged is our destination.
	const openFile =
		active !== file || navigatingTo !== undefined || (fresh && record && !location.hash);
	navigatingTo = file;
	try {
		const nvim = engine || (await getEngine());
		if (openFile) await nvim.open(file, !fresh);
		if (turn !== navigationId) return;
		if (directory !== null) await nvim.revealDirectory(directory);
		else if (!localFile() && location.hash && record) await nvim.jumpToHeading(headingFragment());
	} finally {
		if (turn === navigationId) navigatingTo = undefined;
	}
}

function follow(url: URL) {
	if (url.href !== location.href) history.pushState(null, '', url);
	restoreLocation(true).catch(report);
}

function resolveLink(value: string) {
	try {
		return new URL(value, location.href);
	} catch {
		return undefined;
	}
}

// The editor's address for a link into the workspace. Other links keep theirs.
function workspaceUrl(url: URL) {
	if (url.origin !== location.origin && url.origin !== canonicalOrigin) return undefined;
	if (url.searchParams.has('raw') && mediaByUrl.has(url.pathname)) return undefined;
	const record = pagesByRoute.get(routeKey(url.pathname));
	if (record) {
		const destination = editorUrl(record.url);
		destination.hash = url.hash;
		return destination;
	}
	const asset = mediaByUrl.get(url.pathname);
	if (asset && asset.view !== 'external') return fileUrl(asset.path, false);
}

function openLink(value: string, newTab = false) {
	const url = resolveLink(value);
	if (!url) return;
	if (!newTab && value === '#top') {
		const clean = new URL(location.href);
		clean.hash = '';
		if (clean.href !== location.href) history.pushState(null, '', clean);
		engine?.jumpToHeading('top').catch(report);
		return;
	}
	const inside = workspaceUrl(url);
	if (inside && !newTab) follow(inside);
	else openTab(inside ?? url);
}

function sourceUrl(path: string, directory: boolean) {
	const publishedSource = filesByPath.get(path)?.sourceUrl;
	if (publishedSource) return new URL(publishedSource, location.href);
	const home = new URL(body.dataset.repoHome);
	if (!directory) home.pathname = home.pathname.replace('/tree/', '/blob/');
	home.pathname =
		home.pathname.replace(/\/$/, '') +
		(path ? '/' + path.split('/').map(encodeURIComponent).join('/') : '');
	return home;
}

function downloadSource(path: string) {
	const page = filesByPath.get(path);
	const asset = mediaByPath.get(path);
	const link = document.createElement('a');
	if (page && !page.generated) {
		const url = URL.createObjectURL(new Blob([page.text], { type: 'text/markdown;charset=utf-8' }));
		link.href = url;
		// Let the browser start reading the blob before releasing its URL.
		setTimeout(() => URL.revokeObjectURL(url), 30_000);
	} else if (asset) {
		const url = new URL(asset.url, location.href);
		url.searchParams.set('raw', '1');
		link.href = url.href;
	} else return;
	link.download = path.split('/').pop();
	link.click();
}

let clipboardWrite = 0;
async function copyText(text: string) {
	const write = ++clipboardWrite;
	if (navigator.clipboard?.writeText) {
		try {
			await navigator.clipboard.writeText(text);
			return;
		} catch {
			if (write !== clipboardWrite) return;
		}
	}
	// A keyboard-initiated copy event can still work when async clipboard access
	// is unavailable. Supply the register directly to preserve editor focus.
	let copied = false;
	function copy(event: ClipboardEvent) {
		if (!event.clipboardData) return;
		event.clipboardData.setData('text/plain', text);
		event.preventDefault();
		copied = true;
	}
	document.addEventListener('copy', copy);
	try {
		if (document.execCommand('copy') && copied) return;
		throw new Error('Browser clipboard access is unavailable.');
	} finally {
		document.removeEventListener('copy', copy);
	}
}

async function copyFile(path: string, directory: boolean, kind: string) {
	const value =
		kind === 'link'
			? fileUrl(path, directory).href
			: '~aymeric/' + path + (directory && path ? '/' : '');
	await copyText(value);
	announce(kind === 'link' ? 'Link copied.' : 'Path copied.');
}

function chooseDirectory(containing: boolean) {
	const target = new URL(location.href);
	if (containing) {
		const parts = active.split('/').filter(Boolean);
		if (!active.endsWith('/')) parts.pop();
		const parent = nearestDirectory(parts.join('/'));
		const home = !parent || parent.path === 'README.md';
		target.pathname = home ? '/' : parent.url;
		// The home opens its README in both modes. This fragment names its listing.
		target.hash = home ? 'directory=' : '';
	}
	target.searchParams.set('mode', 'apache');
	location.assign(target);
}

function openReader() {
	wantEditor = false;
	hideShell();
	showEditor(false);
	selectAssetPreview(reader);
	reader.focus({ preventScroll: true });
}

function hideShell() {
	shellTurn++;
	shellScreen.hidden = true;
}

async function showShell(launchCommand: string, stopped: boolean) {
	const turn = ++shellTurn;
	shell ??= importShell().then(({ createShell }) =>
		createShell({
			local: localFiles,
			workspace: guestFiles,
			async edit(path, invocation) {
				const url = path && fileUrl(path, path.endsWith('/'));
				if (path && mediaByPath.get(path)?.view === 'external') {
					openTab(url);
					return;
				}
				const open = async () => {
					if (!engine) {
						await getEngine(path, invocation);
						if (url && location.href !== url.href) history.pushState(null, '', url);
						return;
					}
					if (path) await engine.open(path);
				};
				if (invocation) await startEditor(open);
				else await open();
				hideShell();
				showEditor(true);
			},
			async disconnect() {
				await engine?.close();
				engine = loading = undefined;
			},
		}),
	);
	try {
		const prompt = await shell;
		if (turn !== shellTurn || !wantEditor) return;
		showEditor(false);
		reader.inert = true;
		prompt.show(launchCommand, stopped);
	} catch (error) {
		shell = undefined;
		if (!engine) openReader();
		announce('Could not load the shell.');
		console.error(error);
	}
}

function report(error) {
	announce(engine ? error.message.split('\n')[0] : 'Neovim could not start. Reload to try again.');
	console.error(error);
}
async function getEngine(requestedFile?: string, invocation?: string) {
	if (engine) return engine;
	if (loading) return loading;
	// The entry script has already requested these for the first editor.
	const early = takePrestart();
	const runtime = early?.runtime ?? prepareWorker(assets);
	loading = (async () => {
		const [module, response] = await Promise.all([
			importEditor(),
			early?.catalog ?? fetchCatalog(),
		]);
		if (!response.ok) throw new Error('Could not load the workspace.');
		const catalog: PageRecord[] = await response.json();
		for (const page of catalog) {
			filesByPath.set(page.path, page);
			for (const route of [page.url, ...(page.aliases || [])])
				pagesByRoute.set(routeKey(new URL(route, location.href).pathname), page);
		}
		const files = Object.fromEntries(
			catalog.filter((f) => !f.generated).map((f) => [f.path, f.text]),
		);
		const pages = Object.fromEntries(
			catalog.filter((f) => f.generated && !f.path.endsWith('/')).map((f) => [f.path, f.text]),
		);
		const media: AssetEntry[] = catalog
			.flatMap((f) => f.assets ?? [])
			.map((asset) => ({ ...asset, view: module.assetView(asset) }));
		for (const asset of media) {
			mediaByUrl.set(new URL(asset.url, location.href).pathname, asset);
			mediaByPath.set(asset.path, asset);
		}
		const imageMap = new Map(catalog.flatMap((f) => f.images ?? []).map((img) => [img.path, img]));
		for (const asset of media) {
			if (asset.previewUrl && !imageMap.has(asset.path)) {
				imageMap.set(asset.path, {
					path: asset.path,
					url: asset.previewUrl,
					sourceUrl: asset.url,
					width: asset.width,
					height: asset.height,
					alt: asset.path.split('/').pop(),
				});
			}
		}
		const images = [...imageMap.values()];
		const legacyPaths = Object.fromEntries(
			catalog.flatMap((file) => {
				const paths = (file.aliases || [])
					.filter((url) => url.endsWith('.md'))
					.map((url) => url.slice(1));
				if (file.legacyPath) paths.push(file.legacyPath);
				return paths.map((path) => [path, file.path]);
			}),
		);
		localFiles ??= module.createMemoryFileSystem();
		guestFiles ??= module.createGuestFileSystem(files, media, legacyPaths, announce);
		let initialPath = requestedFile || locationPath();
		if (localFile() && Object.hasOwn(legacyPaths, initialPath)) {
			initialPath = legacyPaths[initialPath];
			history.replaceState(history.state, '', fileUrl(initialPath, false));
		}
		const missingPath =
			!requestedFile &&
			((body.dataset.file === '404.md' && !selectedRecord()) ||
				(localFile() &&
					!filesByPath.has(initialPath) &&
					!mediaByPath.has(initialPath) &&
					(!module.isHomePath(initialPath) || (await guestFiles.read(initialPath)) === null)));
		if (missingPath) {
			const parent = nearestDirectory(localFile() || location.pathname);
			initialPath = parent.path;
			history.replaceState(
				history.state,
				'',
				editorUrl(parent.path === 'README.md' ? '/' : parent.url),
			);
			lastDocumentUrl = location.pathname;
			await published.show(lastDocumentUrl);
		}
		// The service worker opened the editor at the address of an original.
		// Only a page can answer a forced reload, so move to the folder's.
		if (!requestedFile && mediaByUrl.has(location.pathname)) {
			history.replaceState(history.state, '', fileUrl(initialPath, false));
		}
		active = body.dataset.activeFile = initialPath;
		const launchCommand = invocation || 'nvim ' + shellPath(initialPath);
		engine = await module.startNeovim({
			workspace: guestFiles,
			host,
			runtime,
			files,
			pages,
			articles: Object.fromEntries(
				catalog.filter((page) => page.article).map((page) => [page.path, page.article]),
			),
			media,
			images,
			legacyPaths,
			initialPath,
			onOpen: bufferOpened,
			onReader: chooseDirectory,
			onBack: () => history.back(),
			onLink: openLink,
			onLinkCopy(target) {
				const url = resolveLink(target);
				if (!url) return;
				copyText((workspaceUrl(url) ?? url).href)
					.then(() => announce('Link copied.'))
					.catch(report);
			},
			onPage(path: string, target: string, newTab: boolean) {
				const doc = filesByPath.get(path);
				if (!doc) {
					openLink(target, newTab);
					return;
				}
				const url = editorUrl(doc.url);
				url.hash = resolveLink(target)?.hash || '';
				if (newTab) openTab(url);
				else follow(url);
			},
			onFileTab: (path, directory) => openTab(fileUrl(path, directory)),
			onSource: (path, directory) => openTab(sourceUrl(path, directory)),
			onDownload: downloadSource,
			onCopy: (path, directory, kind) => copyFile(path, directory, kind).catch(report),
			onYank: (text) =>
				copyText(text).catch(() =>
					announce('Yanked in Neovim. Browser clipboard access is unavailable.'),
				),
			onMessage: announce,
			onSuspend: () => void showShell(launchCommand, true),
			onExit(error) {
				engine = loading = undefined;
				if (error) openReader();
				else void showShell(launchCommand, false);
			},
		});
		if (hashValue('directory') !== null) await engine.revealDirectory(hashValue('directory'));
		else if (!localFile() && location.hash) await engine.jumpToHeading(headingFragment());
		if (shellScreen.hidden) showEditor(wantEditor);
		startup?.ready(filesByPath.keys());
		if (missingPath)
			announce(
				'File not found. Opened ' +
					(initialPath === 'README.md' ? '~aymeric/' : '~aymeric/' + initialPath),
			);
		if (bootScreen.open && wantEditor) engine.warmExplorer(() => bootScreen.open);
		return engine;
	})().catch((error) => {
		loading = undefined;
		// A running editor owns its worker. Stop one that never reached a session.
		if (!engine) runtime.worker.terminate();
		startup?.failed();
		showEditor(false);
		throw error;
	});
	return loading;
}

document.addEventListener('click', (event) => {
	if (!(event.target instanceof Element)) return;
	if (event.target.closest('.skip')) {
		event.preventDefault();
		chooseDirectory(false);
		return;
	}
	const link = event.target.closest<HTMLAnchorElement>('a[href]');
	if (!wantEditor) return;
	if (
		!link ||
		!engine ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey ||
		link.target === '_blank'
	)
		return;
	const url = new URL(link.href);
	const page = url.origin === location.origin && pagesByRoute.get(routeKey(url.pathname));
	if (page) {
		event.preventDefault();
		follow(url);
	} else if (
		url.origin !== location.origin ||
		mediaByUrl.has(url.pathname) ||
		url.pathname !== location.pathname
	) {
		event.preventDefault();
		openLink(url.href);
	}
});
document.addEventListener(
	'keydown',
	(event) => {
		if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
			if (!wantEditor || document.querySelector('dialog[open]') || !shellScreen.hidden) return;
			event.preventDefault();
			event.stopPropagation();
			const searching = engine ? engine.findFiles() : getEngine().then((nvim) => nvim.findFiles());
			searching.catch(report);
		}
	},
	true,
);
window.addEventListener('popstate', () => {
	if (wantEditor) {
		hideShell();
		restoreLocation()
			.then(() => showEditor(true))
			.catch(report);
	} else if (engine) published.show(location.pathname).catch(report);
});
window.addEventListener('pageshow', (event) => {
	if (event.persisted && wantEditor && shellScreen.hidden) engine?.focus();
});
const historyVisit =
	(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type ===
	'back_forward';

if (
	!historyVisit &&
	active !== '404.md' &&
	!privateFile() &&
	hashValue('directory') === null &&
	!matchMedia('(prefers-reduced-motion: reduce)').matches
) {
	startup = showBoot({
		file: reader.querySelector('.asset-preview.current')?.id.slice('file='.length) || active,
		onSkip() {
			const url = new URL(location.href);
			url.searchParams.set('mode', 'apache');
			history.replaceState(history.state, '', url);
			openReader();
		},
		onClose() {
			if (engine && wantEditor) engine.focus();
			// The reader is what remains when the login closes ahead of the editor.
			else coverReader(false);
		},
	});
}
getEngine()
	.then(() => {
		// The first Ctrl+Z should not wait for the network, or fail without one.
		const idle = window.requestIdleCallback ?? ((load: () => void) => setTimeout(load, 1500));
		idle(() => preloadModule(assets.shell, assets.shellIntegrity));
	})
	.catch(report);

if (assets.serviceWorker && 'serviceWorker' in navigator) {
	const register = () => navigator.serviceWorker.register(assets.serviceWorker!).catch(() => {});
	if (document.readyState === 'complete') register();
	else window.addEventListener('load', register, { once: true });
}
