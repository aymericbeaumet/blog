// The head script and the modules that follow it are separate bundles. What
// they agree on lives here and in the document.

// The terminal's first surface and the login transcript share this budget, in
// milliseconds from navigation. It includes the time spent fetching scripts.
export const bootBudget = 2850;

// A visit that lands on the home from elsewhere moves to README.md, the file
// that the home opens. A link within the site, a reload or history keeps the
// home's own address, as does an address that names a directory or a file.
export function landingDestination() {
	if (location.pathname !== '/') return;
	const named = new URLSearchParams(location.hash.slice(1));
	if (named.has('directory') || named.has('file')) return;
	const visit = performance.getEntriesByType('navigation')[0] as
		PerformanceNavigationTiming | undefined;
	if (visit && visit.type !== 'navigate') return;
	if (document.referrer && new URL(document.referrer).origin === location.origin) return;
	// Static hosts serve the file's page at this folder address and redirect the
	// bare one to it. The entry script then shows the file's own address.
	return '/README.md/' + location.search + location.hash;
}

// Whether this visit opens the editor. A bookmarked private file has no
// published HTML to read instead, which only the parsed document can tell.
export function opensEditor(privateFile = false) {
	const supported =
		window.top === window.self &&
		typeof globalThis.WebAssembly?.compileStreaming === 'function' &&
		typeof Worker === 'function' &&
		typeof DecompressionStream === 'function' &&
		typeof ResizeObserver === 'function';
	const connection = (
		navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
	).connection;
	const limitedData = connection?.saveData || /2g/.test(connection?.effectiveType || '');
	const mode = new URL(location.href).searchParams.get('mode');
	const touchFirst = matchMedia('(pointer: coarse) and (hover: none)').matches;
	return (
		supported &&
		mode !== 'apache' &&
		(mode === 'neovim' || privateFile || (!touchFirst && !limitedData))
	);
}

// Browser chrome matches the surface that covers the page: the reader's own
// color from the document, or the terminal's while it is on screen.
export function paintChrome() {
	const color = document.querySelector<HTMLMetaElement>('meta[name=theme-color]');
	if (!color) return;
	color.dataset.reader ??= color.content;
	const terminal =
		document.documentElement.classList.contains('booting') ||
		document.body?.classList.contains('editing') ||
		document.querySelector<HTMLDialogElement>('#boot-screen')?.open ||
		document.querySelector<HTMLElement>('#shell')?.hidden === false;
	color.content = terminal ? '#181a1b' : color.dataset.reader;
}

// A page that opens Neovim starts on the terminal's surface, so its reader
// does not flash ahead of the login or the editor.
export function coverReader(covered: boolean) {
	document.documentElement.classList.toggle('booting', covered);
	paintChrome();
}
