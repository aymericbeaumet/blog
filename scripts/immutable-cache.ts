// The build prepends the current list of fingerprinted files.
declare const files: Record<string, string>;
declare const previews: string[];
const scope = self as unknown as ServiceWorkerGlobalScope;
const oldCache = 'blog-assets-' + scope.registration.scope;
const cacheName = 'blog-verified-assets-' + scope.registration.scope;
const assets = new Map(
	Object.entries(files).map(([path, integrity]) => [
		new URL(path, scope.registration.scope).href,
		integrity,
	]),
);
const previewPaths = new Set(previews);

scope.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(cacheName);
			const stale = (await cache.keys()).filter((request) => !assets.has(request.url));
			await Promise.all(stale.map((request) => cache.delete(request)));
			await caches.delete(oldCache);
			await scope.clients.claim();
		})(),
	);
});

scope.addEventListener('fetch', (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (
		request.mode === 'navigate' &&
		url.origin === scope.location.origin &&
		previewPaths.has(url.pathname) &&
		!url.searchParams.has('raw') &&
		url.searchParams.get('mode') !== 'apache'
	) {
		event.respondWith(
			fetch(new URL('assets/', scope.registration.scope), {
				mode: 'same-origin',
				redirect: 'error',
			}),
		);
		return;
	}
	const integrity = assets.get(request.url);
	if (request.method !== 'GET' || request.headers.has('range') || !integrity) return;
	event.respondWith(
		(async () => {
			// Storage can be disabled or full while the site itself is reachable.
			const cache = await caches.open(cacheName).catch(() => null);
			const hit = await cache?.match(request).catch(() => undefined);
			if (hit) return hit;
			const response = await fetch(request, { mode: 'same-origin', redirect: 'error', integrity });
			if (response.ok && cache) {
				event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
			}
			return response;
		})(),
	);
});
