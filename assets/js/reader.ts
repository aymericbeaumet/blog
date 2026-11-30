// Keep the published reader and sharing metadata in sync behind Neovim. Cached
// pages can be restored even when the browser is offline.
const headFields =
	'title,link[rel=canonical],meta[name=description],meta[name=robots],meta[property^="og:"],meta[property^="article:"],meta[name^="twitter:"],script[type="application/ld+json"]';

function snapshot(doc: Document) {
	const content = doc.querySelector<HTMLElement>('#reader');
	if (!content) throw new Error('This page has no published reader.');
	return {
		content: content.cloneNode(true) as HTMLElement,
		head: Array.from(doc.head.querySelectorAll(headFields), (el) => el.cloneNode(true)),
		file: doc.body.dataset.file,
		section: doc.body.dataset.section,
	};
}

export function publishedReader(reader: HTMLElement) {
	let path = location.pathname;
	let revision = 0;
	const pages = new Map([[path, Promise.resolve(snapshot(document))]]);

	async function show(next: string) {
		const turn = ++revision;
		if (path === next) return;
		let pending = pages.get(next);
		if (!pending) {
			pending = fetch(next, { mode: 'same-origin' })
				.then(async (response) => {
					if (
						!response.ok ||
						response.headers.get('Content-Type')?.split(';')[0].trim() !== 'text/html'
					)
						throw new Error('Could not load the published page.');
					return snapshot(new DOMParser().parseFromString(await response.text(), 'text/html'));
				})
				.catch((error) => {
					pages.delete(next);
					throw error;
				});
			pages.set(next, pending);
		}
		const page = await pending;
		if (turn !== revision) return;
		reader.replaceChildren(...Array.from(page.content.childNodes, (node) => node.cloneNode(true)));
		document.head.querySelectorAll(headFields).forEach((el) => el.remove());
		document.head.append(...page.head.map((node) => node.cloneNode(true)));
		document.body.dataset.file = page.file;
		document.body.dataset.section = page.section;
		reader.scrollTop = 0;
		path = next;
	}
	return { show };
}

// A picture is named in the fragment of its folder's page. The service worker
// also serves that page at the address of the original.
export function selectAssetPreview(reader: HTMLElement) {
	const named = new URLSearchParams(location.hash.slice(1)).get('file');
	for (const figure of reader.querySelectorAll<HTMLElement>('.asset-preview[id]')) {
		const path = figure.id.slice('file='.length);
		figure.classList.toggle(
			'current',
			path === named || new URL('/' + path, location.href).pathname === location.pathname,
		);
	}
}

export function enableOutlineFeedback() {
	const outline = document.querySelector<HTMLElement>('.reader-outline');
	let highlights: Animation[] = [];
	outline?.addEventListener('click', (event) => {
		if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
		if (!link) return;
		const heading = document.getElementById(decodeURIComponent(link.hash.slice(1)));
		if (!heading) return;
		for (const animation of highlights) animation.cancel();
		const highlight = '#dee8f2';
		const end = matchMedia('(prefers-reduced-motion: reduce)').matches ? highlight : 'transparent';
		highlights = [link, heading].map((element) =>
			element.animate([{ backgroundColor: highlight }, { backgroundColor: end }], 700),
		);
	});
}
